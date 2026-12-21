import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { remote } from '@automation/referenced-automation-utils';
import { createBdd } from 'playwright-bdd';
import { ApiKeyAuth, BearerAuth, OAuth2ClientCredentials } from '../../src/auth/authProvider';
import type { ApiClient } from '../../src/client/apiClient';
import { REDACTED, type Exchange } from '../../src/client/exchange';
import { paginateByCursor, paginateByPageNumber } from '../../src/pagination/paginate';
import {
  RemoteApiResponse,
  RemoteRequestContext,
  RemoteRequestError,
} from '../../src/remote/remoteRequestContext';
import type { ApiResponse } from '../../src/client/apiResponse';
import { startRemoteHarness, type RemoteHarness } from '../../tests/support/remoteHarness';
import { runPlaywright } from '../../tests/support/runPlaywright';
import { nestedRun } from './fixtures-internal';
import { test } from './fixtures';

const { Given, When, Then, Before, After } = createBdd(test);

// Every call below is sent through RemoteHost.http -> the stand-in agent -> this repo's test server, the way a call
// from the RDP host would be (tests/support/remoteHarness.ts). The real PowerShell/RDP agent is never exercised.

interface RemoteState {
  harness?: RemoteHarness;
  client?: ApiClient;
  responses: Map<string, ApiResponse>;
  error?: unknown;
  elapsedMs?: number;
  key: string;
  bytes?: Uint8Array;
  cookieValues?: string[];
  constructionErrors: Map<string, unknown>;
  denied?: { error?: unknown; calls: number };
  stale?: { firstStatus: number; error?: unknown };
  pageIds?: number[];
  cursorIds?: number[];
}

const state: RemoteState = { responses: new Map(), key: '', constructionErrors: new Map() };
let unique = 0;

Before(async () => {
  state.responses = new Map();
  state.constructionErrors = new Map();
  state.error = undefined;
  state.elapsedMs = undefined;
  state.bytes = undefined;
  state.cookieValues = undefined;
  state.denied = undefined;
  state.stale = undefined;
  state.pageIds = undefined;
  state.cursorIds = undefined;
  state.key = `remote-${Date.now()}-${unique++}`;
  state.harness = await startRemoteHarness();
  state.client = state.harness.client();
});

After(async () => {
  await state.harness?.close();
  state.harness = undefined;
  state.client = undefined;
});

function harness(): RemoteHarness {
  if (!state.harness) throw new Error('The remote harness is not running');
  return state.harness;
}
function client(): ApiClient {
  if (!state.client) throw new Error('No remote client yet: start the harness first');
  return state.client;
}
function sent(index: number) {
  const request = harness().sent.at(index);
  if (!request) throw new Error(`No remote request at index ${index}`);
  return request;
}
function response(label = 'last'): ApiResponse {
  const found = state.responses.get(label);
  if (!found) throw new Error(`No remote response labelled "${label}" yet`);
  return found;
}
function exchange(index: number): Exchange {
  const found = client().exchanges().at(index);
  if (!found) throw new Error(`No exchange at index ${index}`);
  return found;
}
function failure(): Error {
  if (!state.error) throw new Error('Expected the remote call to fail, but it succeeded');
  return state.error as Error;
}
function asText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}
async function capture(promise: Promise<unknown>): Promise<void> {
  state.error = undefined;
  const started = Date.now();
  await promise.then(
    () => undefined,
    (error: unknown) => (state.error = error),
  );
  state.elapsedMs = Date.now() - started;
}

// ---- setup ----

Given('a remote client through the stand-in agent', () => {
  state.client = harness().client();
});

Given('a remote client with a retry policy of {int} attempts and {int} ms backoff', ({}, attempts: number, backoffMs: number) => {
  state.client = harness().client().setRetryPolicy({ attempts, backoffMs });
});

// ---- basic sends (labelled, so a scenario can keep several responses) ----

