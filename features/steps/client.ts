import * as assert from 'node:assert';
import { createBdd } from 'playwright-bdd';
import { getCorrelationId, setCorrelationId } from '@automation/referenced-automation-utils';
import { CORRELATION_HEADER } from '../../src/client/apiClient';
import { BearerAuth } from '../../src/auth/authProvider';
import { test } from './fixtures';
import { sendRequest } from './helpers';

const { Given, When, Then } = createBdd(test);

// Steps for the ApiClient's own API surface (converted from tests/apiClient.spec.ts): header CRUD on the client,
// array query values, {path} parameters, an XML body built from an object, in-memory multipart, the fluent
// response checks, a token supplier function and the correlation id. The business-readable sends/assertions
// come from the shared vocabulary in src/bdd/steps.ts.

// ---- header CRUD on the client itself ----

When('I remove the default header {string}', ({ apiClient, vars }, name: string) => {
  apiClient.removeHeader(vars.interpolate(name));
});

Then('the default header {string} is {string}', ({ apiClient, vars }, name: string, value: string) => {
  assert.strictEqual(apiClient.getHeader(vars.interpolate(name)), vars.interpolate(value));
});

Then('the default header {string} is not set', ({ apiClient, vars }, name: string) => {
  assert.strictEqual(apiClient.getHeader(vars.interpolate(name)), undefined);
});

When(
  'I send a {word} request to {string} with the header {string} set to {string} for this request only',
  async ({ apiClient, vars, apiScenario }, verb: string, path: string, name: string, value: string) => {
    await sendRequest({ apiClient, vars, apiScenario }, verb, path, {
      headers: { [vars.interpolate(name)]: vars.interpolate(value) },
    });
  },
);

// ---- query / path parameters given as JSON (array values, numeric ids) ----

When(
  'I send a {word} request to {string} with query parameters from JSON:',
  async ({ apiClient, vars, apiScenario }, verb: string, path: string, docString: string) => {
    await sendRequest({ apiClient, vars, apiScenario }, verb, path, {
      queryParams: vars.interpolateDeep(JSON.parse(docString)),
    });
  },
);

When(
  'I send a {word} request to {string} with path parameters from JSON:',
  async ({ apiClient, vars, apiScenario }, verb: string, path: string, docString: string) => {
    await sendRequest({ apiClient, vars, apiScenario }, verb, path, {
      pathParams: vars.interpolateDeep(JSON.parse(docString)),
    });
  },
);

When(
  'I try to send a {word} request to {string} with path parameters from JSON:',
  async (
    { apiClient, vars, apiScenario, attempt },
    verb: string,
    path: string,
    docString: string,
  ) => {
    attempt.ran = true;
    attempt.error = undefined;
    await sendRequest({ apiClient, vars, apiScenario }, verb, path, {
      pathParams: vars.interpolateDeep(JSON.parse(docString)),
    }).catch((error: unknown) => {
      attempt.error = error instanceof Error ? error : new Error(String(error));
    });
  },
);

// ---- body formats the shared vocabulary does not build ----

When(
  'I send a {word} request to {string} with an XML object from JSON:',
  async ({ apiClient, vars, apiScenario }, verb: string, path: string, docString: string) => {
    await sendRequest({ apiClient, vars, apiScenario }, verb, path, {
      xml: vars.interpolateDeep(JSON.parse(docString)),
    });
  },
);

When(
  'I send a {word} request to {string} with the multipart field {string} set to {string} and the in-memory file field {string} named {string} containing {string}',
  async (
    { apiClient, vars, apiScenario },
    verb: string,
    path: string,
    field: string,
    value: string,
    fileField: string,
    fileName: string,
    content: string,
  ) => {
    await sendRequest({ apiClient, vars, apiScenario }, verb, path, {
      multipart: {
        [vars.interpolate(field)]: vars.interpolate(value),
        [vars.interpolate(fileField)]: {
          fileName: vars.interpolate(fileName),
          mimeType: 'text/plain',
          buffer: Buffer.from(vars.interpolate(content)),
        },
      },
    });
  },
);

// ---- auth: a token supplier function ----

Given(
  'I am authenticated with a bearer token from a supplier function returning {string}',
  ({ apiClient, vars }, token: string) => {
    const value = vars.interpolate(token);
    apiClient.setAuth(new BearerAuth(() => value));
  },
);

// ---- fluent response checks (expectStatus / expectValue / expectSchema on the wrapper) ----

Then(
  'the response value of {string} is {string} according to the response helper',
  ({ apiScenario, vars }, field: string, expected: string) => {
    apiScenario.response().expectValue(field, vars.interpolate(expected));
  },
);

Then('the response matches the JSON schema:', ({ apiScenario, vars }, docString: string) => {
  apiScenario.response().expectSchema(vars.interpolateDeep(JSON.parse(docString)));
});

Then(
  'expecting the response status {int} throws a message matching {string}',
  ({ apiScenario }, status: number, pattern: string) => {
    assert.throws(() => apiScenario.response().expectStatus(status), new RegExp(pattern));
  },
);

// ---- correlation id ----
// The BDD test fixture activates a per-test correlation id, so these steps switch it off (or set the flow id)
// for the two calls, remember what each call actually carried, and always leave it switched off afterwards:
// the Then steps assert on the remembered values, never on state a later scenario could inherit.

async function twoCorrelationIds(
  apiClient: Parameters<typeof sendRequest>[0]['apiClient'],
  path: string,
  activeId: string | undefined,
): Promise<{ first: unknown; second: unknown; activeAfter: string | undefined }> {
  setCorrelationId(activeId);
  try {
    const header = `headers.${CORRELATION_HEADER.toLowerCase()}`;
    const first = await apiClient.get(path);
    const second = await apiClient.get(path);
    return {
      first: first.get(header),
      second: second.get(header),
      activeAfter: getCorrelationId(),
    };
  } finally {
    setCorrelationId(undefined);
  }
}

When(
  'I send two GET requests to {string} with no active correlation id',
  async ({ apiClient, vars }, path: string) => {
    const { first, second } = await twoCorrelationIds(apiClient, vars.interpolate(path), undefined);
    vars.set('correlationFirst', first);
    vars.set('correlationSecond', second);
  },
);

When(
  'I send two GET requests to {string} with the active correlation id {string}',
  async ({ apiClient, vars }, path: string, id: string) => {
    const wanted = vars.interpolate(id);
    const { first, second, activeAfter } = await twoCorrelationIds(
      apiClient,
      vars.interpolate(path),
      wanted,
    );
    vars.set('correlationFirst', first);
    vars.set('correlationSecond', second);
    vars.set('correlationActive', activeAfter);
  },
);

Then('the two correlation ids are distinct UUIDs', ({ vars }) => {
  const first = vars.get('correlationFirst');
  const second = vars.get('correlationSecond');
  assert.match(first ?? '', /^[0-9a-f-]{36}$/);
  assert.match(second ?? '', /^[0-9a-f-]{36}$/);
  assert.notStrictEqual(first, second);
});

Then(
  'the two correlation ids are both {string} and the active correlation id was {string}',
  ({ vars }, id: string, active: string) => {
    assert.strictEqual(vars.get('correlationFirst'), vars.interpolate(id));
    assert.strictEqual(vars.get('correlationSecond'), vars.interpolate(id));
    assert.strictEqual(vars.get('correlationActive'), vars.interpolate(active));
  },
);
