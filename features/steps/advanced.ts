import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createBdd } from 'playwright-bdd';
import { getPath } from '@automation/referenced-automation-utils';
import type { ApiClient } from '../../src/client/apiClient';
import { formatExchanges, redactBody, redactFields, redactHeaders } from '../../src/client/exchange';
import { maskFields, subsetDifferences } from '../../src/client/subset';
import { expect as apiExpect } from '../../src/fixtures/apiMatchers';
import { CleanupRegistry } from '../../src/fixtures/cleanup';
import { defaultPollTimeoutMs, mapConcurrent, pollUntil, PollTimeoutError } from '../../src/util/poll';
import { toCurl } from '../../src/curl/toCurl';
import { test } from './fixtures';
import { sendRequest } from './helpers';

const { When, Then } = createBdd(test);

// Steps for the library internals converted from tests/apiAdvanced.spec.ts: a custom retry decision, poll
// errors and the default poll budget, the getJson/getText/download conveniences, scoped clients, the response
// helpers and custom matchers, the exchange log and its redaction, toCurl and the CleanupRegistry.

// State created by a "When" step and read by its "Then" steps within the same scenario.
let scopedClient: ApiClient | undefined;
let deadExchanges: unknown;
let cleanupRun: { order: string[]; error?: Error; registry: CleanupRegistry } | undefined;

// ---- retry policy: a custom onStatus decision ----

When(
  'I send a GET request to {string} retrying only the status {int} up to {int} attempts with {int} ms backoff',
  async ({ apiClient, vars, apiScenario }, target: string, status: number, attempts: number, backoffMs: number) => {
    await sendRequest({ apiClient, vars, apiScenario }, 'GET', target, {
      retry: { attempts, backoffMs, onStatus: (s) => s === status },
    });
  },
);

// ---- polling ----

When(
  'I try to poll a GET request to {string} with the path parameter {string} set to {string} until {string} equals {string} within {int} ms',
  async (
    { apiClient, vars, attempt },
    target: string,
    param: string,
    value: string,
    field: string,
    expected: string,
    timeoutMs: number,
  ) => {
    attempt.ran = true;
    attempt.error = undefined;
    const error = await apiClient
      .poll('GET', vars.interpolate(target), {
        pathParams: { [param]: vars.interpolate(value) },
        until: (r) => r.get(field) === vars.interpolate(expected),
        intervalsMs: [5],
        timeoutMs,
        description: 'the job to finish',
      })
      .catch((e: unknown) => e);
    if (error instanceof Error) {
      attempt.error = error;
      if (error instanceof PollTimeoutError) vars.set('pollAttempts', error.attempts);
    }
  },
);

Then('the attempted failure is a poll timeout error', ({ attempt }) => {
  assert.ok(attempt.error instanceof PollTimeoutError, `expected a PollTimeoutError but got ${attempt.error}`);
});

Then('the poll made more than {int} attempt(s)', ({ vars }, count: number) => {
  const attempts = Number(vars.get('pollAttempts'));
  assert.ok(attempts > count, `expected more than ${count} poll attempts but made ${attempts}`);
});

// Timing assertions (step-level support): the default poll budget is derived from the running test's timeout,
// so the step records the budget it was given, how long the poll actually ran and the error it produced; the
// Then steps compare those recorded values against the running test's own timeout ($testInfo) instead of the
// hard-coded 3000 ms test timeout the plain spec configured for itself.
When(
  'I poll for a condition that never happens with the default poll timeout',
  async ({ vars, attempt }) => {
    attempt.ran = true;
    attempt.error = undefined;
    vars.set('pollDefaultMs', defaultPollTimeoutMs());
    const startedAt = Date.now();
    const error = await pollUntil(
      async () => 'still waiting',
      () => false,
      { intervalsMs: [20], description: 'a thing that never happens' },
    ).catch((e: unknown) => e);
    vars.set('pollElapsedMs', Date.now() - startedAt);
    if (error instanceof Error) attempt.error = error;
  },
);

Then(
  'the default poll timeout is at most {int} percent of the test timeout',
  ({ vars, $testInfo }, percent: number) => {
    const budget = Number(vars.get('pollDefaultMs'));
    const limit = Math.floor(($testInfo.timeout * percent) / 100);
    assert.ok(budget <= limit, `expected the default poll timeout ${budget} ms to be at most ${limit} ms`);
  },
);

