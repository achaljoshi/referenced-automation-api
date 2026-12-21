import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createBdd } from 'playwright-bdd';
import { convertCurl, parseCurl, parseCurlFile, splitCommands, tokenize } from '../../src/curl';
import type { ConvertResult } from '../../src/curl';
import type { CurlEntry, ParsedCurl } from '../../src/curl';
import { toCurl } from '../../src/curl/toCurl';
import { runPlaywright, type InnerRun } from '../../tests/support/runPlaywright';
import { test } from './fixtures';

// The made-up credentials the in-process test server accepts, set the way tests/support/generatedTest.ts set them
// for the old generated spec: the generated examples feature reads them through {{env:...}} placeholders, and a
// real project's .env.<ENV>.local (or CI) values win because these are only defaults.
process.env.API_TOKEN ??= 'expected-token';
process.env.API_KEY ??= 'expected-key';
process.env.API_USER ??= 'user';
process.env.API_PASSWORD ??= 'pass';

const { Given, When, Then } = createBdd(test);

const root = path.join(__dirname, '..', '..');
const cli = path.join(root, 'dist', 'cli', 'curlToTests.js');

interface State {
  input: string;
  options: Record<string, unknown>;
  result?: ConvertResult;
  error?: string;
  parsed?: ParsedCurl;
  parseErrors: string[];
  tokens: string[];
  commands: string[];
  entries: CurlEntry[];
  problems: string[];
  cliDir?: string;
  cliInput?: string;
  cliRun?: { status: number | null; stdout: string; stderr: string };
  innerRun?: InnerRun;
  generatedSent?: string;
}

const state: State = { input: '', options: {}, parseErrors: [], tokens: [], commands: [], entries: [], problems: [] };

function reset(input: string): void {
  state.input = input;
  state.options = {};
  state.result = undefined;
  state.error = undefined;
  state.parsed = undefined;
  state.parseErrors = [];
  state.tokens = [];
  state.commands = [];
  state.entries = [];
  state.problems = [];
  state.innerRun = undefined;
  state.generatedSent = undefined;
}

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function decodeEscapes(text: string): string {
  return text.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r');
}

/** Deep subset match, the way the old spec's toMatchObject compared parsed results. */
function matchesSubset(actual: unknown, expected: unknown): boolean {
  if (expected !== null && typeof expected === 'object') {
    if (Array.isArray(expected)) {
      return (
        Array.isArray(actual) &&
        actual.length === expected.length &&
        expected.every((item, i) => matchesSubset((actual as unknown[])[i], item))
      );
    }
    if (actual === null || typeof actual !== 'object') return false;
    return Object.entries(expected as Record<string, unknown>).every(([key, value]) =>
      matchesSubset((actual as Record<string, unknown>)[key], value),
    );
  }
  return actual === expected;
}

function result(): ConvertResult {
  if (!state.result) throw new Error('No conversion has run yet (or it failed)');
  return state.result;
}

// ---- inputs and conversion --------------------------------------------------------------------------------------------

Given('the curl input:', ({}: object, docString: string) => reset(docString));
Given('the curl command:', ({}: object, docString: string) => reset(docString));
Given('the curl file:', ({}: object, docString: string) => reset(docString));

Given('the converter options:', ({}: object, data: { rowsHash(): Record<string, string> }) => {
  for (const [key, value] of Object.entries(data.rowsHash())) {
    if (key === 'params')
      state.options.params = (
        JSON.parse(value) as Array<{ pattern: string; envVar: string }>
      ).map((rule) => ({ pattern: new RegExp(rule.pattern, 'i'), envVar: rule.envVar }));
    else if (value === 'true') state.options[key] = true;
    else if (value === 'false') state.options[key] = false;
    else state.options[key] = value;
  }
});

When('I parse the curl command', () => {
  state.parsed = parseCurl(state.input.trim());
});

When('I try to parse each line of the input as a curl command', () => {
  state.parseErrors = state.input
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        parseCurl(line);
        return '';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
});

When('I tokenize the curl input', () => {
  state.tokens = tokenize(state.input.trim()).tokens;
});

When('I split the curl input into commands', () => {
  state.commands = splitCommands(state.input);
});

When('I parse the curl file', () => {
  const parsed = parseCurlFile(state.input);
  state.entries = parsed.entries;
  state.problems = parsed.problems;
});

When('I convert the curl input', () => {
  state.result = convertCurl(state.input, { source: 'x.curl', ...state.options } as never);
});