When('I get {string} through the remote host as {string}', async ({}, path: string, label: string) => {
  const found = await client().get(path);
  state.responses.set(label, found);
  state.responses.set('last', found);
});

When('I get {string} through the remote host', async ({}, path: string) => {
  const found = await client().get(path);
  state.responses.set('last', found);
});

When('I head {string} through the remote host', async ({}, path: string) => {
  state.responses.set('last', await client().head(path));
});

When(
  'I create a user, update user {int} and delete user {int} through the remote host',
  async ({}, id: number, deleteId: number) => {
    const c = client();
    state.responses.set('created', await c.post('/users', { json: { name: 'Remote Ron', roles: ['a', 'b'] } }));
    state.responses.set('updated', await c.put('/users/{id}', { pathParams: { id }, json: { name: 'Seven' } }));
    state.responses.set('deleted', await c.delete(`/users/${deleteId}`));
  },
);

When('I probe search, headers, a user and a form through the remote host', async () => {
  const c = client();
  state.responses.set('search', await c.get('/search', { queryParams: { a: '1', tags: ['x', 'y'] } }));
  state.responses.set('echo', await c.get('/headers-echo', { headers: { 'X-Custom': 'remote-value' } }));
  state.responses.set('user', await c.get('/users/{id}', { pathParams: { id: 2 } }));
  state.responses.set('form', await c.post('/form-echo', { form: { a: 'x y', b: 2 } }));
});

When('I download the bytes through the remote host', async () => {
  state.bytes = await (await client().get('/download/bytes')).bytes();
});

When('I build a remote response with the joined Set-Cookie header', () => {
  const reply = new RemoteApiResponse({
    status: 200,
    statusText: 'OK',
    headers: { 'Set-Cookie': 'a=1; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT, b=2; HttpOnly' },
    bodyBase64: '',
    url: 'http://x.test/',
    durationMs: 1,
  });
  state.cookieValues = reply.headersArray().map((h) => h.value);
});

When('I try to get {string} through the remote host with fail on status code', async ({}, path: string) => {
  await capture(client().get(path, { failOnStatusCode: true }));
});

When('I get {string} through the remote host with max redirects {int} as {string}', async ({}, path: string, max: number, label: string) => {
  const found = await client().get(path, { maxRedirects: max });
  state.responses.set(label, found);
  state.responses.set('last', found);
});

When('I get user 1 three ways with TLS settings and then with the proxy on through the remote host', async () => {
  const c = client();
  await c.get('/users/1');
  await c.get('/users/1', { ignoreHTTPSErrors: true });
  await harness().client({ ignoreHTTPSErrors: true }).get('/users/1');
  await harness().client({ useProxy: true }).get('/users/1');
});

When('I try to post to the hanging endpoint through the remote host with a {int} ms timeout', async ({}, timeoutMs: number) => {
  await capture(client().post('/oauth/hang', { json: {}, timeoutMs }));
});

// ---- auth through the remote path ----

When('I get {string} through the remote host with bearer token {string} as {string}', async ({}, path: string, token: string, label: string) => {
  state.responses.set(label, await client().scoped({ auth: new BearerAuth(token) }).get(path));
});

When('I get {string} through the remote host with API key {string} in the header {string} as {string}', async ({}, path: string, keyValue: string, header: string, label: string) => {
  state.responses.set(label, await client().scoped({ auth: new ApiKeyAuth(header, keyValue) }).get(path));
});

When('I get {string} through the remote host with API key {string} in the query parameter {string} as {string}', async ({}, path: string, keyValue: string, param: string, label: string) => {
  state.responses.set(label, await client().scoped({ auth: new ApiKeyAuth(param, keyValue, 'query') }).get(path));
});