Then('the poll failed with its own timeout message before the test timeout', ({ vars, attempt, $testInfo }) => {
  assert.ok(attempt.error instanceof PollTimeoutError, `expected a PollTimeoutError but got ${attempt.error}`);
  assert.match(attempt.error?.message ?? '', /Poll timed out waiting for a thing that never happens/);
  assert.match(attempt.error?.message ?? '', /last response: "?still waiting/);
  const elapsed = Number(vars.get('pollElapsedMs'));
  assert.ok(elapsed < $testInfo.timeout, `the poll took ${elapsed} ms, not inside the ${$testInfo.timeout} ms test timeout`);
});

When('I poll a counter until it reaches {int}', async ({ vars }, target: number) => {
  let n = 0;
  const result = await pollUntil(
    async () => ++n,
    (v) => v >= target,
    { intervalsMs: [1] },
  );
  vars.set('pollCounterResult', result);
});

Then('the counter poll returned {int}', ({ vars }, expected: number) => {
  assert.strictEqual(Number(vars.get('pollCounterResult')), expected);
});

When(
  'I map the values {string} through mapConcurrent with a limit of {int}',
  async ({ vars }, list: string, limit: number) => {
    const items = list.split(',').map((s) => Number(s.trim()));
    let inFlight = 0;
    let peak = 0;
    const results = await mapConcurrent(items, limit, async (item) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return item * 10;
    });
    vars.set('concurrentResults', results);
    vars.set('concurrentPeak', peak);
  },
);

Then('the concurrent results are {string}', ({ vars }, expected: string) => {
  assert.strictEqual(vars.get('concurrentResults'), expected);
});

Then('the peak concurrency was {int}', ({ vars }, expected: number) => {
  assert.strictEqual(Number(vars.get('concurrentPeak')), expected);
});

// ---- conveniences: getJson / getText / download ----

When('I fetch the JSON body of {string}', async ({ apiClient, vars }, target: string) => {
  vars.set('fetchedJson', await apiClient.getJson(vars.interpolate(target)));
});

When('I try to fetch the JSON body of {string}', async ({ apiClient, vars, attempt }, target: string) => {
  attempt.ran = true;
  attempt.error = undefined;
  await apiClient.getJson(vars.interpolate(target)).catch((error: unknown) => {
    attempt.error = error instanceof Error ? error : new Error(String(error));
  });
});

Then('the fetched JSON field {string} equals {string}', ({ vars }, field: string, expected: string) => {
  const body = JSON.parse(vars.get('fetchedJson') ?? 'null') as unknown;
  assert.strictEqual(getPath(body, field), vars.interpolate(expected));
});

When('I fetch the text body of {string}', async ({ apiClient, vars }, target: string) => {
  vars.set('fetchedText', await apiClient.getText(vars.interpolate(target)));
});

Then('the fetched text contains {string}', ({ vars }, part: string) => {
  assert.ok((vars.get('fetchedText') ?? '').includes(vars.interpolate(part)));
});

When('I download {string} to a fresh temporary file', async ({ apiClient, vars }, target: string) => {
  const file = path.join(os.tmpdir(), `api-download-${Date.now()}`, 'blob.bin');
  const bytes = await apiClient.download(vars.interpolate(target), { saveTo: file });
  vars.set('downloadedBytes', [...bytes]);
  vars.set('downloadedPath', file);
});

Then('the downloaded bytes are {string}', ({ vars }, expected: string) => {
  assert.strictEqual(vars.get('downloadedBytes'), `[${expected}]`);
});

Then('the downloaded file contains exactly the downloaded bytes', ({ vars }) => {
  const bytes = JSON.parse(vars.get('downloadedBytes') ?? '[]') as number[];
  assert.deepStrictEqual([...fs.readFileSync(vars.get('downloadedPath') ?? '')], bytes);
});

// ---- scoped clients ----

When('I create a scoped client with the header {string} set to {string}', ({ apiClient, vars }, name: string, value: string) => {
  scopedClient = apiClient.scoped({ headers: { [vars.interpolate(name)]: vars.interpolate(value) } });
});

When('I send a GET request to {string} through the scoped client', async ({ vars, apiScenario }, target: string) => {
  if (!scopedClient) throw new Error('No scoped client yet: create one with the scoped-client step first');
  apiScenario.lastResponse = await scopedClient.get(vars.interpolate(target));
});

When('I send a GET request to {string} through a scoped client without auth', async ({ apiClient, vars, apiScenario }, target: string) => {
  apiScenario.lastResponse = await apiClient.scoped({ auth: null }).get(vars.interpolate(target));
});

Then('the client exchange log has {int} entries', ({ apiClient }, count: number) => {
  assert.strictEqual(apiClient.exchanges().length, count);
});

// ---- response helpers ----

