import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { test } from './fixtures';
import {
  recordApiTraffic,
  playApiRecording,
  type ApiRecording,
  type PlayApiRecordingHandle,
  type RecordApiTrafficHandle,
} from '../../src/mock/recorder';
import {
  startTestServer,
  stopTestServer,
  type TestServerHandle,
} from '../../tests/support/testServer';

const { Given, When, Then, Before, After } = createBdd(test);

// Steps for recordApiTraffic / playApiRecording (plan §5a: record-and-play driven from BDD).
// Each scenario starts its OWN test server (imported directly, not the worker-scoped fixture),
// so a scenario can stop it mid-scenario and prove a replay needs no live backend - exactly
// what the plain recorder spec did. Named recordings live under test-results/bdd-recordings/
// so a later scenario can replay a recording an earlier scenario saved.

interface RecordReplayState {
  server?: TestServerHandle;
  baseUrl?: string;
  recordHandle?: RecordApiTrafficHandle;
  recordingFile?: string;
  replay?: PlayApiRecordingHandle;
  strictReplay?: PlayApiRecordingHandle;
  lenientReplay?: PlayApiRecordingHandle;
  replayedUrl?: string;
  lastStatus?: number;
  lastText?: string;
  gotoError?: Error;
  requestsBeforeReplay?: number;
}

let state: RecordReplayState = {};

Before(async () => {
  state = {};
});

After(async () => {
  if (state.server) await stopTestServer(state.server).catch(() => undefined);
  state = {};
});

function namedRecordingFile(name: string): string {
  return path.join(process.cwd(), 'test-results', 'bdd-recordings', `${name}.json`);
}

function baseUrl(): string {
  if (!state.baseUrl) throw new Error('No recording test server: start one with a Given step first');
  return state.baseUrl;
}

async function readRecording(file: string): Promise<ApiRecording> {
  return JSON.parse(await fs.promises.readFile(file, 'utf-8')) as ApiRecording;
}

async function savedRecording(): Promise<ApiRecording> {
  if (!state.recordingFile) throw new Error('No recording has been started yet');
  return readRecording(state.recordingFile);
}

async function openPath(page: Page, target: string): Promise<void> {
  const response = await page.goto(target);
  state.lastStatus = response?.status();
  state.lastText = await page.locator('body').innerText();
  state.gotoError = undefined;
}

/** Produces the named recording the same way the record scenario does, when a replay scenario runs before it. */
async function ensureNamedRecording(page: Page, name: string): Promise<void> {
  const file = namedRecordingFile(name);
  if (fs.existsSync(file)) return;
  const server = await startTestServer();
  try {
    const handle = await recordApiTraffic(page, `${server.baseUrl}/users`, file);
    await page.goto(`${server.baseUrl}/users`);
    await handle.save();
  } finally {
    await stopTestServer(server);
  }
}

// ---- recording ----

Given('a recording test server is running', async () => {
  state.server = await startTestServer();
  state.baseUrl = state.server.baseUrl;
});

When(
  'I start recording the test server traffic for {string} as the recording {string}',
  async ({ page }, pathPart: string, name: string) => {
    state.recordingFile = namedRecordingFile(name);
    state.recordHandle = await recordApiTraffic(page, `${baseUrl()}${pathPart}`, state.recordingFile);
  },
);

When(
  'I start recording test server traffic matching {string}',
  async ({ page, $testInfo }, pattern: string) => {
    state.recordingFile = $testInfo.outputPath('recording.json');
    state.recordHandle = await recordApiTraffic(page, `${baseUrl()}${pattern}`, state.recordingFile);
  },
);

When('I save the API recording', async () => {
  if (!state.recordHandle) throw new Error('Recording has not been started');
  await state.recordHandle.save();
  state.recordHandle = undefined;
});

When('the recording test server is stopped', async () => {
  if (!state.server) throw new Error('The recording test server is not running');
  const server = state.server;
  state.server = undefined;
  await stopTestServer(server);
});

// ---- opening pages against the test server (or a recorded URL) ----

When(
  'I open the test server path {string} in the page',
  async ({ page }, pathPart: string) => {
    await openPath(page, `${baseUrl()}${pathPart}`);
  },
);

When(
  'I try to open the test server path {string} in the page',
  async ({ page }, pathPart: string) => {
    try {
      await openPath(page, `${baseUrl()}${pathPart}`);
    } catch (error) {
      state.gotoError = error instanceof Error ? error : new Error(String(error));
    }
  },
);

Then('the opened page status was {int}', ({}, status: number) => {
  assert.strictEqual(state.lastStatus, status);
});

Then('the opened page body contains {string}', ({}, text: string) => {
  if (!state.lastText?.includes(text))
    throw new Error(`Expected the page body to contain ${JSON.stringify(text)} but it was: ${state.lastText}`);
});

Then('the opened page body matches JSON:', ({}, docString: string) => {
  const actual = JSON.parse(state.lastText ?? '') as Record<string, unknown>;
  const expected = JSON.parse(docString) as Record<string, unknown>;
  for (const [key, value] of Object.entries(expected)) assert.deepStrictEqual(actual[key], value);
});

Then(
  'opening the test server page fails with a message matching {string}',
  ({}, pattern: string) => {
    if (!state.gotoError) throw new Error('Expected opening the page to fail, but it succeeded');
    if (!new RegExp(pattern).test(state.gotoError.message))
      throw new Error(
        `Expected the failure to match /${pattern}/ but it was: ${state.gotoError.message}`,
      );
  },
);

// ---- assertions on the saved recording file ----

Then('the saved recording has {int} entries', async ({}, count: number) => {
  assert.strictEqual((await savedRecording()).entries.length, count);
});

