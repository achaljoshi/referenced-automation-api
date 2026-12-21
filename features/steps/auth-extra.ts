import * as assert from 'node:assert';
import * as http from 'node:http';
import * as net from 'node:net';
import type { Socket } from 'node:net';
import { request as playwrightRequest } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { ApiClient } from '../../src/client/apiClient';
import {
  OAuth2ClientCredentials,
  OAuth2PasswordAuth,
  type AuthTarget,
} from '../../src/auth/authProvider';
import { test } from './fixtures';
import { sendRequest } from './helpers';

const { Given, When, Then } = createBdd(test);

// Steps converted from tests/auth.spec.ts: the identity-provider call as the client sees it (exchange log,
// the context's proxy, its timeout), providers used on their own (fetch fallback), and IdP failure messages
// that must not echo what the provider was sent. The schemes themselves are in features/steps/auth.ts.

// ---- the token call is in the client's exchange log, masked ----

Then('the exchange log starts with the masked token call followed by the API call', ({ apiClient }) => {
  const [tokenCall, apiCall] = apiClient.exchanges();
  assert.strictEqual(tokenCall?.method, 'POST');
  assert.ok(tokenCall?.url.includes('/oauth/token-counted'), tokenCall?.url);
  assert.strictEqual(tokenCall?.status, 200);
  assert.ok(tokenCall?.requestBody?.includes('client_secret=%5BREDACTED%5D'), tokenCall?.requestBody);
  assert.ok(!tokenCall?.requestBody?.includes('=secret'));
  assert.ok(!tokenCall?.responseBody?.includes('issued-token'));
  assert.ok(apiCall?.url.includes('/protected/oauth'), apiCall?.url);
});

// ---- the token call uses the client's connection (its proxy) ----
// Playwright tunnels through a proxy with CONNECT. This proxy records where each tunnel was asked to go,
// then connects every one to the in-process server - so the hosts in the feature never need to exist.