Then(
  'the response header helper accepts {string} matching {string}, rejects a missing header and the value {string}',
  ({ apiScenario }, name: string, pattern: string, wrong: string) => {
    const response = apiScenario.response();
    response.expectHeader(name, new RegExp(pattern));
    assert.throws(() => response.expectHeader('x-nope'), /was not sent/);
    assert.throws(() => response.expectHeader(name, wrong), new RegExp(`to be ${wrong.replace('/', '\\/')}`));
  },
);

Then(
  'the response content type helper accepts {string} and rejects {string}',
  ({ apiScenario }, accepted: string, rejected: string) => {
    const response = apiScenario.response();
    response.expectContentType(accepted);
    assert.throws(() => response.expectContentType(rejected), /Content-Type/);
  },
);

Then(
  'the response body helper accepts {string} and rejects {string}',
  ({ apiScenario }, accepted: string, rejected: string) => {
    const response = apiScenario.response();
    response.expectBodyContains(accepted);
    assert.throws(() => response.expectBodyContains(rejected), /to contain/);
  },
);

Then('the response subset helper accepts the subset:', ({ apiScenario, vars }, docString: string) => {
  apiScenario.response().expectMatches(vars.interpolateDeep(JSON.parse(docString)));
});

Then(
  'the response subset helper rejects the subset with a message matching {string}:',
  ({ apiScenario, vars }, pattern: string, docString: string) => {
    assert.throws(
      () => apiScenario.response().expectMatches(vars.interpolateDeep(JSON.parse(docString))),
      new RegExp(pattern),
    );
  },
);

Then(
  'the response array length helper accepts {int} items in {string} and rejects {int}',
  ({ apiScenario }, accepted: number, field: string, rejected: number) => {
    const response = apiScenario.response();
    response.expectArrayLength(field, accepted);
    assert.throws(() => response.expectArrayLength(field, rejected), new RegExp(`has ${accepted}`));
  },
);

Then(
  'the response time helper accepts {int} ms, the duration is not negative and a negative limit is rejected',
  ({ apiScenario }, maxMs: number) => {
    const response = apiScenario.response();
    response.expectResponseTimeUnder(maxMs);
    assert.ok(response.durationMs >= 0);
    assert.throws(() => response.expectResponseTimeUnder(-1), /within -1ms/);
  },
);

Then(
  'the response sets the cookies {string} and {string} with the documented attributes',
  async ({ apiScenario }, first: string, second: string) => {
    const response = apiScenario.response();
    const cookies = response.cookies();
    assert.deepStrictEqual(cookies.map((c) => c.name), [first, second]);
    assert.deepStrictEqual(
      { value: cookies[0]?.value, attributes: cookies[0]?.attributes },
      { value: 'abc123', attributes: { path: '/', httponly: true, secure: true } },
    );
    assert.strictEqual(cookies[1]?.attributes['max-age'], '3600');
    assert.strictEqual((await response.bytes()).toString(), '{"set":true}');
  },
);

Then(
  'the response snapshot masking {string} and names ending in {string} is exactly:',
  ({ apiScenario }, field: string, suffix: string, docString: string) => {
    const text = apiScenario.response().snapshotText([field, new RegExp(`${suffix}$`)]);
    assert.strictEqual(text, docString.replace(/\n$/, '') + '\n');
  },
);

Then('subsetDifferences and maskFields give the documented results', () => {
  assert.deepStrictEqual(subsetDifferences({ a: 1, b: { c: 2, d: 3 } }, { b: { c: 2 } }), []);
  assert.deepStrictEqual(subsetDifferences({ a: [1, 2] }, { a: [1] }), ['$.a: expected 1 item(s), got 2']);
  assert.deepStrictEqual(subsetDifferences({ a: 1 }, { z: 1 }), ['$.z: missing']);
  assert.deepStrictEqual(subsetDifferences('x', { a: 1 }), ['$: expected an object, got "x"']);
  assert.deepStrictEqual(maskFields({ id: 1, nested: [{ id: 2, keep: 3 }] }, ['id']), {
    id: '<masked>',
    nested: [{ id: '<masked>', keep: 3 }],
  });
});

// ---- custom matchers (apiExpect) ----

Then('the custom matchers accept the created user response', async ({ apiScenario }) => {
  const created = apiScenario.response();
  await apiExpect(created).toHaveStatus(201);
  await apiExpect(created).toHaveStatus([200, 201]);
  await apiExpect(created).toBeSuccessful();
  await apiExpect(created).toHaveJsonPath('name', 'Ada');
  await apiExpect(created).toHaveJsonPath('roles[0]', 'admin');
  await apiExpect(created).toHaveJsonPath('id');
  await apiExpect(created).not.toHaveJsonPath('missing');
  await apiExpect(created).toMatchJsonSubset({ name: 'Ada', roles: ['admin'] });
  await apiExpect(created).toHaveResponseHeader('content-type', /json/);
  await apiExpect(created).toHaveResponseHeader('content-type');
  await apiExpect(created).toRespondWithin(10_000);
  await apiExpect(created).toMatchJsonSchema({ type: 'object', required: ['name'] });
});

