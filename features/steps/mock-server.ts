import * as assert from 'node:assert';
import * as os from 'node:os';
import {
  request as playwrightRequest,
  type APIRequestContext,
  type APIResponse,
} from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { test } from './fixtures';
import { MockServer } from '../../src/mock/mockServer';

const { Given, When, Then, Before, After } = createBdd(test);

// Steps for the MockServer class itself (handler functions, lifecycle, binding), as opposed to
// features/steps/mock.ts, whose steps write answers as data on the shared `mockServer` fixture.
// Servers a scenario creates for itself live in this module's state, reset before each scenario
// and stopped after it (Playwright runs one scenario at a time per worker process).

interface LastResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  body: unknown;
}

interface MockServerState {
  own: MockServer[];
  current?: MockServer;
  other?: MockServer;
  context?: APIRequestContext;
  last?: LastResponse;
  error?: Error;
  noExternalAddress: boolean;
  arrived: boolean;
  pending?: Promise<unknown>;
  stopMs?: number;
}

let state: MockServerState;

function reset(): void {
  state = { own: [], noExternalAddress: false, arrived: false };
}
reset();

Before(async () => {
  reset();
});

After(async () => {
  for (const server of state.own) await server.stop().catch(() => undefined);
  if (state.other) await state.other.stop().catch(() => undefined);
  await state.context?.dispose().catch(() => undefined);
  reset();
});

async function context(): Promise<APIRequestContext> {
  state.context ??= await playwrightRequest.newContext();
  return state.context;
}

function current(): MockServer {
  if (!state.current) throw new Error('No standalone mock server: start one with a Given step first');
  return state.current;
}

async function remember(response: APIResponse): Promise<void> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  state.last = { status: response.status(), headers: response.headers(), text, body };
}

function last(): LastResponse {
  if (!state.last) throw new Error('No mock server response yet: send a request first');
  return state.last;
}

// ---- handler functions on the shared mock server (the `mockServer` fixture) ----

Given('a mock server is running', ({ mockServer }) => {
  // Asking for the fixture is what starts it; the scenario's requests go to its base URL.
  void mockServer.baseUrl;
});

Given(
  'the mock server handler for GET {string} returns the path id as a number and the name {string}',
  ({ mockServer }, path: string, name: string) => {
    mockServer.get(path, (req) => ({ id: Number(req.params.id), name }));
  },
);

Given(
  'the mock server route for POST {string} answers {int} with the header {string} as {string} and merges the request body after an id of {int}',
  (
    { mockServer },
    path: string,
    status: number,
    header: string,
    value: string,
    id: number,
  ) => {
    mockServer.route({
      method: 'POST',
      path,
      handler: (req) => ({
        status,
        headers: { [header]: value },
        body: { id, ...(req.body as Record<string, unknown>) },
      }),
    });
  },
);

When(
  'I send a GET request for {string} to the mock server',
  async ({ mockServer }, path: string) => {
    await remember(await (await context()).get(`${mockServer.baseUrl}${path}`));
  },
);

When(
  'I send a POST request for {string} to the mock server with JSON:',
  async ({ mockServer }, path: string, docString: string) => {
    await remember(
      await (await context()).post(`${mockServer.baseUrl}${path}`, {
        data: JSON.parse(docString),
      }),
    );
  },
);

// ---- a standalone MockServer a scenario creates and manages itself ----

Given('a standalone mock server is started', async () => {
  const server = new MockServer();
  state.own.push(server);
  state.current = server;
  await server.start();
});

Given('a standalone mock server is created but not started', () => {
  const server = new MockServer();
  state.own.push(server);
  state.current = server;
});

Given(
  'the standalone mock server handler for GET {string} throws {string}',
  ({}, path: string, message: string) => {
    current().get(path, () => {
      throw new Error(message);
    });
  },
);

Given(
  'the standalone mock server route for POST {string} throws {string} asynchronously',
  ({}, path: string, message: string) => {
    current().route({
      method: 'POST',
      path,
      handler: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new Error(message);
      },
    });
  },
);

Given(
  'the standalone mock server answers GET {string} with the JSON body:',
  ({}, path: string, docString: string) => {
    current().get(path, JSON.parse(docString));
  },
);

Given(
  'the standalone mock server handler for GET {string} never answers',
  ({}, path: string) => {
    current().get(path, () => {
      state.arrived = true;
      return new Promise(() => undefined); // never answers
    });
  },
);

When(
  'I send a GET request for {string} to the standalone mock server',
  async ({}, path: string) => {
    await remember(await (await context()).get(`${current().baseUrl}${path}`));
  },
);