When('I get the OAuth protected resource through the remote host with the right client secret', async () => {
  const c = harness().client().setAuth(
    new OAuth2ClientCredentials({
      tokenUrl: `${harness().server.baseUrl}/oauth/token`,
      clientId: 'client',
      clientSecret: 'secret',
    }),
  );
  state.client = c;
  state.responses.set('last', await c.get('/protected/oauth'));
});

When('I try to get the OAuth protected resource through the remote host with the wrong client secret', async () => {
  const c = harness().client().setAuth(
    new OAuth2ClientCredentials({
      tokenUrl: `${harness().server.baseUrl}/oauth/token`,
      clientId: 'client',
      clientSecret: 'wrong',
    }),
  );
  await capture(c.get('/protected/oauth'));
});

// ---- client features on the remote path ----

When('I post a user with a secret password through the remote host with a bearer token', async () => {
  const c = harness().client().setAuth(new BearerAuth('super-secret-token-value'));
  state.client = c;
  await c.post('/users', { json: { name: 'Mask Me', password: 'hunter2-remote' } });
});

When('I get the flaky endpoint through the remote host with fail count {int}', async ({}, fail: number) => {
  state.responses.set('last', await client().get(`/flaky/${state.key}`, { queryParams: { fail } }));
});

When('I poll the job through the remote host until it is done', async () => {
  state.responses.set(
    'last',
    await client().poll('GET', `/jobs/${state.key}`, {
      until: (r) => r.get('state') === 'DONE',
      intervalsMs: [10],
      timeoutMs: 5000,
    }),
  );
});

When('I collect every page and cursor item through the remote host', async () => {
  const c = client();
  const byPage = await paginateByPageNumber<{ id: number }>(c, '/page-items', {
    itemsPath: 'items',
    pageSize: { param: 'pageSize', size: 2 },
  });
  state.pageIds = byPage.map((i) => i.id);
  const byCursor = await paginateByCursor<{ id: number }>(c, '/cursor-items', {
    itemsPath: 'items',
    nextCursorPath: 'next',
  });
  state.cursorIds = byCursor.map((i) => i.id);
});

// ---- refusals and agent failures ----

When('I try to post a multipart upload through the remote host', async () => {
  await capture(
    client().post('/upload', { multipart: { note: 'hello', file: { buffer: Buffer.from('x'), fileName: 'a.txt' } } }),
  );
});

When('I try to build remote contexts with storage state, client certificates and credentials', () => {
  for (const option of ['storageState', 'clientCertificates', 'httpCredentials'] as const) {
    try {
      new RemoteRequestContext(harness().host, { [option]: {} });
      state.constructionErrors.set(option, undefined);
    } catch (error) {
      state.constructionErrors.set(option, error);
    }
  }
});

When('I try to get {string} through a remote context with no base URL', async ({}, path: string) => {
  await capture(new RemoteRequestContext(harness().host).get(path));
});

When('I run a remote harness with only db allowed and try to get users', async () => {
  const denied = await startRemoteHarness({ allow: ['db'] });
  try {
    let error: unknown;
    await denied.client().get('/users').then(
      () => undefined,
      (e: unknown) => (error = e),
    );
    state.denied = { error, calls: denied.agentHttpCalls() };
  } finally {
    await denied.close();
  }
});

When('I crash a second remote agent and try to get a user again', async () => {
  const stale = await startRemoteHarness();
  try {
    const firstStatus = (await stale.client().get('/users/1')).status();
    await stale.agent.crash();
    let error: unknown;
    await stale.client().get('/users/1').then(
      () => undefined,
      (e: unknown) => (error = e),
    );
    state.stale = { firstStatus, error };
  } finally {
    await stale.close();
  }
});

// ---- remote assertions ----

Then('the remote response status is {int}', ({}, status: number) => {
  assert.strictEqual(response().status(), status);
});

Then('the {string} remote response status is {int}', ({}, label: string, status: number) => {
  assert.strictEqual(response(label).status(), status);
});

Then('the remote response field {string} equals {string}', ({}, field: string, expected: string) => {
  assert.strictEqual(asText(response().get(field)), expected);
});

