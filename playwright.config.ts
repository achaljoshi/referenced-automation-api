import { devices } from '@playwright/test';
import { createPlaywrightConfig } from '@automation/referenced-automation-utils';
import { defineBddConfig } from 'playwright-bdd';

// Defined once in utils so every repo in the family runs Playwright the same
// way - see createPlaywrightConfig's doc comment for every env var it reads.
// This repo is BDD-only (see docs/BDD_CONVERSION.md): every test is a Gherkin
// scenario. `bddgen` turns features/*.feature + features/steps/*.ts into
// runnable tests in .features-gen/ (the npm scripts run it first), and the
// bdd project below is the ONLY project - there is no plain-spec project.
const bddTestDir = defineBddConfig({
  features: 'features/*.feature',
  steps: 'features/steps/*.ts',
  outputDir: '.features-gen',
});

export default createPlaywrightConfig({
  dir: __dirname,
  name: '@automation/referenced-automation-api',
  baseUrlKey: 'API_BASE_URL',
  // Replace the factory's browser projects with the single bdd project: the
  // scenarios drive the API over HTTP and only use a real page for the
  // route-mock / record-replay scenarios, so they run on desktop Chromium.
  overrides: {
    projects: [{ name: 'bdd', testDir: bddTestDir, use: { ...devices['Desktop Chrome'] } }],
  },
});