When(
  'I send a POST request for {string} to the standalone mock server with JSON:',
  async ({}, path: string, docString: string) => {
    await remember(
      await (await context()).post(`${current().baseUrl}${path}`, {
        data: JSON.parse(docString),
      }),
    );
  },
);

// ---- assertions on the last response, whichever server answered ----

Then('the mock server response status is {int}', ({}, status: number) => {
  assert.strictEqual(last().status, status);
});

Then('the mock server response body is exactly JSON:', ({}, docString: string) => {
  assert.deepStrictEqual(last().body, JSON.parse(docString));
});

Then(
  'the mock server response header {string} is {string}',
  ({}, name: string, value: string) => {
    assert.strictEqual(last().headers[name.toLowerCase()], value);
  },
);

Then(
  'the mock server response field {string} contains {string}',
  ({}, field: string, part: string) => {
    const actual = (last().body as Record<string, unknown>)?.[field];
    if (typeof actual !== 'string' || !actual.includes(part))
      throw new Error(
        `Expected response field "${field}" to contain ${JSON.stringify(part)} but it was ${JSON.stringify(actual)}`,
      );
  },
);

// ---- the server is local only ----

Then('the standalone mock server base URL host is {string}', ({}, host: string) => {
  assert.strictEqual(new URL(current().baseUrl).hostname, host);
});

When(
  'I try to send a GET request for {string} to the standalone mock server via the machine network address',
  async ({}, path: string) => {
    const externalAddress = Object.values(os.networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
    if (externalAddress === undefined) {
      // The plain spec skips in this case: this machine has no non-loopback IPv4 address to probe.
      state.noExternalAddress = true;
      return;
    }
    const port = new URL(current().baseUrl).port;
    state.error = await (await context())
      .get(`http://${externalAddress}:${port}${path}`, { timeout: 3000 })
      .then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
      );
  },
);

Then('the network address request is refused with a connection error', () => {
  if (state.noExternalAddress) return; // skipped, as in the plain spec
  if (!state.error)
    throw new Error('Expected the request via the machine network address to be refused, but it succeeded');
  if (!/ECONNREFUSED|ECONNRESET|connect/i.test(state.error.message))
    throw new Error(`Expected a connection refusal but got: ${state.error.message}`);
});

// ---- stopping and starting ----

When(
  'I start a GET request for {string} to the standalone mock server without waiting for the answer',
  ({}, path: string) => {
    state.pending = (async () =>
      (await context()).get(`${current().baseUrl}${path}`, { timeout: 20_000 }).then(
        () => 'answered',
        (error: unknown) => error,
      ))();
  },
);

When('the hanging request has reached the standalone mock server', async () => {
  const deadline = Date.now() + 5000;
  while (!state.arrived && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 10));
  if (!state.arrived) throw new Error('The hanging request never reached the standalone mock server');
});

When('I stop the standalone mock server and measure how long it takes', async () => {
  const startedAt = Date.now();
  await current().stop();
  state.stopMs = Date.now() - startedAt;
});

Then('stopping the standalone mock server took less than {int} ms', ({}, maxMs: number) => {
  if (state.stopMs === undefined) throw new Error('The standalone mock server has not been stopped yet');
  if (state.stopMs >= maxMs)
    throw new Error(`Expected stop() to take less than ${maxMs} ms but it took ${state.stopMs} ms`);
});

Then('the hanging request ends with an error when the server stops', async () => {
  const result = await state.pending;
  if (!(result instanceof Error))
    throw new Error(`Expected the hanging request to end with an error but it ${String(result)}`);
});

When('I stop the standalone mock server', async () => {
  try {
    await current().stop();
    state.error = undefined;
  } catch (error) {
    state.error = error instanceof Error ? error : new Error(String(error));
  }
});

When('I start the standalone mock server', async () => {
  try {
    await current().start();
    state.error = undefined;
  } catch (error) {
    state.error = error instanceof Error ? error : new Error(String(error));
  }
});

Then('no mock server error has occurred', () => {
  if (state.error) throw new Error(`Expected no mock server error but got: ${state.error.message}`);
});

When(
  'I try to start another standalone mock server on the port of the standalone mock server',
  async () => {
    const other = new MockServer();
    state.other = other;
    state.own.push(other);
    const port = Number(new URL(current().baseUrl).port);
    state.error = await other.start(port).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );
  },
);

Then(
  'the other mock server fails to start with a message matching {string}',
  ({}, pattern: string) => {
    if (!state.error)
      throw new Error('Expected starting the other mock server to fail, but it started');
    if (!new RegExp(pattern).test(state.error.message))
      throw new Error(`Expected the failure to match /${pattern}/ but it was: ${state.error.message}`);
  },
);