Then('the custom matchers reject wrong expectations with readable messages', async ({ apiScenario }) => {
  const created = apiScenario.response();
  await assert.rejects(apiExpect(created).toHaveStatus(200), /Expected status 200 but got 201/);
  await assert.rejects(apiExpect(created).toHaveJsonPath('name', 'Grace'), /Expected "name" to equal "Grace" but got "Ada"/);
  await assert.rejects(apiExpect(created).toHaveJsonPath('nope'), /to be present/);
  await assert.rejects(apiExpect(created).toMatchJsonSubset({ name: 'X' }), /does not match the expected subset/);
  await assert.rejects(apiExpect(created).toHaveResponseHeader('x-missing'), /was not sent/);
  await assert.rejects(
    apiExpect(created).toMatchJsonSchema({ type: 'object', required: ['absent'] }),
    /schema validation/,
  );
  await assert.rejects(apiExpect(created).toRespondWithin(-1), /within -1ms/);
});

Then('the custom matchers accept the response as unsuccessful and reject it as successful', async ({ apiScenario }) => {
  const missing = apiScenario.response();
  await assert.rejects(apiExpect(missing).toBeSuccessful(), /Expected a 2xx response but got 404/);
  await apiExpect(missing).not.toBeSuccessful();
});

// ---- exchange log, redaction and curl ----

Then('the exchange log records the call with the credentials masked', ({ apiClient }) => {
  const [exchange] = apiClient.exchanges();
  assert.strictEqual(exchange?.method, 'POST');
  assert.strictEqual(exchange?.status, 201);
  assert.strictEqual(exchange?.requestHeaders.Authorization, '[REDACTED]');
  assert.ok(exchange?.url.includes('apiKey=[REDACTED]'), exchange?.url);
  assert.ok(exchange?.url.includes('page=1'), exchange?.url);
  assert.strictEqual(exchange?.requestBody, '{"name":"Ada","password":"[REDACTED]"}');
  const everything = formatExchanges([...apiClient.exchanges()]);
  assert.ok(!everything.includes('super-secret-token'));
  assert.ok(!everything.includes('hunter2'));
  assert.ok(!everything.includes('qk-123'));
  assert.ok(everything.includes('POST'));
});

When(
  'I subscribe to the exchange log, send a GET request to {string}, unsubscribe and send it again',
  async ({ apiClient, vars }, target: string) => {
    const seen: string[] = [];
    const stop = apiClient.onExchange((e) => seen.push(`${e.method} ${e.status}`));
    await apiClient.get(vars.interpolate(target));
    stop();
    await apiClient.get(vars.interpolate(target));
    vars.set('exchangeListenerSeen', seen.join(','));
  },
);

Then('the exchange listener saw only {string}', ({ vars }, expected: string) => {
  assert.strictEqual(vars.get('exchangeListenerSeen'), expected);
});

When('I clear the exchange log', ({ apiClient }) => {
  apiClient.clearExchanges();
});

Then('the exchange log masks the XML credentials in the request', ({ apiClient }) => {
  const [exchange] = apiClient.exchanges();
  assert.strictEqual(
    exchange?.requestBody,
    '<Login><User>ada</User><Password>[REDACTED]</Password><soap:Token>[REDACTED]</soap:Token><Card secret="[REDACTED]">x</Card></Login>',
  );
  assert.doesNotMatch(exchange?.requestBody ?? '', /hunter2|tok-777|4321/);
});

Then('the exchange log masks the XML token and the session cookie in the response', ({ apiClient }) => {
  const [exchange] = apiClient.exchanges();
  assert.strictEqual(
    exchange?.responseBody,
    '<LoginResponse><Token>[REDACTED]</Token><User>ada</User></LoginResponse>',
  );
  assert.doesNotMatch(formatExchanges([...apiClient.exchanges()]), /live-token-value|live-session-value/);
});