When('I try to convert the curl input', () => {
  try {
    state.result = convertCurl(state.input, { source: 'x.curl', ...state.options } as never);
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error);
  }
});

When('I convert the committed examples file', () => {
  state.result = convertCurl(fs.readFileSync(path.join(root, 'curl', 'examples.curl'), 'utf8'), {
    source: 'curl/examples.curl',
  });
});

Then('parsing the command {string} matches:', ({}: object, command: string, docString: string) => {
  state.parsed = parseCurl(decodeEscapes(command));
  check(
    matchesSubset(state.parsed, JSON.parse(docString)),
    `parsing ${command} does not match ${docString}: ${JSON.stringify(state.parsed)}`,
  );
});

Then('parsing the command {string} gives the method {string}', ({}: object, command: string, expected: string) => {
  const parsed = parseCurl(decodeEscapes(command));
  check(parsed.method === expected, `parsing ${command}: expected method ${expected}, got ${parsed.method}`);
});

When('I parse command {int} of the split input', ({}: object, index: number) => {
  state.parsed = parseCurl(state.commands[index - 1] as string);
});

Given(
  'an output path inside this repo',
  ({ $testInfo }: { $testInfo: { outputPath(...parts: string[]): string } }) => {
    state.cliDir = state.cliDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'curl-cli-'));
    (state as { repoOut?: string }).repoOut = $testInfo.outputPath('generated');
  },
);

Then('the repo output file {string} contains {string}', ({}: object, name: string, text: string) => {
  const dir = (state as { repoOut?: string }).repoOut as string;
  const content = fs.readFileSync(path.join(dir, name), 'utf8');
  check(content.includes(decodeEscapes(text)), `${name} in repo output does not contain ${JSON.stringify(text)}:\n${content}`);
});

Then('the repo output file {string} does not contain {string}', ({}: object, name: string, text: string) => {
  const dir = (state as { repoOut?: string }).repoOut as string;
  const content = fs.readFileSync(path.join(dir, name), 'utf8');
  check(!content.includes(decodeEscapes(text)), `${name} in repo output should not contain ${JSON.stringify(text)}`);
});

When('I round-trip the request through toCurl and parseCurl:', ({}: object, docString: string) => {
  const original = JSON.parse(docString) as never;
  state.parsed = parseCurl(toCurl(original, { redact: false }));
});

// ---- parse assertions -------------------------------------------------------------------------------------------------

Then('the parsed method is {string}', ({}: object, expected: string) => {
  check(state.parsed?.method === expected, `method: expected ${expected}, got ${state.parsed?.method}`);
});

Then('the parsed URL is {string}', ({}: object, expected: string) => {
  check(state.parsed?.url === expected, `url: expected ${expected}, got ${state.parsed?.url}`);
});

Then('the parsed body is {string}', ({}: object, expected: string) => {
  const wanted = decodeEscapes(expected);
  check(state.parsed?.body === wanted, `body: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(state.parsed?.body)}`);
});

Then('the parsed body file is {string}', ({}: object, expected: string) => {
  check(state.parsed?.bodyFile === expected, `bodyFile: expected ${expected}, got ${state.parsed?.bodyFile}`);
});

Then('the parsed cookie is {string}', ({}: object, expected: string) => {
  check(state.parsed?.cookie === expected, `cookie: expected ${expected}, got ${state.parsed?.cookie}`);
});

Then('the parsed timeout is {float} seconds', ({}: object, expected: number) => {
  check(state.parsed?.timeoutSeconds === expected, `timeout: expected ${expected}, got ${state.parsed?.timeoutSeconds}`);
});

Then('the parsed variables are {string}', ({}: object, expected: string) => {
  const wanted = expected === 'none' ? [] : expected.split(', ');
  check(
    JSON.stringify(state.parsed?.variables) === JSON.stringify(wanted),
    `variables: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(state.parsed?.variables)}`,
  );
});

Then('the parsed warnings are empty', () => {
  check((state.parsed?.warnings.length ?? -1) === 0, `warnings: ${JSON.stringify(state.parsed?.warnings)}`);
});

Then('the parsed warnings are {string}', ({}: object, expected: string) => {
  check(
    JSON.stringify(state.parsed?.warnings) === JSON.stringify([expected]),
    `warnings: expected [${expected}], got ${JSON.stringify(state.parsed?.warnings)}`,
  );
});

Then('the parsed result matches:', ({}: object, docString: string) => {
  check(
    matchesSubset(state.parsed, JSON.parse(docString)),
    `parsed result does not match ${docString}: ${JSON.stringify(state.parsed)}`,
  );
});