When(
  'I send a GET request to {string} through a recording proxy with OAuth2 credentials from a proxied identity provider',
  async ({ apiClient, vars, apiScenario, cleanup }, target: string) => {
    const testServerOrigin = new URL(apiClient.getBaseUrl()).origin;
    const tunnels: string[] = [];
    const sockets = new Set<Socket>();
    const track = (socket: Socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    };
    const proxy = http.createServer();
    proxy.on('connection', track);
    proxy.on('connect', (req, clientSocket: Socket) => {
      tunnels.push(req.url ?? '');
      const upstream = net.connect(Number(new URL(testServerOrigin).port), '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      track(upstream);
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const port = (proxy.address() as { port: number }).port;
    const proxied = await playwrightRequest.newContext({
      proxy: { server: `http://127.0.0.1:${port}` },
    });
    cleanup.add('close the recording proxy', async () => {
      await proxied.dispose();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
    });
    const tenant = `t${Date.now()}`;
    const client = new ApiClient(proxied, 'http://api.proxied.invalid').setAuth(
      new OAuth2ClientCredentials({
        tokenUrl: `http://idp.proxied.invalid/oauth/token-counted?tenant=${tenant}`,
        clientId: 'client',
        clientSecret: 'secret',
      }),
    );
    apiScenario.lastResponse = await client.get(vars.interpolate(target));
    vars.set('proxyTunnels', tunnels.join(','));
  },
);

Then('the proxy saw tunnels to {string} and {string}', ({ vars }, first: string, second: string) => {
  assert.strictEqual(vars.get('proxyTunnels'), `${first},${second}`);
});

// ---- a token request has a timeout ----

Given(
  'I am authenticated with OAuth2 client credentials {string} and {string} at the token path {string} with a {int} ms timeout',
  ({ apiClient, vars }, clientId: string, clientSecret: string, tokenPath: string, timeoutMs: number) => {
    apiClient.setAuth(
      new OAuth2ClientCredentials({
        tokenUrl: `${apiClient.getBaseUrl()}${vars.interpolate(tokenPath)}`,
        clientId: vars.interpolate(clientId),
        clientSecret: vars.interpolate(clientSecret),
        timeoutMs,
      }),
    );
  },
);

When(
  'I try to send a {word} request to {string} and time it',
  async ({ apiClient, vars, apiScenario, attempt }, verb: string, target: string) => {
    attempt.ran = true;
    attempt.error = undefined;
    const startedAt = Date.now();
    await sendRequest({ apiClient, vars, apiScenario }, verb, target).catch((error: unknown) => {
      attempt.error = error instanceof Error ? error : new Error(String(error));
    });
    vars.set('timedRequestMs', Date.now() - startedAt);
  },
);

Then('the timed request took less than {int} ms', ({ vars }, limit: number) => {
  const took = Number(vars.get('timedRequestMs'));
  assert.ok(took < limit, `expected the request to fail in under ${limit} ms but it took ${took} ms`);
});

Then('the last exchange carries an error', ({ apiClient }) => {
  assert.ok(apiClient.exchanges().at(-1)?.error !== undefined);
});

// ---- providers used on their own (no ApiClient: the fetch fallback) ----

let appliedTarget: AuthTarget | undefined;

When(
  'I try to apply an OAuth2 client credentials provider for the token path {string} with a {int} ms timeout on its own',
  async ({ apiClient, vars, attempt }, tokenPath: string, timeoutMs: number) => {
    attempt.ran = true;
    attempt.error = undefined;
    const provider = new OAuth2ClientCredentials({
      tokenUrl: `${apiClient.getBaseUrl()}${vars.interpolate(tokenPath)}`,
      clientId: 'client',
      clientSecret: 'secret',
      timeoutMs,
    });
    await provider.apply({ headers: {}, queryParams: {} }).catch((error: unknown) => {
      attempt.error = error instanceof Error ? error : new Error(String(error));
    });
  },
);

When(
  'I apply an OAuth2 client credentials provider for the token path {string} on its own',
  async ({ apiClient, vars }, tokenPath: string) => {
    appliedTarget = { headers: {}, queryParams: {} };
    await new OAuth2ClientCredentials({
      tokenUrl: `${apiClient.getBaseUrl()}${vars.interpolate(tokenPath)}`,
      clientId: 'client',
      clientSecret: 'secret',
    }).apply(appliedTarget);
  },
);

When(
  'I try to apply an OAuth2 client credentials provider for the token path {string} on its own',
  async ({ apiClient, vars, attempt }, tokenPath: string) => {
    attempt.ran = true;
    attempt.error = undefined;
    const provider = new OAuth2ClientCredentials({
      tokenUrl: `${apiClient.getBaseUrl()}${vars.interpolate(tokenPath)}`,
      clientId: 'client',
      clientSecret: 'secret',
    });
    await provider.apply({ headers: {}, queryParams: {} }).catch((error: unknown) => {
      attempt.error = error instanceof Error ? error : new Error(String(error));
    });
  },
);

When(
  'I try to apply an OAuth2 password provider for the token path {string} as {string} with the password {string} on its own',
  async ({ apiClient, vars, attempt }, tokenPath: string, username: string, password: string) => {
    attempt.ran = true;
    attempt.error = undefined;
    const provider = new OAuth2PasswordAuth({
      tokenUrl: `${apiClient.getBaseUrl()}${vars.interpolate(tokenPath)}`,
      username: vars.interpolate(username),
      password: vars.interpolate(password),
    });
    await provider.apply({ headers: {}, queryParams: {} }).catch((error: unknown) => {
      attempt.error = error instanceof Error ? error : new Error(String(error));
    });
  },
);

Then('the provider set the Authorization header to {string}', ({ vars }, expected: string) => {
  assert.ok(appliedTarget, 'no provider was applied yet');
  assert.strictEqual(appliedTarget.headers.Authorization, vars.interpolate(expected));
});