Then('the {string} remote response field {string} equals {string}', ({}, label: string, field: string, expected: string) => {
  assert.strictEqual(asText(response(label).get(field)), expected);
});

Then('the remote response field {string} equals the number {float}', ({}, field: string, expected: number) => {
  assert.strictEqual(response().get(field), expected);
});

Then('the {string} remote response body equals JSON:', ({}, label: string, docString: string) => {
  assert.deepStrictEqual(response(label).body(), JSON.parse(docString));
});

Then('the {string} remote response body contains {string}', ({}, label: string, part: string) => {
  if (!JSON.stringify(response(label).body()).includes(part))
    throw new Error(`Expected the "${label}" body to contain ${JSON.stringify(part)}`);
});

Then('the remote response header {string} contains {string}', ({}, name: string, part: string) => {
  const value = response().header(name) ?? '';
  if (!value.includes(part)) throw new Error(`Expected header ${name} to contain ${part} but it was ${value}`);
});

Then('the remote response header {string} is {string}', ({}, name: string, expected: string) => {
  assert.strictEqual(response().header(name), expected);
});

Then('the {string} remote response header {string} is {string}', ({}, label: string, name: string, expected: string) => {
  assert.strictEqual(response(label).header(name), expected);
});

Then('the {string} remote response field {string} is not empty', ({}, label: string, field: string) => {
  const value = response(label).get(field);
  if (value === undefined || value === null || String(value) === '')
    throw new Error(`Expected "${field}" of the "${label}" response not to be empty but it was ${JSON.stringify(value)}`);
});

Then('the {string} remote response is not ok', ({}, label: string) => {
  assert.strictEqual(response(label).ok(), false);
});

Then('the agent has processed {int} http call(s)', ({}, count: number) => {
  assert.strictEqual(harness().agentHttpCalls(), count);
});

Then('the agent has processed at least {int} http calls', ({}, count: number) => {
  if (harness().agentHttpCalls() < count)
    throw new Error(`Expected at least ${count} agent http calls but saw ${harness().agentHttpCalls()}`);
});

Then('the test server last received {string}', ({}, url: string) => {
  assert.strictEqual(harness().server.requests.at(-1)?.url, url);
});

Then('the remote request methods were {string}', ({}, list: string) => {
  assert.deepStrictEqual(
    harness().sent.map((r) => r.method),
    list.split(','),
  );
});

Then('the remote request paths were {string}', ({}, list: string) => {
  assert.deepStrictEqual(
    harness().sent.map((r) => `${r.method} ${new URL(r.url).pathname}`),
    list.split(','),
  );
});

Then('remote request {int} has followRedirects {word}', ({}, index: number, word: string) => {
  assert.strictEqual(sent(index).followRedirects, word === 'true');
});

Then('remote request {int} has timeoutMs {int}', ({}, index: number, timeoutMs: number) => {
  assert.strictEqual(sent(index).timeoutMs, timeoutMs);
});

Then('remote request {int} has the header {string} equal to {string}', ({}, index: number, name: string, expected: string) => {
  assert.strictEqual(sent(index).headers?.[name], expected);
});

Then('remote request {int} has the content type {string}', ({}, index: number, expected: string) => {
  assert.strictEqual(sent(index).headers?.['Content-Type'], expected);
});

Then('the last remote request has the content type {string}', ({}, expected: string) => {
  assert.strictEqual(sent(-1).headers?.['Content-Type'], expected);
});

Then('the remote ignoreTlsErrors flags were {string}', ({}, list: string) => {
  assert.deepStrictEqual(
    harness().sent.slice(0, 3).map((r) => r.ignoreTlsErrors),
    list.split(',').map((s) => s === 'true'),
  );
});

Then('the remote proxy flags were {string}', ({}, list: string) => {
  assert.deepStrictEqual(
    harness().sent.map((r) => r.useProxy),
    list.split(',').map((s) => s === 'true'),
  );
});