Then('the parsed headers are:', ({}: object, docString: string) => {
  check(
    JSON.stringify(state.parsed?.headers) === JSON.stringify(JSON.parse(docString)),
    `headers: expected ${docString}, got ${JSON.stringify(state.parsed?.headers)}`,
  );
});

Then('the parsed form is:', ({}: object, docString: string) => {
  check(
    JSON.stringify(state.parsed?.form) === JSON.stringify(JSON.parse(docString)),
    `form: expected ${docString}, got ${JSON.stringify(state.parsed?.form)}`,
  );
});

Then('the parse error {int} matches {string}', ({}: object, index: number, pattern: string) => {
  const message = state.parseErrors[index - 1] ?? '';
  check(new RegExp(pattern).test(message), `parse error ${index}: "${message}" does not match /${pattern}/`);
});

Then('the tokens are:', ({}: object, docString: string) => {
  const wanted = (JSON.parse(docString) as string[]).map(decodeEscapes);
  check(
    JSON.stringify(state.tokens) === JSON.stringify(wanted),
    `tokens: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(state.tokens)}`,
  );
});

Then('the command count is {int}', ({}: object, expected: number) => {
  check(state.commands.length === expected, `commands: expected ${expected}, got ${state.commands.length}`);
});

Then('the parsed body of command {int} is {string}', ({}: object, index: number, expected: string) => {
  const parsed = parseCurl(state.commands[index - 1] as string);
  const wanted = decodeEscapes(expected);
  check(parsed.body === wanted, `command ${index} body: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(parsed.body)}`);
});

// ---- parseCurlFile assertions ------------------------------------------------------------------------------------------

Then('the file entry count is {int}', ({}: object, expected: number) => {
  check(state.entries.length === expected, `entries: expected ${expected}, got ${state.entries.length}`);
});

Then('the file problems are empty', () => {
  check(state.problems.length === 0, `problems: ${JSON.stringify(state.problems)}`);
});

Then('the file problems match {string}', ({}: object, pattern: string) => {
  check(new RegExp(pattern).test(state.problems.join('\n')), `problems do not match /${pattern}/:\n${state.problems.join('\n')}`);
});

Then('the entry URLs are {string}', ({}: object, expected: string) => {
  const urls = state.entries.map((e) => e.parsed.url).join(', ');
  check(urls === expected, `entry URLs: expected ${expected}, got ${urls}`);
});

Then('the entry flows are {string}', ({}: object, expected: string) => {
  const flows = state.entries.map((e) => e.flow ?? 'none').join(', ');
  check(flows === expected, `flows: expected ${expected}, got ${flows}`);
});

Then('the entry lines are {string}', ({}: object, expected: string) => {
  const lines = state.entries.map((e) => e.line).join(', ');
  check(lines === expected, `lines: expected ${expected}, got ${lines}`);
});

Then('entry {int} directives match:', ({}: object, index: number, docString: string) => {
  const directives = state.entries[index - 1]?.directives;
  check(
    matchesSubset(directives, JSON.parse(docString)),
    `entry ${index} directives do not match ${docString}: ${JSON.stringify(directives)}`,
  );
});

Then('entry {int} expect-json is:', ({}: object, index: number, docString: string) => {
  const actual = state.entries[index - 1]?.directives.expectJson;
  check(JSON.stringify(actual) === JSON.stringify(JSON.parse(docString)), `expect-json: ${JSON.stringify(actual)}`);
});

Then('entry {int} expect-header is:', ({}: object, index: number, docString: string) => {
  const actual = state.entries[index - 1]?.directives.expectHeader;
  check(JSON.stringify(actual) === JSON.stringify(JSON.parse(docString)), `expect-header: ${JSON.stringify(actual)}`);
});

Then('the conversion error matches {string}', ({}: object, pattern: string) => {
  check(
    state.error !== undefined && new RegExp(pattern).test(state.error),
    `conversion error: "${state.error}" does not match /${pattern}/`,
  );
});

// ---- generated feature assertions --------------------------------------------------------------------------------------

Then('the generated scenario count is {int}', ({}: object, expected: number) => {
  check(result().tests === expected, `scenarios: expected ${expected}, got ${result().tests}`);
});

Then('the generated feature contains {string}', ({}: object, text: string) => {
  check(result().code.includes(decodeEscapes(text)), `generated feature does not contain ${JSON.stringify(text)}:\n${result().code}`);
});