Then(
  'the saved recording entry {int} is a GET for the test server path {string} with status {int}',
  async ({}, index: number, pathPart: string, status: number) => {
    const entry = (await savedRecording()).entries[index - 1];
    assert.ok(entry, `The recording has no entry ${index}`);
    assert.strictEqual(entry.method, 'GET');
    assert.strictEqual(entry.url, `${baseUrl()}${pathPart}`);
    assert.strictEqual(entry.status, status);
  },
);

Then('the saved recording does not contain any of the secrets:', async ({}, docString: string) => {
  if (!state.recordingFile) throw new Error('No recording has been started yet');
  const text = await fs.promises.readFile(state.recordingFile, 'utf-8');
  for (const secret of docString.split('\n').map((line) => line.trim()).filter(Boolean))
    if (text.includes(secret))
      throw new Error(`The recording must not contain the secret ${JSON.stringify(secret)}`);
});

Then('the saved recording entry has no {string} header', async ({}, header: string) => {
  const [entry] = (await savedRecording()).entries;
  assert.ok(entry, 'The recording has no entries');
  assert.strictEqual(entry.headers[header.toLowerCase()], undefined);
});

Then(
  'the saved recording entry header {string} is {string}',
  async ({}, header: string, value: string) => {
    const [entry] = (await savedRecording()).entries;
    assert.ok(entry, 'The recording has no entries');
    assert.strictEqual(entry.headers[header.toLowerCase()], value);
  },
);

Then('the saved recording entry URL contains {string}', async ({}, part: string) => {
  const [entry] = (await savedRecording()).entries;
  assert.ok(entry, 'The recording has no entries');
  if (!entry.url.includes(part))
    throw new Error(`Expected the recorded URL to contain ${JSON.stringify(part)} but it was ${entry.url}`);
});

Then('the saved recording entry body matches JSON:', async ({}, docString: string) => {
  const [entry] = (await savedRecording()).entries;
  assert.ok(entry, 'The recording has no entries');
  const body = JSON.parse(Buffer.from(entry.body, 'base64').toString()) as Record<string, unknown>;
  const expected = JSON.parse(docString) as Record<string, unknown>;
  for (const [key, value] of Object.entries(expected)) assert.deepStrictEqual(body[key], value);
});

// ---- replay ----

Given('the API recording {string} is replayed', async ({ page }, name: string) => {
  await ensureNamedRecording(page, name);
  state.recordingFile = namedRecordingFile(name);
  const recording = await readRecording(state.recordingFile);
  const [entry] = recording.entries;
  if (!entry) throw new Error(`The recording "${name}" has no entries`);
  state.replayedUrl = entry.url;
  state.baseUrl = new URL(entry.url).origin;
  state.replay = await playApiRecording(page, state.recordingFile, entry.url);
});

When('I open the recorded URL in the page', async ({ page }) => {
  if (!state.replayedUrl) throw new Error('No recording is being replayed');
  await openPath(page, state.replayedUrl);
});

Then('the opened page body equals the recorded response body', async () => {
  const recording = await readRecording(state.recordingFile ?? '');
  const [entry] = recording.entries;
  assert.ok(entry, 'The recording has no entries');
  assert.strictEqual(state.lastText, Buffer.from(entry.body, 'base64').toString());
});

When(
  'I replay the saved recording matching {string}',
  async ({ page }, pattern: string) => {
    if (!state.recordingFile) throw new Error('No recording has been saved yet');
    state.requestsBeforeReplay = state.server?.requests.length ?? 0;
    state.replay = await playApiRecording(page, state.recordingFile, `${baseUrl()}${pattern}`);
  },
);

When(
  'I replay the saved recording matching {string} letting unmatched requests continue to the network',
  async ({ page }, pattern: string) => {
    if (!state.recordingFile) throw new Error('No recording has been saved yet');
    state.requestsBeforeReplay = state.server?.requests.length ?? 0;
    state.replay = await playApiRecording(page, state.recordingFile, `${baseUrl()}${pattern}`, {
      onMiss: 'continue',
    });
  },
);

When(
  'I replay the saved recording matching {string} as the strict replay',
  async ({ page }, pattern: string) => {
    if (!state.recordingFile) throw new Error('No recording has been saved yet');
    state.strictReplay = await playApiRecording(page, state.recordingFile, `${baseUrl()}${pattern}`);
  },
);

When(
  'I replay the saved recording matching {string} as the lenient replay ignoring volatile query parameters',
  async ({ page }, pattern: string) => {
    if (!state.recordingFile) throw new Error('No recording has been saved yet');
    state.lenientReplay = await playApiRecording(page, state.recordingFile, `${baseUrl()}${pattern}`, {
      ignoreQueryParams: ['_', /^ts/],
    });
  },
);

When(
  'I remove the page route for test server traffic matching {string}',
  async ({ page }, pattern: string) => {
    await page.unroute(`${baseUrl()}${pattern}`);
  },
);

Then('the replay has no unmatched requests', () => {
  assert.deepStrictEqual(state.replay?.unmatched, []);
});

Then('the lenient replay has no unmatched requests', () => {
  assert.deepStrictEqual(state.lenientReplay?.unmatched, []);
});

Then('the strict replay has {int} unmatched request(s)', ({}, count: number) => {
  assert.strictEqual(state.strictReplay?.unmatched.length, count);
});

Then(
  'the replay unmatched requests are exactly the request {string}',
  ({}, request: string) => {
    const [method, pathPart] = request.split(' ', 2);
    assert.deepStrictEqual(state.replay?.unmatched, [`${method} ${baseUrl()}${pathPart}`]);
  },
);

Then('the live server received no requests since the replay started', () => {
  if (!state.server) throw new Error('The recording test server is not running');
  assert.deepStrictEqual(state.server.requests.slice(state.requestsBeforeReplay ?? 0), []);
});