Then('the redaction helpers mask credentials in headers, fields and bodies', () => {
  assert.deepStrictEqual(redactHeaders({ Authorization: 'x', 'X-Api-Key': 'y', Accept: 'z' }), {
    Authorization: '[REDACTED]',
    'X-Api-Key': '[REDACTED]',
    Accept: 'z',
  });
  assert.deepStrictEqual(redactFields({ user: { password: 'p', name: 'n' }, list: [{ token: 't' }] }), {
    user: { password: '[REDACTED]', name: 'n' },
    list: [{ token: '[REDACTED]' }],
  });
  assert.strictEqual(
    redactBody('password=p&name=n', 'application/x-www-form-urlencoded'),
    'password=%5BREDACTED%5D&name=n',
  );
  assert.strictEqual(redactBody('not json {', 'text/plain'), 'not json {');
  assert.strictEqual(redactBody(undefined, undefined), undefined);
});

Then('numeric and object secrets are masked by the redaction helpers', () => {
  assert.deepStrictEqual(
    redactFields({ password: 123456, pin: 9999, token: { value: 'abc' }, retries: 3, authorized: true }),
    { password: '[REDACTED]', pin: 9999, token: '[REDACTED]', retries: 3, authorized: true },
  );
  assert.strictEqual(
    redactBody('{"password":123456,"name":"Ada"}', 'application/json'),
    '{"password":"[REDACTED]","name":"Ada"}',
  );
});

Then('toCurl renders a masked pasteable command and can include credentials when redaction is off', () => {
  const command = toCurl({
    method: 'post',
    url: 'http://x.test/a?b=1',
    headers: { Authorization: 'Bearer abc', Accept: 'application/json' },
    body: `{"n":"it's"}`,
  });
  assert.strictEqual(
    command,
    `curl -X POST 'http://x.test/a?b=1' -H 'Authorization: [REDACTED]' -H 'Accept: application/json' --data-raw '{"n":"it'\\''s"}'`,
  );
  assert.ok(
    toCurl(
      { method: 'GET', url: 'http://x.test', headers: { Authorization: 'Bearer abc' } },
      { redact: false },
    ).includes('Bearer abc'),
  );
});

Then('the exchange log stores the Set-Cookie response header masked', ({ apiClient }) => {
  const exchange = apiClient.exchanges()[0];
  assert.strictEqual(exchange?.responseHeaders?.['set-cookie'], '[REDACTED]');
  assert.ok(!JSON.stringify(exchange).includes('abc123'));
  assert.ok(exchange?.responseHeaders?.['content-type']?.includes('json'));
});

Then('the exchange log masks the long token in the first URL and keeps the second URL readable', ({ apiClient }) => {
  const [reset, users] = apiClient.exchanges();
  assert.strictEqual(reset?.url, `${apiClient.getBaseUrl()}/reset/[REDACTED]`);
  assert.strictEqual(users?.url, `${apiClient.getBaseUrl()}/users/1`);
});

When(
  'I try to send a GET request to {string} through a client for the dead host {string}',
  async ({ apiFor, vars, attempt }, target: string, baseUrl: string) => {
    attempt.ran = true;
    attempt.error = undefined;
    const dead = await apiFor({ baseUrl: vars.interpolate(baseUrl) });
    const before = dead.exchanges().length;
    await dead.get(vars.interpolate(target)).catch(() => undefined);
    deadExchanges = dead.exchanges().slice(before);
  },
);

Then('the dead host exchanges contain neither {string} nor {string}', ({ vars }, first: string, second: string) => {
  const text = JSON.stringify(deadExchanges);
  assert.ok(!text.includes(vars.interpolate(first)), text);
  assert.ok(!text.includes(vars.interpolate(second)), text);
});

// ---- CleanupRegistry ----

When('I run a cleanup registry whose second step fails', async () => {
  const order: string[] = [];
  const registry = new CleanupRegistry();
  registry.add('first', () => void order.push('first'));
  registry.add('second (fails)', () => {
    order.push('second');
    throw new Error('boom');
  });
  registry.add('third', async () => void order.push('third'));
  assert.strictEqual(registry.pending, 3);
  const error = await registry.run().catch((e: unknown) => e);
  cleanupRun = { order, error: error instanceof Error ? error : undefined, registry };
});

Then('the cleanup ran the steps newest first and reported the one failure', () => {
  assert.ok(cleanupRun, 'the cleanup registry step must run first');
  assert.match(cleanupRun.error?.message ?? '', /1 cleanup step\(s\) failed:\n {2}second \(fails\): boom/);
  assert.deepStrictEqual(cleanupRun.order, ['third', 'second', 'first']);
});

Then('the cleanup registry is empty and running it again does nothing', async () => {
  assert.ok(cleanupRun, 'the cleanup registry step must run first');
  assert.strictEqual(cleanupRun.registry.pending, 0);
  await cleanupRun.registry.run();
});