Then('the generated feature does not contain {string}', ({}: object, text: string) => {
  check(!result().code.includes(decodeEscapes(text)), `generated feature should not contain ${JSON.stringify(text)}:\n${result().code}`);
});

Then('the generated feature contains:', ({}: object, docString: string) => {
  check(result().code.includes(docString), `generated feature does not contain:\n${docString}\n---\n${result().code}`);
});

Then('the generated feature matches {string}', ({}: object, pattern: string) => {
  check(new RegExp(pattern).test(result().code), `generated feature does not match /${pattern}/:\n${result().code}`);
});

Then('the generated origins are {string}', ({}: object, expected: string) => {
  const wanted = expected === 'none' ? [] : expected.split(', ');
  check(JSON.stringify(result().origins) === JSON.stringify(wanted), `origins: ${JSON.stringify(result().origins)}`);
});

Then('the conversion warnings are empty', () => {
  check(result().warnings.length === 0, `warnings: ${JSON.stringify(result().warnings)}`);
});

Then('the conversion warnings match {string}', ({}: object, pattern: string) => {
  check(
    new RegExp(pattern).test(result().warnings.join('\n')),
    `warnings do not match /${pattern}/:\n${result().warnings.join('\n')}`,
  );
});

Then('the conversion env vars include {string}', ({}: object, list: string) => {
  for (const name of list.split(', '))
    check(result().envVars.includes(name), `env vars ${JSON.stringify(result().envVars)} missing ${name}`);
});

Then('the conversion env vars are {string}', ({}: object, expected: string) => {
  const wanted = expected === 'none' ? [] : expected.split(', ');
  check(JSON.stringify(result().envVars) === JSON.stringify(wanted), `env vars: ${JSON.stringify(result().envVars)}`);
});

Then('the generated feature starts with the header, then the Feature line', () => {
  const code = result().code;
  check(code.startsWith('# Generated by api-curl-to-playwright from x.curl.'), 'header comment first');
  check(code.includes('\nFeature: x\n'), `Feature line missing:\n${code}`);
});

Then('the committed generated feature matches what the converter produces for the examples file', () => {
  const committed = fs.readFileSync(path.join(root, 'features', 'generated-examples.feature'), 'utf8');
  const squash = (code: string) => code.replace(/[\s,]+/g, '');
  check(
    squash(committed) === squash(result().code),
    'features/generated-examples.feature has drifted from curl/examples.curl - regenerate it with the CLI',
  );
});

// ---- CLI ---------------------------------------------------------------------------------------------------------------

Given('a temporary directory', () => {
  state.cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curl-cli-'));
  state.cliInput = undefined;
  state.cliRun = undefined;
});

Given('the temporary file {string} contains:', ({}: object, name: string, docString: string) => {
  const target = path.join(state.cliDir as string, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, docString);
});

Given('the temporary file {string} contains {string}', ({}: object, name: string, text: string) => {
  const target = path.join(state.cliDir as string, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, decodeEscapes(text));
});

Given('the CLI standard input is {string}', ({}: object, text: string) => {
  state.cliInput = decodeEscapes(text);
});

When('I run the CLI with arguments {string}', ({}: object, argsText: string) => {
  const args = argsText
    .replaceAll('{dir}', state.cliDir as string)
    .replaceAll('{repoOut}', (state as { repoOut?: string }).repoOut ?? '')
    .split(' ')
    .filter(Boolean);
  state.cliRun = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    input: state.cliInput,
  });
});

Then('the CLI exit code is {int}', ({}: object, expected: number) => {
  check(state.cliRun?.status === expected, `CLI exit: expected ${expected}, got ${state.cliRun?.status}\nstderr: ${state.cliRun?.stderr}`);
});

Then('the CLI stderr contains {string}', ({}: object, text: string) => {
  check(state.cliRun?.stderr.includes(text) ?? false, `CLI stderr does not contain ${JSON.stringify(text)}:\n${state.cliRun?.stderr}`);
});

Then('the CLI stdout contains {string}', ({}: object, text: string) => {
  check(state.cliRun?.stdout.includes(text) ?? false, `CLI stdout does not contain ${JSON.stringify(text)}:\n${state.cliRun?.stdout}`);
});

Then('the written temporary file {string} contains {string}', ({}: object, name: string, text: string) => {
  const content = fs.readFileSync(path.join(state.cliDir as string, name), 'utf8');
  check(content.includes(decodeEscapes(text)), `${name} does not contain ${JSON.stringify(text)}:\n${content}`);
});

