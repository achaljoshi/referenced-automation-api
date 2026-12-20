import * as assert from 'node:assert';
import { createBdd } from 'playwright-bdd';
import { fromXml } from '../../src/client/xml';
import { test } from './fixtures';
import { httpMethod } from './helpers';

const { When, Then } = createBdd(test);

// Steps converted from tests/assertions.spec.ts: GraphQL responses that are not really GraphQL, XML values
// staying text, and a direct client call to a full URL being refused. (The "BDD equality steps are typed"
// tests are compile-time assertions: they live in tests/support/typingAssertions.ts and are enforced by
// `npm run typecheck`, not by scenarios.)

// ---- expectNoGraphqlErrors needs a real GraphQL response ----

When(
  'I send the GraphQL query {string} to {string}',
  async ({ apiClient, vars, apiScenario }, query: string, path: string) => {
    apiScenario.lastResponse = await apiClient.graphql(vars.interpolate(query), undefined, {
      path: vars.interpolate(path),
    });
  },
);

Then(
  'the GraphQL response fails the no-errors check with a message matching {string}',
  ({ apiScenario }, pattern: string) => {
    assert.throws(() => apiScenario.response().expectNoGraphqlErrors(), new RegExp(pattern));
  },
);

// ---- XML values stay text ----

Then('the XML {string} parses to the JSON:', ({ vars }, xml: string, docString: string) => {
  assert.deepStrictEqual(fromXml(vars.interpolate(xml)), JSON.parse(docString));
});

// ---- a direct client call naming a full URL is refused (steps may name one; the client may not) ----

When(
  'I try to send a {word} request directly to {string}',
  async ({ apiClient, vars, attempt }, verb: string, target: string) => {
    attempt.ran = true;
    attempt.error = undefined;
    // Deliberately NOT the shared sendRequest helper: that one lifts the client's full-URL refusal for
    // steps, and this step exists to prove the client itself still refuses.
    await apiClient.request(httpMethod(verb), vars.interpolate(target)).catch((error: unknown) => {
      attempt.error = error instanceof Error ? error : new Error(String(error));
    });
  },
);
