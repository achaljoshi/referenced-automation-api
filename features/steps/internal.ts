import * as assert from 'node:assert';
import { createBdd } from 'playwright-bdd';
import * as utils from '@automation/referenced-automation-utils';
import { ApiClient, ApiResponse } from '../../src';
import { joinUrl } from '../../src/client/apiClient';
import { safeUrl } from '../../src/client/logging';
import { test } from './fixtures';
import { httpMethod } from './helpers';

const { Given, When, Then } = createBdd(test);

// Internal steps converted from tests/baseUrl.spec.ts (joinUrl unit semantics, the client's full-URL
// refusal, placeholders without a value) and tests/utilsContract.spec.ts (what this package imports from
// the utils package is still there and wired in). These call the library directly because what they check
// is the library's own guard rails, not a request a person would write.

// ---- joinUrl ----

Then('joinUrl of {string} and {string} is {string}', ({}, base: string, path: string, expected: string) => {
  assert.strictEqual(joinUrl(base, path), expected);
});

// ---- safeUrl: never logs a credential from the query string or the path ----

Then('safeUrl of {string} is {string}', ({}, url: string, expected: string) => {
  assert.strictEqual(safeUrl(url), expected);
});

// ---- a full URL in place of a path, handed to the client directly ----

When(
  'I try to send a {word} request directly to the full URL {string}',
  async ({ apiClient, vars, attempt }, verb: string, target: string) => {
    attempt.ran = true;
    attempt.error = undefined;
    await apiClient.request(httpMethod(verb), vars.interpolate(target)).catch((error: unknown) => {
      attempt.error = error instanceof Error ? error : new Error(String(error));
    });
  },
);

When(
  'I try to send a {word} request directly to the full URL {string} with JSON:',
  async ({ apiClient, vars, attempt }, verb: string, target: string, docString: string) => {
    attempt.ran = true;
    attempt.error = undefined;
    await apiClient
      .request(httpMethod(verb), vars.interpolate(target), {
        json: vars.interpolateDeep(JSON.parse(docString)),
      })
      .catch((error: unknown) => {
        attempt.error = error instanceof Error ? error : new Error(String(error));
      });
  },
);

When(
  'I try to send a {word} request to {string} with no path parameters',
  async ({ apiClient, vars, attempt }, verb: string, target: string) => {
    attempt.ran = true;
    attempt.error = undefined;
    await apiClient.request(httpMethod(verb), vars.interpolate(target)).catch((error: unknown) => {
      attempt.error = error instanceof Error ? error : new Error(String(error));
    });
  },
);

Then('the {word} service has received {int} request(s) in total', ({ services }, name: string, count: number) => {
  assert.strictEqual(services.get(name).requests.length, count);
});

Given('I remember how many requests the {word} service has received', ({ services, vars }, name: string) => {
  vars.set(`requestsBefore:${name}`, services.get(name).requests.length);
});

Then('the {word} service has received no new requests', ({ services, vars }, name: string) => {
  assert.strictEqual(
    services.get(name).requests.length,
    Number(vars.get(`requestsBefore:${name}`)),
  );
});

// ---- the utils contract ----

Then('the utils functions this package imports are all functions:', ({}, table) => {
  const names = table.raw().map((row: string[]) => row[0]) as Array<keyof typeof utils>;
  for (const name of names)
    assert.strictEqual(typeof utils[name], 'function', String(name));
});

Then('the utils logger and placeholder helpers are wired in', () => {
  assert.strictEqual(typeof utils.logger.info, 'function');
  assert.strictEqual(typeof utils.placeholders.ScenarioVariables, 'function');
  assert.strictEqual(typeof utils.placeholders.randomValue, 'function');
  assert.strictEqual(typeof utils.placeholders.relativeDate, 'function');
});

Then('ApiResponse traversal is wired to the utils path lookup', () => {
  assert.strictEqual(utils.getPath({ a: [{ b: 1 }] }, 'a[0].b'), 1);
  assert.strictEqual(typeof ApiClient, 'function');
  assert.strictEqual(typeof ApiResponse.from, 'function');
});