Then('the written temporary file {string} does not contain {string}', ({}: object, name: string, text: string) => {
  const content = fs.readFileSync(path.join(state.cliDir as string, name), 'utf8');
  check(!content.includes(decodeEscapes(text)), `${name} should not contain ${JSON.stringify(text)}`);
});

Then('the temporary folder {string} contains exactly {string}', ({}: object, name: string, list: string) => {
  const files = fs.readdirSync(path.join(state.cliDir as string, name)).sort();
  const wanted = list === 'none' ? [] : list.split(', ');
  check(JSON.stringify(files) === JSON.stringify(wanted), `folder ${name}: ${JSON.stringify(files)}`);
});

// ---- executing the generated feature -----------------------------------------------------------------------------------

When(
  'I execute the generated feature against the test server with environment:',
  async ({ $testInfo }: { $testInfo: { outputPath(...parts: string[]): string } }, data: { rowsHash(): Record<string, string> }) => {
    const dir = $testInfo.outputPath('generated-feature');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'gen.feature'), result().code);
    // what the file SENDS is everything except the expectations the curl file's own "# expect-" lines wrote:
    // a generated scenario's Then steps repeat those expected values as literals, by design.
    state.generatedSent = result().code;
    const config = [
      `const nodePath = require('node:path');`,
      `const { defineBddConfig } = require('playwright-bdd');`,
      `const { createPlaywrightConfig } = require('@automation/referenced-automation-utils');`,
      `const repo = ${JSON.stringify(root)};`,
      `const testDir = defineBddConfig({`,
      `  features: nodePath.join(__dirname, 'gen.feature'),`,
      `  steps: [nodePath.join(repo, 'features/steps/fixtures.ts'), nodePath.join(repo, 'features/steps/steps.ts'), nodePath.join(repo, 'features/steps/protocols.ts')],`,
      `  outputDir: nodePath.join(__dirname, '.features-gen'),`,
      `});`,
      `module.exports = createPlaywrightConfig({ dir: repo, name: 'generated-examples', baseUrlKey: 'API_BASE_URL', extraProjects: [{ name: 'bdd', testDir }] });`,
      ``,
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'playwright.config.js'), config);
    const env: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(data.rowsHash()))
      env[key] = value === '<unset>' ? undefined : value;
    // the inner run is a fresh BDD project: generate its tests first, the way `npm test` runs bddgen before Playwright
    const genEnv: Record<string, string | undefined> = { ...process.env };
    for (const key of Object.keys(genEnv))
      if (/^(PW_|PLAYWRIGHT_|TEST_WORKER_INDEX|TEST_PARALLEL_INDEX)/.test(key)) delete genEnv[key];
    const gen = spawnSync(
      process.execPath,
      [path.join(root, 'node_modules', 'playwright-bdd', 'dist', 'cli', 'index.js'), '-c', path.join(dir, 'playwright.config.js'), 'test'],
      { encoding: 'utf8', cwd: dir, timeout: 120_000, env: genEnv as NodeJS.ProcessEnv },
    );
    if (gen.status !== 0)
      throw new Error(`bddgen for the generated feature failed: ${gen.stdout}\n${gen.stderr}`);
    state.innerRun = runPlaywright(path.join(dir, 'playwright.config.js'), { cwd: dir, env });
  },
);

Then('the generated run passes {int} scenarios and fails {int}', ({}: object, passed: number, failed: number) => {
  const run = state.innerRun;
  check(
    run?.passed === passed && run?.failed === failed,
    `generated run: expected ${passed} passed / ${failed} failed, got ${run?.passed} / ${run?.failed}\n${run?.summary}`,
  );
});

Then('the generated run output contains {string}', ({}: object, text: string) => {
  const run = state.innerRun;
  check(
    (run?.stdout.includes(text) || run?.summary.includes(text)) ?? false,
    `generated run output does not contain ${JSON.stringify(text)}:\n${run?.summary}\n${run?.stdout.slice(0, 1000)}`,
  );
});

Then('the generated feature sends no value {string}', ({}: object, secret: string) => {
  // The send steps are the Given/When lines; Then lines legitimately repeat the curl file's expected values.
  const sent = (state.generatedSent ?? result().code)
    .split('\n')
    .filter((line) => !/^\s*(Then|And the response|And I remember)/.test(line))
    .join('\n');
  check(!sent.includes(secret), `generated feature sends the secret ${JSON.stringify(secret)}`);
});
