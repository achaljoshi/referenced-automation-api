import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createBdd } from 'playwright-bdd';
import { runPlaywright, type InnerRun } from '../../tests/support/runPlaywright';
import { test } from './fixtures';

const { When, Then } = createBdd(test);

/**
 * Shared state for the nested-run harness steps: a step in this file (or in remote.ts, for the remote project)
 * runs a SEPARATE Playwright process through tests/support/runPlaywright.ts and stores the result here; the
 * "Then the nested run ..." steps below assert on it (exit counts and the failure summary). This is how the
 * fixture/project-config behaviour that only exists in a whole run (which `.env` a fixture reads, what a
 * project's `use` options do) is exercised from a scenario, without reimplementing the harness.
 */
export const nestedRun: { run?: InnerRun } = {};

const repoRoot = path.resolve(__dirname, '..', '..');

function store(run: InnerRun): void {
  nestedRun.run = run;
}

function lastRun(): InnerRun {
  if (!nestedRun.run) throw new Error('No nested run yet: a "When I run the nested ..." step must come first');
  return nestedRun.run;
}

// ---- generic assertions on the last nested run (also used by the remote-fixture scenarios in remote.ts) ----

Then('the nested run passed {int} and failed {int}', ({}, passed: number, failed: number) => {
  const run = lastRun();
  assert.deepStrictEqual({ passed: run.passed, failed: run.failed }, { passed, failed }, run.summary);
});

Then(
  'the nested run passed {int}, failed {int} and skipped {int}',
  ({}, passed: number, failed: number, skipped: number) => {
    const run = lastRun();
    assert.deepStrictEqual(
      { passed: run.passed, failed: run.failed, skipped: run.skipped },
      { passed, failed, skipped },
      run.summary,
    );
  },
);

Then('the nested run summary matches {string}', ({}, pattern: string) => {
  const run = lastRun();
  if (!new RegExp(pattern).test(run.summary))
    throw new Error(`Expected the nested run summary to match /${pattern}/ but it was: ${run.summary}`);
});

// ---- the .env project: the apiClient fixture reads the project's .env from the config folder ----

When('I run the nested env project from a different working directory', () => {
  const configDir = path.join(repoRoot, 'tests', 'support', 'envProject');
  store(
    runPlaywright(path.join(configDir, 'playwright.config.ts'), {
      cwd: os.tmpdir(), // not the project: the old loadEnv() read .env files from here and found none
      env: { API_BASE_URL: undefined, ENV: undefined, ENVIRONMENT: undefined },
    }),
  );
});

// ---- generated nested projects for the project-`use` / apiFor fixture behaviour ----
// Each project is written to a temp folder at run time (nothing is added under tests/support) and run through the
// same runPlaywright helper. The inner specs are the original apiFixtures.spec.ts cases, verbatim in substance,
// importing the real fixtures from src/fixtures/apiFixtures.

function writeProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-fixtures-inner-'));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

function configFor(extra: string): string {
  // The generated project lives in a temp folder, so the config imports @playwright/test by absolute path
  // (a bare '@playwright/test' would not resolve outside the repo); the inner spec only imports repo files
  // by absolute path, which resolve the repo's packages from their own location.
  return [
    `import { defineConfig } from '${repoRoot}/node_modules/@playwright/test';`,
    `export default defineConfig({ testDir: __dirname, testMatch: '*.inner.ts', retries: 0, workers: 1 ${extra} });`,
    '',
  ].join('\n');
}

const FIXTURES = `'${repoRoot}/src/fixtures/apiFixtures'`;
const TEST_SERVER = `'${repoRoot}/tests/support/testServer'`;

