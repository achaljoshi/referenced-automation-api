import * as assert from 'node:assert';
import { createBdd } from 'playwright-bdd';
import { test } from './fixtures';
import { mockApiRoute } from '../../src/mock/routeMock';

const { Given, When, Then, Before, After } = createBdd(test);

// Steps for mockApiRoute (page.route based mocking). The page's last navigation / fetch
// outcome is kept in this module's state, reset before each scenario.

interface RouteMockState {
  status?: number;
  text?: string;
  fetched?: unknown;
  postRejected?: boolean;
}

let state: RouteMockState = {};

Before(async () => {
  state = {};
});

After(async () => {
  state = {};
});

function pageText(): string {
  if (state.text === undefined) throw new Error('The page has not loaded anything yet');
  return state.text;
}

When(
  'I mock the API route {string} for GET requests with the JSON body:',
  async ({ page }, url: string, docString: string) => {
    await mockApiRoute(page, { url, method: 'GET', body: JSON.parse(docString) });
  },
);

When(
  'I mock the API route {string} with status {int} and a body computed from the request path id and the name {string}',
  async ({ page }, url: string, status: number, name: string) => {
    await mockApiRoute(page, {
      url,
      body: (request) => ({
        id: Number(new URL(request.url()).pathname.split('/').pop()),
        name,
      }),
      status,
    });
  },
);

When(
  'I mock the API route {string} for GET requests with the header {string} as {string} and the JSON body:',
  async ({ page }, url: string, header: string, value: string, docString: string) => {
    await mockApiRoute(page, {
      url,
      method: 'GET',
      headers: { [header]: value },
      body: JSON.parse(docString),
    });
  },
);

Given('the page is blank', async ({ page }) => {
  await page.goto('about:blank');
});

When('I open {string} in the page', async ({ page }, url: string) => {
  const response = await page.goto(url);
  state.status = response?.status();
  state.text = await page.locator('body').innerText();
});

Then('the page response status was {int}', ({}, status: number) => {
  assert.strictEqual(state.status, status);
});

Then('the page body is exactly JSON:', ({}, docString: string) => {
  assert.deepStrictEqual(JSON.parse(pageText()), JSON.parse(docString));
});

When('I fetch {string} in the page', async ({ page }, url: string) => {
  state.fetched = await page.evaluate(async (target) => {
    const res = await fetch(target);
    return res.json();
  }, url);
});

Then('the fetched body is exactly JSON:', ({}, docString: string) => {
  assert.deepStrictEqual(state.fetched, JSON.parse(docString));
});

When('I try to fetch {string} in the page with the method POST', async ({ page }, url: string) => {
  state.postRejected = await page.evaluate(async (target) => {
    try {
      await fetch(target, { method: 'POST' });
      return false;
    } catch {
      return true;
    }
  }, url);
});

Then('the POST fetch in the page is rejected', () => {
  assert.strictEqual(state.postRejected, true);
});