Then('the remote bytes are {string}', ({}, list: string) => {
  assert.deepStrictEqual([...(state.bytes ?? [])], list.split(',').map(Number));
});

Then('the split cookie values are {string} and {string}', ({}, first: string, second: string) => {
  assert.deepStrictEqual(state.cookieValues, [first, second]);
});

Then('the remote request fails with a message matching {string}', ({}, pattern: string) => {
  const message = failure().message;
  if (!new RegExp(pattern).test(message))
    throw new Error(`Expected the remote failure to match /${pattern}/ but it was: ${message}`);
});

Then('the remote failure code is {string}', ({}, code: string) => {
  assert.ok(failure() instanceof RemoteRequestError, 'the failure is not a RemoteRequestError');
  assert.strictEqual((failure() as RemoteRequestError).code, code);
});

Then('the remote failure message contains {string}', ({}, part: string) => {
  if (!failure().message.includes(part))
    throw new Error(`Expected the remote failure to contain ${part} but it was: ${failure().message}`);
});

Then('the remote call took less than {int} ms', ({}, max: number) => {
  if ((state.elapsedMs ?? Infinity) >= max)
    throw new Error(`Expected the remote call to take under ${max} ms but it took ${state.elapsedMs} ms`);
});

Then('the remote exchange request header {string} is redacted', ({}, name: string) => {
  assert.strictEqual(exchange(0).requestHeaders[name], REDACTED);
});

Then('the remote exchange body does not contain {string}', ({}, part: string) => {
  if ((exchange(0).requestBody ?? '').includes(part))
    throw new Error(`Expected the exchange body not to contain ${part}`);
});

Then('the remote exchange body contains {string}', ({}, part: string) => {
  if (!(exchange(0).requestBody ?? '').includes(part))
    throw new Error(`Expected the exchange body to contain ${part} but it was: ${exchange(0).requestBody}`);
});

Then('the remote exchange log does not contain {string}', ({}, part: string) => {
  if (JSON.stringify(client().exchanges()).includes(part))
    throw new Error(`Expected the exchange log not to contain ${part}`);
});

Then('the first remote exchange URL contains {string}', ({}, part: string) => {
  if (!exchange(0).url.includes(part)) throw new Error(`Expected the first exchange URL to contain ${part}`);
});

Then('the remote exchange statuses were {string}', ({}, list: string) => {
  assert.deepStrictEqual(
    client().exchanges().map((e) => e.status),
    list.split(',').map(Number),
  );
});

Then('the remote page-number ids are {string}', ({}, list: string) => {
  assert.deepStrictEqual(state.pageIds, list.split(',').map(Number));
});

Then('the remote cursor ids are {string}', ({}, list: string) => {
  assert.deepStrictEqual(state.cursorIds, list.split(',').map(Number));
});

Then('each remote construction fails naming the option and the test machine', () => {
  for (const option of ['storageState', 'clientCertificates', 'httpCredentials'] as const) {
    const error = state.constructionErrors.get(option);
    if (!error) throw new Error(`Expected building a remote context with ${option} to throw`);
    if (!new RegExp(`"${option}".*Run this call from the test machine`, 's').test((error as Error).message))
      throw new Error(`Expected the ${option} failure to name the option and the test machine but it was: ${(error as Error).message}`);
  }
});

Then('the denied remote failure code is {string}', ({}, code: string) => {
  const error = state.denied?.error as RemoteRequestError | undefined;
  assert.ok(error instanceof RemoteRequestError, 'the denied failure is not a RemoteRequestError');
  assert.strictEqual(error.code, code);
});

Then('the denied remote failure message contains {string}', ({}, part: string) => {
  const message = (state.denied?.error as Error | undefined)?.message ?? '';
  if (!message.includes(part)) throw new Error(`Expected the denied failure to contain ${part} but it was: ${message}`);
});