const PROJECTS: Record<string, { config: string; spec: string }> = {
  'project extra HTTP headers': {
    config: configFor(''),
    spec: `
import { test as base, expect } from ${FIXTURES};
import { startTestServer, stopTestServer, type TestServerHandle } from ${TEST_SERVER};
let server: TestServerHandle;
base.beforeAll(async () => { server = await startTestServer(); });
base.afterAll(async () => { await stopTestServer(server); });
base.describe('extraHTTPHeaders', () => {
  base.use({ extraHTTPHeaders: { 'x-from-project': 'yes' } });
  base('the apiClient sends them', async ({ apiClient }) => {
    apiClient.setBaseUrl(server.baseUrl);
    const response = await apiClient.get('/headers-echo');
    expect(response.get('headers.x-from-project')).toBe('yes');
  });
  base('a client made by apiFor sends them too', async ({ apiClient, apiFor }) => {
    apiClient.setBaseUrl(server.baseUrl);
    const other = await apiFor();
    const response = await other.get('/headers-echo');
    expect(response.get('headers.x-from-project')).toBe('yes');
  });
});
`,
  },
  'project ignore HTTP errors': {
    config: configFor(''),
    spec: `
import { test as base, expect } from ${FIXTURES};
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as https from 'node:https';
import * as net from 'node:net';
import * as path from 'node:path';
function selfSigned(dir: string): { key: string; cert: string } | undefined {
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile, '-days', '1', '-subj', '/CN=127.0.0.1'], { encoding: 'utf8' });
  if (made.status !== 0) return undefined;
  return { key: fs.readFileSync(keyFile, 'utf8'), cert: fs.readFileSync(certFile, 'utf8') };
}
base.describe('ignoreHTTPSErrors', () => {
  base.use({ ignoreHTTPSErrors: true });
  base('apiFor keeps the project setting (it passed undefined and dropped it)', async ({ apiFor }, testInfo) => {
    fs.mkdirSync(testInfo.outputDir, { recursive: true });
    const pems = selfSigned(testInfo.outputDir);
    base.skip(pems === undefined, 'openssl is not available to make a test certificate');
    const secure = https.createServer(pems as { key: string; cert: string }, (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end('{"secure":true}');
    });
    await new Promise<void>((resolve) => secure.listen(0, '127.0.0.1', resolve));
    const url = 'https://127.0.0.1:' + (secure.address() as net.AddressInfo).port;
    try {
      const other = await apiFor({ baseUrl: url });
      expect((await other.get('/')).get('secure')).toBe(true);
    } finally {
      secure.closeAllConnections();
      await new Promise((resolve) => secure.close(resolve));
    }
  });
});
`,
  },
  'project proxy': {
    config: configFor(''),
    spec: `
import { test as base, expect } from ${FIXTURES};
import * as http from 'node:http';
import * as net from 'node:net';
import { startTestServer, stopTestServer } from ${TEST_SERVER};
const proxied = base.extend<object, { tunnelProxy: { url: string; tunnels: string[] } }>({
  tunnelProxy: [
    async ({}, use) => {
      const target = await startTestServer();
      const tunnels: string[] = [];
      const sockets = new Set<net.Socket>();
      const track = (socket: net.Socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); };
      const proxy = http.createServer();
      proxy.on('connection', track);
      proxy.on('connect', (req, clientSocket: net.Socket) => {
        tunnels.push(req.url ?? '');
        const upstream = net.connect(Number(new URL(target.origin).port), '127.0.0.1', () => {
          clientSocket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        });
        track(upstream);
        upstream.on('error', () => clientSocket.destroy());
        clientSocket.on('error', () => upstream.destroy());
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      await use({ url: 'http://127.0.0.1:' + (proxy.address() as net.AddressInfo).port, tunnels });
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
      await stopTestServer(target);
    },
    { scope: 'worker' },
  ],
  proxy: async ({ tunnelProxy }, use) => { await use({ server: tunnelProxy.url }); },
});
proxied.describe('the project proxy', () => {
  proxied('the apiClient and apiFor clients go through it', async ({ apiClient, apiFor, tunnelProxy }) => {
    apiClient.setBaseUrl('http://api.proxied.invalid');
    expect((await apiClient.get('/users/1')).status()).toBe(200);
    const other = await apiFor({ baseUrl: 'http://other.proxied.invalid' });
    expect((await other.get('/users/2')).status()).toBe(200);
    expect(tunnelProxy.tunnels).toEqual(expect.arrayContaining(['api.proxied.invalid:80', 'other.proxied.invalid:80']));
  });
});
`,
  },
  'apiFor credential headers': {
    config: configFor(''),
    spec: `
import { test as base, expect } from ${FIXTURES};
import { startTestServer, stopTestServer, type TestServerHandle } from ${TEST_SERVER};
let server: TestServerHandle;
base.beforeAll(async () => { server = await startTestServer(); });
base.afterAll(async () => { await stopTestServer(server); });
base('it does not inherit the Authorization header of the main client, only neutral headers', async ({ apiClient, apiFor }) => {
  apiClient.setBaseUrl(server.baseUrl).setHeader('Authorization', 'Bearer admin-token').setHeader('Cookie', 'sid=admin-session').setHeader('X-Api-Key', 'admin-key').setHeader('X-Tenant', 'acme');
  const guest = await apiFor();
  const echoed = await guest.get('/headers-echo');
  expect(echoed.get('headers.authorization')).toBeUndefined();
  expect(echoed.get('headers.cookie')).toBeUndefined();
  expect(echoed.get('headers.x-api-key')).toBeUndefined();
  expect(echoed.get('headers.x-tenant')).toBe('acme');
  expect((await apiClient.get('/headers-echo')).get('headers.authorization')).toBe('Bearer admin-token');
});
`,
  },
};

When('I run the nested fixture project {string}', ({}, name: string) => {
  const project = PROJECTS[name];
  if (!project) throw new Error(`No nested fixture project named "${name}"`);
  const dir = writeProject({ 'playwright.config.ts': project.config, 'case.inner.ts': project.spec });
  store(runPlaywright(path.join(dir, 'playwright.config.ts'), { cwd: os.tmpdir(), env: {} }));
  fs.rmSync(dir, { recursive: true, force: true });
});