Then('the denied harness processed {int} http calls', ({}, count: number) => {
  assert.strictEqual(state.denied?.calls, count);
});

Then('the stale remote first response status is {int}', ({}, status: number) => {
  assert.strictEqual(state.stale?.firstStatus, status);
});

Then('the stale remote failure code is {string}', ({}, code: string) => {
  const error = state.stale?.error as RemoteRequestError | undefined;
  assert.ok(error instanceof RemoteRequestError, 'the stale failure is not a RemoteRequestError');
  assert.strictEqual(error.code, code);
});

Then('the stale remote failure message matches {string}', ({}, pattern: string) => {
  const message = (state.stale?.error as Error | undefined)?.message ?? '';
  if (!new RegExp(pattern).test(message))
    throw new Error(`Expected the stale failure to match /${pattern}/ but it was: ${message}`);
});

Then('the stale remote failure cause is a RemoteError', () => {
  const error = state.stale?.error as RemoteRequestError | undefined;
  assert.ok(error?.cause instanceof remote.RemoteError, 'the stale failure cause is not a RemoteError');
});

// ---- remote fixtures, in a separate Playwright run (tests/support/remoteProject) ----
// API_VIA_REMOTE and the remote fixtures are env-driven, so they are proved in a SEPARATE Playwright process on the
// tiny remote project, exactly as tests/remoteFixtures.spec.ts did. Remote side: the stand-in agent only.

const remoteProject = path.join(__dirname, '..', '..', 'tests', 'support', 'remoteProject');
const remoteConfig = path.join(remoteProject, 'playwright.config.ts');

const REMOTE_OFF: Record<string, string | undefined> = {
  REMOTE_ENABLED: undefined,
  API_VIA_REMOTE: undefined,
  REMOTE_API_BASE_URL: undefined,
  API_BASE_URL: 'http://local-side.test',
};

function onEnv(shareDir: string, extra: Record<string, string | undefined>): Record<string, string | undefined> {
  return {
    ...REMOTE_OFF,
    REMOTE_ENABLED: 'true',
    REMOTE_RDP_HOST: 'rdp-host.test',
    REMOTE_AGENT_START: 'manual',
    REMOTE_SHARE_DIR: shareDir,
    REMOTE_POLL_MS: '20',
    REMOTE_HEARTBEAT_MS: '100',
    REMOTE_HEARTBEAT_STALE_MS: '1000',
    REMOTE_CONNECT_TIMEOUT_MS: '5000',
    REMOTE_REQUEST_TIMEOUT_MS: '5000',
    REMOTE_INNER: 'on',
    ...extra,
  };
}

function runRemoteProject(env: Record<string, string | undefined>): void {
  nestedRun.run = runPlaywright(remoteConfig, { cwd: os.tmpdir(), env });
}

When('I run the nested remote project with API_VIA_REMOTE on and a separate remote base URL', () => {
  const shareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-remote-inner-'));
  runRemoteProject(
    onEnv(shareDir, {
      API_VIA_REMOTE: 'true',
      REMOTE_API_BASE_URL: 'http://remote-side.test/api',
      API_BASE_URL: 'http://local-side.test',
      EXPECT_BASE: 'http://remote-side.test/api',
    }),
  );
});

When('I run the nested remote project without a separate remote base URL', () => {
  const shareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-remote-inner-'));
  runRemoteProject(onEnv(shareDir, { API_BASE_URL: 'http://fallback.test', EXPECT_BASE: 'http://fallback.test' }));
});

When('I run the nested remote project with the remote host off', () => {
  runRemoteProject({ ...REMOTE_OFF, REMOTE_INNER: 'off' });
});

When('I run the nested remote project with API_VIA_REMOTE on but the remote host off', () => {
  runRemoteProject({ ...REMOTE_OFF, API_VIA_REMOTE: 'true', REMOTE_INNER: 'off' });
});
