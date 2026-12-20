import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createBdd } from 'playwright-bdd';
import * as ts from 'typescript';
import { convertCurl } from '../../src/curl';
import { test } from './fixtures';

// Doc-guard checks (Category C): the helpers and assertions of the old tests/envDocs.spec.ts and
// tests/windowsDocs.spec.ts, moved into steps. Each scenario in features/framework-compliance.feature runs one
// of the old tests' checks; the negative controls run the same helpers on synthetic text, as before.

const { Given, Then } = createBdd(test);

Given('the repository files as committed', () => {});

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}
function checkEqual(actual: unknown, expected: unknown, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
  bin: Record<string, string>;
};

const root = path.join(__dirname, '..', '..');

const NAME = '[A-Z][A-Z0-9_]*';

// ---- reading the sources ---------------------------------------------------------------------------------------------

function read(...parts: string[]): string {
  return fs.readFileSync(path.join(root, ...parts), 'utf8');
}

/** Every file below `dir` (relative to the repo root) that passes `accept`, as repo-relative forward-slash paths. */
function walk(dir: string, accept: (file: string) => boolean): string[] {
  const out: string[] = [];
  const base = path.join(root, dir);
  if (!fs.existsSync(base)) return out;
  const visit = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (accept(full)) out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  visit(base);
  return out.sort();
}

/** TypeScript / JavaScript source without comments (so a variable mentioned in a doc comment is not "read"). */
function stripComments(source: string, javascript = false): string {
  const file = ts.createSourceFile(
    javascript ? 'x.js' : 'x.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    javascript ? ts.ScriptKind.JS : ts.ScriptKind.TS,
  );
  return ts.createPrinter({ removeComments: true }).printFile(file);
}

function add(into: Set<string>, text: string, pattern: RegExp, group: number): void {
  for (const match of text.matchAll(pattern)) into.add(match[group] as string);
}

const ENV_ACCESSOR = new RegExp(
  String.raw`\benv\s*\.\s*(?:get|getOptional|getInt|getBoolean|getList|has)\s*\(\s*(['"` + '`' + String.raw`])(${NAME})\1`,
  'g',
);
const PROCESS_ENV_DOT = new RegExp(String.raw`\bprocess\.env\.(${NAME})\b`, 'g');
const PROCESS_ENV_INDEX = new RegExp(String.raw`\bprocess\.env\[\s*(['"` + '`' + String.raw`])(${NAME})\1\s*\]`, 'g');
/** The curl converter's fixed names: `fromValueOrEnv(<value>, 'API_TOKEN')` and `ctx.env('API_PASSWORD')`. */
const CONVERTER_FIXED_VALUE = new RegExp(String.raw`\bfromValueOrEnv\s*\([^'"` + '`' + String.raw`]*?,\s*['"](${NAME})['"]\s*\)`, 'g');
const CONVERTER_FIXED_ENV = new RegExp(String.raw`\bctx\s*\.\s*env\s*\(\s*['"](${NAME})['"]\s*\)`, 'g');
/** `createPlaywrightConfig({ baseUrlKey: 'API_BASE_URL' })` - the key the shared config reads for this repo. */
const BASE_URL_KEY = new RegExp(String.raw`\bbaseUrlKey\s*:\s*['"](${NAME})['"]`, 'g');

/** Variables read by TypeScript / JavaScript code: env.get*('X'), process.env.X, process.env['X'], the converter's fixed names, baseUrlKey. */
function readsFromCode(source: string, javascript = false): Set<string> {
  const code = stripComments(source, javascript);
  const found = new Set<string>();
  add(found, code, ENV_ACCESSOR, 2);
  add(found, code, PROCESS_ENV_DOT, 1);
  add(found, code, PROCESS_ENV_INDEX, 2);
  add(found, code, CONVERTER_FIXED_VALUE, 1);
  add(found, code, CONVERTER_FIXED_ENV, 1);
  add(found, code, BASE_URL_KEY, 1);
  return found;
}

/** Gherkin: `{{env:NAME}}` placeholders and the step `I read the environment variable "NAME" into ...`. */
function readsFromFeature(text: string): Set<string> {
  const found = new Set<string>();
  add(found, text, new RegExp(String.raw`\{\{\s*env:\s*(${NAME})`, 'g'), 1);
  add(found, text, new RegExp(String.raw`environment variable\s+"(${NAME})"`, 'g'), 1);
  return found;
}

/**
 * Variables a shell (.sh) or batch (.bat) script or a CI pipeline file READS: `$NAME`, `${NAME...}`, `%NAME%`,
 * `if defined NAME` - minus the names the same file assigns itself (those are its own variables, not configuration).
 */
function readsFromScript(source: string, kind: 'sh' | 'bat' | 'yml', ignore: readonly string[] = []): Set<string> {
  const lines = source.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    if (kind === 'bat') return !/^(rem\b|::)/i.test(trimmed);
    return !trimmed.startsWith('#');
  });
  const text = lines.join('\n');
  const reads = new Set<string>();
  const assigned = new Set<string>();
  if (kind === 'bat') {
    add(reads, text, new RegExp(String.raw`%(${NAME})%`, 'g'), 1);
    add(reads, text, new RegExp(String.raw`\bdefined\s+(${NAME})\b`, 'gi'), 1);
    add(assigned, text, new RegExp(String.raw`\bset\s+(?:/[AP]\s+)?"?(${NAME})=`, 'gi'), 1);
  } else {
    add(reads, text, new RegExp(String.raw`\$\{?(${NAME})\b`, 'g'), 1);
    add(assigned, text, new RegExp(String.raw`^\s*(?:local\s+|export\s+|readonly\s+)?(${NAME})=`, 'gm'), 1);
    add(assigned, text, new RegExp(String.raw`\bfor\s+(${NAME})\s+in\b`, 'g'), 1);
  }
  return new Set([...reads].filter((name) => !assigned.has(name) && !ignore.includes(name)));
}

// ---- parsing .env.example --------------------------------------------------------------------------------------------

interface Entry {
  name: string;
  /** What the variable is for: the comment lines above `Read from:`. */
  purpose: string;
  /** Which of the required metadata lines are missing. */
  missing: string[];
  secret: boolean;
  defaultText: string;
  requiredText: string;
  example: string;
  /** 1-based line of the commented `# NAME=...` line. */
  line: number;
}

const METADATA: Array<[string, RegExp]> = [
  ['Read from:', /^# Read from:\s*\S/m],
  ['Values:', /^# Values:\s*\S/m],
  ['Default:', /^# Default:\s*\S/m],
  ['Required:', /^# Default:.*\|\s*Required:\s*\S/m],
  ['Secret:', /^# Default:.*\|\s*Secret:\s*(?:no|YES)\b/m],
  ['Example:', /^# Example(?: \([^)]*\))?:\s*\S/m],
];

/** One entry per commented variable line (`# NAME=...`), with the comment block directly above it. */
function parseExample(text: string): Entry[] {
  const lines = text.split(/\r?\n/);
  const entries: Entry[] = [];
  lines.forEach((line, index) => {
    const match = new RegExp(`^# (${NAME})=`).exec(line);
    if (!match) return;
    const block: string[] = [];
    for (let j = index - 1; j >= 0 && (lines[j] as string).startsWith('#'); j--) block.unshift(lines[j] as string);
    const joined = block.join('\n');
    const firstMeta = block.findIndex((l) => /^# (Read from|Values|Default|Example)/.test(l));
    const purpose = block
      .slice(0, firstMeta === -1 ? block.length : firstMeta)
      .map((l) => l.replace(/^#\s?/, ''))
      .join(' ')
      .trim();
    const defaults = /^# Default:\s*(.*?)\s*\|\s*Required:\s*(.*?)\s*\|\s*Secret:\s*(.*)$/m.exec(joined);
    const example = /^# Example(?: \([^)]*\))?:\s*(.*)$/m.exec(joined)?.[1] ?? '';
    entries.push({
      name: match[1] as string,
      purpose,
      missing: METADATA.filter(([, pattern]) => !pattern.test(joined)).map(([label]) => label),
      secret: /^YES\b/.test(defaults?.[3] ?? ''),
      defaultText: defaults?.[1] ?? '',
      requiredText: defaults?.[2] ?? '',
      example,
      line: index + 1,
    });
  });
  return entries;
}

// ---- parsing the README table ------------------------------------------------------------------------------------------

interface TableRow {
  name: string;
  cells: string[];
  secret: boolean;
}

/** The rows of every table under the README heading "## Configuration reference" (up to the next `## ` heading). */
function parseConfigTable(readme: string): TableRow[] {
  const start = readme.search(/^## Configuration reference\s*$/m);
  if (start === -1) return [];
  const rest = readme.slice(start + 1);
  const next = rest.search(/^## (?!#)/m);
  const section = next === -1 ? rest : rest.slice(0, next);
  const rows: TableRow[] = [];
  for (const line of section.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = line
      .replace(/^\||\|\s*$/g, '')
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim());
    const name = new RegExp(`^\`(${NAME})\`$`).exec(cells[0] ?? '')?.[1];
    if (name) rows.push({ name, cells, secret: /^YES$/i.test(cells[cells.length - 1] ?? '') });
  }
  return rows;
}

// ---- the comparisons (pure, so the negative controls can feed them synthetic data) ---------------------------------

/** Names read by code that the example file does not document. */
function missingFromExample(reads: Iterable<string>, example: Entry[]): string[] {
  const documented = new Set(example.map((entry) => entry.name));
  return [...new Set(reads)].filter((name) => !documented.has(name)).sort();
}

/** Documented names that nothing reads and that are not in the allowed list (read by shared code or a justified pass-through). */
function documentedButUnread(example: Entry[], readers: Iterable<string>[], passThrough: readonly string[]): string[] {
  const read = new Set(readers.flatMap((set) => [...set]));
  return example
    .map((entry) => entry.name)
    .filter((name) => !read.has(name) && !passThrough.includes(name))
    .sort();
}

/** Differences between the README table and the example file: names on one side only, and Secret columns that disagree. */
function tableDifferences(example: Entry[], table: TableRow[]): string[] {
  const problems: string[] = [];
  const inFile = new Map(example.map((entry) => [entry.name, entry]));
  const inTable = new Map(table.map((row) => [row.name, row]));
  for (const name of inFile.keys()) if (!inTable.has(name)) problems.push(`${name} is in .env.example but not in the README table`);
  for (const name of inTable.keys()) if (!inFile.has(name)) problems.push(`${name} is in the README table but not in .env.example`);
  for (const [name, entry] of inFile) {
    const row = inTable.get(name);
    if (row && row.secret !== entry.secret)
      problems.push(`${name}: the README Secret column says ${row.secret ? 'YES' : 'no'}, .env.example says ${entry.secret ? 'YES' : 'no'}`);
    if (row && row.cells.length !== 5) problems.push(`${name}: the README row has ${row.cells.length} columns, expected 5`);
  }
  return problems;
}

/** Problems with the secrets template: a Secret: YES key without a line, a non-secret key in it, a real-looking value. */
function localExampleProblems(example: Entry[], localText: string): string[] {
  const problems: string[] = [];
  const secrets = example.filter((entry) => entry.secret).map((entry) => entry.name);
  const all = new Set(example.map((entry) => entry.name));
  const present = new Map<string, string>();
  for (const line of localText.split(/\r?\n/)) {
    const match = new RegExp(`^(?:# )?(${NAME})=(.*)$`).exec(line);
    if (match) present.set(match[1] as string, (match[2] as string).trim());
  }
  for (const name of secrets) if (!present.has(name)) problems.push(`${name} is Secret: YES but has no entry in .env.local.example`);
  for (const [name, value] of present) {
    if (all.has(name) && !secrets.includes(name)) problems.push(`${name} is not a secret but is in .env.local.example`);
    if (value !== '' && !/^"<[^"<>]+>"$/.test(value)) problems.push(`${name}: the value ${value} is not a placeholder like "<api-token>"`);
  }
  return problems;
}

// ---- what is read, computed ------------------------------------------------------------------------------------------

/** OS / shell provided names the scripts use; they are not configuration. */
const SCRIPT_BUILTINS = ['TEMP', 'RANDOM', 'ERRORLEVEL', 'PATH', 'HOME'] as const;

/**
 * Variables read only by this repo's own test harness (a nested Playwright project that a spec starts in another
 * process and configures itself). They are plumbing between two files in tests/, not settings a person sets.
 */
const HARNESS_ONLY: Record<string, string> = {
  EXPECT_BASE: 'tests/remoteFixtures.spec.ts hands the expected base URL to its nested project',
  REMOTE_INNER: 'tests/remoteFixtures.spec.ts picks which nested spec runs',
  REMOTE_SHARE_DIR: 'tests/remoteFixtures.spec.ts places the stand-in agent mailbox; the real key is documented in the utils .env.example (see the REMOTE_* note)',
};

/** Documented variables that no scanned source reads literally, each with the reason it is still listed - and how a test proves it. */
const PASS_THROUGH: Record<string, string> = {
  TZ: 'Node itself reads it (real environment only); nothing in this repo or utils does',
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: 'set by scripts/create-package for its own npm commands and read by Playwright\'s installer',
  API_COOKIE: 'a DERIVED converter name (Cookie -> API_COOKIE): proven by the derived-name test below, not by a literal in src',
};

/** curl commands whose generated test must read the derived variable (the converter's naming rule, checked for real). */
const DERIVED_BY_CONVERTER: Record<string, string> = {
  API_COOKIE: `curl https://api.test/a -H 'Cookie: sid=1'`,
};

function groupReads(): Record<string, Set<string>> {
  const groups: Record<string, Set<string>> = {
    src: new Set(),
    config: new Set(),
    tests: new Set(),
    steps: new Set(),
    scripts: new Set(),
    pipeline: new Set(),
  };
  const merge = (group: string, names: Set<string>) => names.forEach((n) => (groups[group] as Set<string>).add(n));
  for (const file of walk('src', (f) => f.endsWith('.ts'))) merge('src', readsFromCode(read(file)));
  merge('config', readsFromCode(read('playwright.config.ts')));
  for (const file of [...walk('tests/support', (f) => f.endsWith('.ts')), ...walk('tests/generated', (f) => f.endsWith('.ts'))])
    merge('tests', readsFromCode(read(file)));
  for (const file of walk('features/steps', (f) => f.endsWith('.ts'))) merge('steps', readsFromCode(read(file)));
  // features/curl-converter.feature is not scanned for {{env:...}} reads: its placeholders are converter test data
  // (curl inputs and expected generated output), not variables its scenarios read - the old spec held the same data
  // in tests/curlConverter.spec.ts, which this scan never read either.
  for (const file of walk(
    'features',
    (f) => f.endsWith('.feature') && !f.endsWith(`${path.sep}curl-converter.feature`),
  ))
    merge('steps', readsFromFeature(read(file)));
  for (const file of walk('scripts', (f) => /\.(sh|bat)$/.test(f)))
    merge('scripts', readsFromScript(read(file), file.endsWith('.bat') ? 'bat' : 'sh', SCRIPT_BUILTINS));
  // GitLab's predefined CI_* variables are the platform's, not this repo's settings
  merge(
    'pipeline',
    new Set([...readsFromScript(read('.gitlab-ci.yml'), 'yml')].filter((name) => !name.startsWith('CI_'))),
  );
  return groups;
}

function repoReads(): Set<string> {
  const groups = groupReads();
  const all = new Set<string>();
  for (const names of Object.values(groups)) names.forEach((n) => all.add(n));
  for (const name of Object.keys(HARNESS_ONLY)) all.delete(name);
  return all;
}

function utilsDist(): string {
  return path.dirname(require.resolve('@automation/referenced-automation-utils'));
}

function distFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name.endsWith('.js')) out.push(full);
    }
  };
  visit(dir);
  return out.sort();
}

/** The keys createPlaywrightConfig, the logger, the random generators and loadEnv read - from the BUILT utils files. */
function sharedKeys(): Set<string> {
  const dist = utilsDist();
  const found = new Set<string>();
  for (const file of ['playwright/config.js', 'logger/logger.js', 'random/randomUtils.js', 'config/env.js'])
    readsFromCode(fs.readFileSync(path.join(dist, file), 'utf8'), true).forEach((n) => found.add(n));
  // the key the shared config reads for THIS repo's base URL
  readsFromCode(read('playwright.config.ts')).forEach((n) => found.add(n));
  return found;
}

/** Every key any utils dist file reads (covers REMOTE_*, S3270_PATH, TN3270_TIMEOUT_MS ...). */
function allUtilsKeys(): Set<string> {
  const found = new Set<string>();
  for (const file of distFiles(utilsDist())) readsFromCode(fs.readFileSync(file, 'utf8'), true).forEach((n) => found.add(n));
  return found;
}

const example = () => parseExample(read('.env.example'));

// ---- the tests -------------------------------------------------------------------------------------------------------


// ---- windows docs helpers ----
const winRoot = root;


function winRead(file: string): string {
  return fs.readFileSync(path.join(winRoot, file), 'utf8');
}

/** Repo-relative paths of the files below `dir` that pass `accept` (node_modules, dist and generated output skipped). */
function winListFiles(dir: string, accept: (file: string) => boolean): string[] {
  const base = path.join(winRoot, dir);
  if (!fs.existsSync(base)) return [];
  const out: string[] = [];
  const visit = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git', 'allure-results', 'test-results', 'playwright-report', '.features-gen'].includes(entry.name))
        continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (accept(full)) out.push(path.relative(winRoot, full).split(path.sep).join('/'));
    }
  };
  visit(base);
  return out.sort();
}

/** The documents that tell a person what to type: README, docs, CONTRIBUTING, the CLI usage text, curl file comments, scripts, CI. CHANGELOG is history and is not checked. */
function documentFiles(): string[] {
  return [
    'README.md',
    'CONTRIBUTING.md',
    '.gitlab-ci.yml',
    '.env.example',
    '.env.local.example',
    ...winListFiles('docs', (f) => f.endsWith('.md')),
    ...winListFiles('src/cli', (f) => f.endsWith('.ts')),
    ...winListFiles('curl', (f) => f.endsWith('.curl')),
    ...winListFiles('scripts', () => true),
  ].filter((file) => fs.existsSync(path.join(winRoot, file)));
}

const SAYS_WHERE = /depends on this package|dependent project/i;

/** Markdown emphasis and code ticks removed, so "**depends on** this package" reads like the plain sentence. */
function plain(line: string): string {
  return line.replace(/[*`_]/g, '');
}

/**
 * Lines that show `npx <one of this package's own bins>` without a line that says it is for a project that depends on
 * this package on the same line or within `window` lines above it.
 */
function npxOfOwnBin(text: string, bins: readonly string[], window = 8): Array<{ line: number; text: string }> {
  const lines = text.split(/\r?\n/);
  const pattern = new RegExp(`\\bnpx\\s+(?:--\\S+\\s+)*(?:${bins.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`);
  const problems: Array<{ line: number; text: string }> = [];
  lines.forEach((line, index) => {
    if (!pattern.test(line)) return;
    const near = lines.slice(Math.max(0, index - window), index + 1).map(plain);
    if (!near.some((l) => SAYS_WHERE.test(l))) problems.push({ line: index + 1, text: line.trim() });
  });
  return problems;
}

/** Lines with `playwright test` followed by a path that has a backslash (Playwright reads it as a pattern: "No tests found"). */
function backslashTestPaths(text: string): Array<{ line: number; text: string }> {
  const problems: Array<{ line: number; text: string }> = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const at = line.search(/\bplaywright\s+test\b/);
    if (at === -1) return;
    const rest = line.slice(at).replace(/\bplaywright\s+test\b/, '');
    const command = rest.split(/[;`|#]/)[0] ?? '';
    if (/[\w.]\\[\w.]/.test(command)) problems.push({ line: index + 1, text: line.trim() });
  });
  return problems;
}

/** POSIX-only example lines and the PowerShell form that must follow within `window` lines. */
const POSIX_ONLY: Array<{ what: string; line: RegExp; needs: RegExp }> = [
  { what: 'export NAME=value', line: /^\s*export [A-Z][A-Z0-9_]*=/, needs: /\$env:[A-Z]/ },
  { what: 'NAME=value npx|npm ...', line: /^\s*[A-Z][A-Z0-9_]*=\S+\s+(?:npx|npm)\s/, needs: /\$env:[A-Z]/ },
  { what: 'pbpaste |', line: /^\s*pbpaste\s*\|/, needs: /Get-Clipboard/ },
  { what: '(cd dir && command)', line: /^\s*\(cd [^)]*&&/, needs: /Push-Location|Set-Location/ },
];

/** Code lines that only work in bash, with no PowerShell equivalent close by. */
function posixOnlyWithoutPowerShell(text: string, window = 10): Array<{ line: number; what: string; text: string }> {
  const lines = text.split(/\r?\n/);
  const problems: Array<{ line: number; what: string; text: string }> = [];
  lines.forEach((line, index) => {
    for (const rule of POSIX_ONLY) {
      if (!rule.line.test(line)) continue;
      const after = lines.slice(index, index + window + 1);
      if (!after.some((l) => rule.needs.test(l))) problems.push({ line: index + 1, what: rule.what, text: line.trim() });
    }
  });
  return problems;
}

/**
 * Lines that tell a person to type `scripts\\x.bat` (works only in cmd.exe; PowerShell needs `.\\scripts\\x.bat`). A `call` line
 * inside a script, and a line that says it is the cmd.exe form, are fine.
 */
function cmdOnlyInvocations(text: string): Array<{ line: number; text: string }> {
  const problems: Array<{ line: number; text: string }> = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!/(?<![.\\\w])scripts\\(?:setup|create-package|publish-package)\.bat/.test(line)) return;
    if (/^\s*(?:@?call|if|for)\b/i.test(line) || /cmd\.exe/.test(line)) return;
    problems.push({ line: index + 1, text: line.trim() });
  });
  return problems;
}

const BIN_NAMES = Object.keys(pkg.bin);
const DOCS = ['README.md', 'CONTRIBUTING.md', ...winListFiles('docs', (f) => f.endsWith('.md'))];


// ---- configuration reference checks (the old envDocs tests, one step per test) ---------------------------------------

Then('the configuration discovery is not vacuous', () => {
  const groups = groupReads();
  check((groups.src?.size ?? 0) >= 3, 'keys found in src/');
  check((groups.scripts?.size ?? 0) >= 2, 'keys found in scripts/');
  check((groups.pipeline?.size ?? 0) >= 3, 'keys found in .gitlab-ci.yml');
  check((groups.tests?.size ?? 0) >= 5, 'keys found in tests/support and tests/generated');
  check((groups.steps?.size ?? 0) >= 3, 'keys found in the Gherkin steps and features');
  const repo = repoReads();
  check(repo.size >= 12, 'repo keys');
  for (const key of [
    'API_BASE_URL',
    'API_VIA_REMOTE',
    'REMOTE_API_BASE_URL',
    'API_USER',
    'API_PASSWORD',
    'API_TOKEN',
    'API_KEY',
    'NPM_REGISTRY_URL',
    'USE_LOCAL_PACKAGES',
    'PLAYWRIGHT_DOWNLOAD_HOST',
    'AUDIT_RUN_GATES',
    'FEATURE_SAMPLE_TOKEN',
  ])
    check(repo.has(key), `${key} should be discovered in this repo's code`);

  const shared = sharedKeys();
  check(shared.size >= 28, 'shared keys found in the built utils');
  for (const key of [
    'ENV',
    'ENVIRONMENT',
    'BROWSER',
    'DEVICE',
    'HEADLESS',
    'WORKERS',
    'RETRIES',
    'TEST_TIMEOUT_MS',
    'GLOBAL_TIMEOUT_MS',
    'TEST_ID_ATTRIBUTE',
    'IGNORE_HTTPS_ERRORS',
    'LOG_LEVEL',
    'LOG_FILE_PER_WORKER',
    'NO_COLOR',
    'FORCE_COLOR',
    'RANDOM_SEED',
    'CI',
    'TEST_WORKER_INDEX',
    'API_BASE_URL',
  ])
    check(shared.has(key), `${key} should be discovered in the built utils`);
  check(allUtilsKeys().has('REMOTE_ENABLED'), 'REMOTE_ENABLED should be discovered in utils/dist/remote');

  const documented = example();
  check(documented.length >= 45, 'variables documented in .env.example');
  check(parseConfigTable(read('README.md')).length >= 45, 'rows in the README table');
});

Then('every variable this repo reads is documented in .env.example', () => {
  checkEqual(missingFromExample(repoReads(), example()), [], 'missing from .env.example');
});

Then('every variable the shared utils code reads on this repo behalf is documented in .env.example', () => {
  checkEqual(missingFromExample(sharedKeys(), example()), [], 'shared keys missing from .env.example');
});

Then('.env.example documents nothing that nothing reads', () => {
  const unread = documentedButUnread(example(), [repoReads(), sharedKeys(), allUtilsKeys()], Object.keys(PASS_THROUGH));
  checkEqual(unread, [], 'listed in .env.example but read by no code (remove it, or justify it in PASS_THROUGH)');
  for (const [name, reason] of Object.entries(PASS_THROUGH)) {
    check(reason.length > 10, `${name} needs a reason`);
    check(
      example().map((e) => e.name).includes(name),
      `PASS_THROUGH lists ${name}, which .env.example no longer documents`,
    );
  }
});

Then('a derived name in PASS_THROUGH is produced by the curl converter', () => {
  for (const [name, command] of Object.entries(DERIVED_BY_CONVERTER)) {
    const { envVars } = convertCurl(command, { source: 'derived.curl' });
    check(envVars.includes(name), `converting ${command} should produce ${name}, got ${envVars.join(', ')}`);
  }
});

Then('every variable block in .env.example is complete', () => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const entry of example()) {
    if (seen.has(entry.name)) problems.push(`${entry.name} (line ${entry.line}) is documented twice`);
    seen.add(entry.name);
    if (entry.purpose === '') problems.push(`${entry.name} (line ${entry.line}) has no description above its metadata`);
    if (entry.missing.length > 0) problems.push(`${entry.name} (line ${entry.line}) lacks: ${entry.missing.join(', ')}`);
    if (!new RegExp(`\\b${entry.name}=`).test(entry.example))
      problems.push(`${entry.name} (line ${entry.line}): the Example line does not show ${entry.name}=...`);
  }
  checkEqual(problems, [], 'variable block problems');
});

Then('the README configuration table matches .env.example exactly', () => {
  const table = parseConfigTable(read('README.md'));
  check(table.length > 0, 'the README has a "## Configuration reference" section with tables');
  checkEqual(tableDifferences(example(), table), [], 'table differences');
});

Then('.env.local.example holds only secret placeholders and the gitignore rules hold', () => {
  check(fs.existsSync(path.join(root, '.env.local.example')), '.env.local.example exists');
  const entries = example();
  check(entries.filter((e) => e.secret).length >= 5, 'secret keys');
  checkEqual(localExampleProblems(entries, read('.env.local.example')), [], 'local example problems');
  const ignore = read('.gitignore');
  check(/^\.env\.\*\.local\s*$/m.test(ignore), '.gitignore keeps .env.*.local out of git');
  check(!/^\.env\.example\s*$/m.test(ignore), '.gitignore must not hide .env.example');
  check(!/^\.env\.local\.example\s*$/m.test(ignore), '.gitignore must not hide .env.local.example');
});

Then('the dotenv quoting TIP appears exactly once in .env.example', () => {
  const text = read('.env.example');
  check((text.match(/TIP - quoting values \(dotenv rules\):/g)?.length ?? 0) === 1, 'TIP count');
});

Then('the committed env files hold no secret key and only documented keys', () => {
  const entries = example();
  const secrets = new Set(entries.filter((e) => e.secret).map((e) => e.name));
  const documented = new Set(entries.map((e) => e.name));
  const committed = fs
    .readdirSync(root)
    .filter((f) => /^\.env(\.[a-z0-9-]+)?$/i.test(f) && !f.endsWith('.local') && !f.endsWith('.example'));
  check(committed.length >= 3, 'committed .env.<name> files');
  const problems: string[] = [];
  for (const file of committed)
    for (const line of read(file).split(/\r?\n/)) {
      const key = new RegExp(`^(${NAME})=`).exec(line.trim())?.[1];
      if (!key) continue;
      if (secrets.has(key)) problems.push(`${file} holds the secret key ${key}: move it to ${file}.local`);
      if (!documented.has(key)) problems.push(`${file} sets ${key}, which .env.example does not document`);
    }
  checkEqual(problems, [], 'committed env file problems');
});

// ---- configuration reference negative controls -----------------------------------------------------------------------

const syntheticExampleText = [
  '# Which environment.',
  '# Read from: the real environment only',
  '# Values: qa | stage',
  '# Default: qa | Required: no | Secret: no',
  '# Example: ENV=stage',
  '# ENV=qa',
  '',
  '# A password.',
  '# Read from: .env files or the real environment',
  '# Values: any text',
  '# Default: unset | Required: yes | Secret: YES - .env.<name>.local',
  '# Example (in .env.qa.local): API_PASSWORD="replace-me"',
  '# API_PASSWORD=',
  '',
].join('\n');

Then('the code-reads negative control reports exactly the synthetic keys', () => {
  // The synthetic lines are assembled at run time: written out literally, this file's own source (which the
  // discovery scan reads, as a step file) would itself appear to read the synthetic keys.
  const Q = "'";
  const reads = readsFromCode(
    [
      `const a = env.get(${Q}SOME_NEW_KEY${Q});`,
      `const b = env.getInt(${Q}ANOTHER_KEY${Q}, 5);`,
      ['const c = process', 'env.THIRD_KEY;'].join('.'),
      ['const d = process', `env[${Q}FOURTH_KEY${Q}];`].join('.'),
      `const e = fromValueOrEnv(parsed.value, ${Q}API_FIFTH${Q});`,
      `const f = ctx.env(${Q}API_SIXTH${Q});`,
      `createPlaywrightConfig({ baseUrlKey: ${Q}SEVENTH_URL${Q} });`,
      `// env.get(${Q}COMMENTED_OUT${Q})`,
      ['/** process', 'env.IN_DOC_COMMENT */'].join('.'),
      "const g = headers.get('CONTENT_TYPE');",
      "const h = text.includes('env.get(');",
    ].join('\n'),
  );
  checkEqual(
    [...reads].sort(),
    ['ANOTHER_KEY', 'API_FIFTH', 'API_SIXTH', 'FOURTH_KEY', 'SEVENTH_URL', 'SOME_NEW_KEY', 'THIRD_KEY'],
    'synthetic code reads',
  );
  checkEqual(missingFromExample(reads, parseExample(syntheticExampleText)), [...reads].sort(), 'all synthetic keys missing');
  checkEqual(missingFromExample(new Set(['ENV', 'API_PASSWORD']), parseExample(syntheticExampleText)), [], 'documented keys not missing');
});

Then('the script and feature reads negative control reports exactly the synthetic keys', () => {
  const sh = ['# $COMMENTED', 'LOCAL=0', 'if [ -n "${NPM_REGISTRY_URL:-}" ]; then echo "$LOCAL $OUT_DIR"; fi', 'OUT_DIR=x', 'echo $NEW_SCRIPT_KEY'].join('\n');
  checkEqual([...readsFromScript(sh, 'sh')].sort(), ['NEW_SCRIPT_KEY', 'NPM_REGISTRY_URL'], 'sh reads');
  const bat = ['REM %COMMENTED%', 'set "LOCAL=0"', 'if defined NPM_REGISTRY_URL echo %LOCAL% %NEW_BAT_KEY% %TEMP%'].join('\r\n');
  checkEqual([...readsFromScript(bat, 'bat', SCRIPT_BUILTINS)].sort(), ['NEW_BAT_KEY', 'NPM_REGISTRY_URL'], 'bat reads');
  const yml = ['# ${COMMENTED}', '  - if [ -n "${AUDIT_RUN_GATES:-}" ]; then echo $CI_PROJECT_DIR; fi'].join('\n');
  checkEqual([...readsFromScript(yml, 'yml')].sort(), ['AUDIT_RUN_GATES', 'CI_PROJECT_DIR'], 'yml reads');
  checkEqual(
    [...readsFromFeature('Given I set the variable "a" to "{{env:SOME_FEATURE_KEY|x}}"\nAnd I read the environment variable "OTHER_KEY" into "b"')].sort(),
    ['OTHER_KEY', 'SOME_FEATURE_KEY'],
    'feature reads',
  );
});

Then('the documented-but-unread negative control reports the synthetic key', () => {
  const entries = parseExample(syntheticExampleText);
  checkEqual(documentedButUnread(entries, [new Set(['ENV'])], []), ['API_PASSWORD'], 'unread without pass-through');
  checkEqual(documentedButUnread(entries, [new Set(['ENV']), new Set(['API_PASSWORD'])], []), [], 'read by shared code');
  checkEqual(documentedButUnread(entries, [new Set(['ENV'])], ['API_PASSWORD']), [], 'listed with a reason');
});

Then('the metadata negative control reports each removed line', () => {
  const [envEntry, password] = parseExample(syntheticExampleText);
  checkEqual(envEntry?.missing, [], 'ENV block complete');
  check(password?.secret === true, 'password is secret');
  check(password?.defaultText === 'unset', 'password default text');
  check(password?.requiredText === 'yes', 'password required text');
  check(password?.purpose === 'A password.', 'password purpose');
  for (const label of ['Read from:', 'Values:', 'Default:', 'Example:']) {
    const broken = syntheticExampleText
      .split('\n')
      .filter((line) => !line.startsWith(`# ${label}`) && !(label === 'Example:' && line.startsWith('# Example (in')))
      .join('\n');
    check(parseExample(broken).some((entry) => entry.missing.includes(label)), `removing ${label} is reported`);
  }
  const noSecret = parseExample(syntheticExampleText.replace(' | Secret: no', ''));
  checkEqual(noSecret[0]?.missing, ['Secret:'], 'missing Secret reported');
  const noRequired = parseExample(syntheticExampleText.replace(' | Required: no', ''));
  check(noRequired[0]?.missing.includes('Required:') ?? false, 'missing Required reported');
});

Then('the table-difference negative control reports synthetic mismatches', () => {
  const entries = parseExample(syntheticExampleText);
  const good = ['| Name | Purpose | Default | Required | Secret |', '|---|---|---|---|---|', '| `ENV` | x | qa | no | no |', '| `API_PASSWORD` | x | unset | yes | YES |'];
  const readme = (rows: string[]) => ['# T', '', '## Configuration reference', '', ...rows, '', '## Next', '| `NOT_IN_SECTION` | x | y | no | no |'].join('\n');
  checkEqual(tableDifferences(entries, parseConfigTable(readme(good))), [], 'matching table');
  checkEqual(
    tableDifferences(entries, parseConfigTable(readme(good.slice(0, 3)))),
    ['API_PASSWORD is in .env.example but not in the README table'],
    'missing row',
  );
  checkEqual(
    tableDifferences(entries, parseConfigTable(readme([...good, '| `EXTRA_KEY` | x | y | no | no |']))),
    ['EXTRA_KEY is in the README table but not in .env.example'],
    'extra row',
  );
  checkEqual(
    tableDifferences(entries, parseConfigTable(readme([good[0] as string, good[1] as string, good[2] as string, '| `API_PASSWORD` | x | unset | yes | no |']))),
    ['API_PASSWORD: the README Secret column says no, .env.example says YES'],
    'secret mismatch',
  );
  check(tableDifferences(entries, parseConfigTable('# no section here')).length === 2, 'no section reports both names');
});

Then('the local-example negative control reports synthetic problems', () => {
  const entries = parseExample(syntheticExampleText);
  checkEqual(localExampleProblems(entries, '# API_PASSWORD="<api-password>"\n'), [], 'placeholder only');
  checkEqual(
    localExampleProblems(entries, '# nothing here\n'),
    ['API_PASSWORD is Secret: YES but has no entry in .env.local.example'],
    'secret without entry',
  );
  checkEqual(
    localExampleProblems(entries, '# API_PASSWORD="<p>"\nENV="<qa>"\n'),
    ['ENV is not a secret but is in .env.local.example'],
    'plain key in template',
  );
  check((localExampleProblems(entries, 'API_PASSWORD=hunter2\n')[0] ?? '').includes('is not a placeholder'), 'real-looking value');
  check((localExampleProblems(entries, 'API_PASSWORD="hunter2"\n')[0] ?? '').includes('is not a placeholder'), 'quoted real-looking value');
});

Then('the TIP-count negative control counts a second copy', () => {
  const tip = 'TIP - quoting values (dotenv rules):';
  check((`${tip}\n${tip}`.match(/TIP - quoting values \(dotenv rules\):/g)?.length ?? 0) === 2, 'two copies counted');
  check(''.match(/TIP - quoting values \(dotenv rules\):/g) === null, 'no copy counts as null');
});

// ---- Windows docs checks (the old windowsDocs tests, one step per test) ----------------------------------------------

Then('package.json runs every bin through an npm script', () => {
  check(pkg.scripts['curl-to-tests'] === 'node dist/cli/curlToTests.js', 'curl-to-tests script');
  check(BIN_NAMES.length >= 1, 'bins of this package');
  for (const [name, target] of Object.entries(pkg.bin)) {
    const command = `node ${target.replace(/^\.\//, '')}`;
    const aliases = Object.entries(pkg.scripts).filter(([, value]) => value === command);
    check(aliases.length > 0, `an npm script that runs bin "${name}" as "${command}"`);
  }
  check(pkg.scripts['convert:curl'] === 'node dist/cli/curlToTests.js', 'convert:curl alias');
});

Then('no document shows npx of an own bin without saying where it works', () => {
  const files = documentFiles();
  for (const expected of ['README.md', 'src/cli/curlToTests.ts', 'curl/examples.curl'])
    check(files.includes(expected), `the scan covers ${expected}`);
  let mentions = 0;
  const problems: string[] = [];
  for (const file of files) {
    const text = winRead(file);
    mentions += (text.match(new RegExp(`\\bnpx\\s+(?:${BIN_NAMES.join('|')})\\b`, 'g')) ?? []).length;
    for (const hit of npxOfOwnBin(text, BIN_NAMES)) problems.push(`${file}:${hit.line}: ${hit.text}`);
  }
  check(mentions >= 3, 'documented uses of npx <own bin> that were checked');
  checkEqual(problems, [], 'use `npm run curl-to-tests -- <args>` or `node dist/cli/curlToTests.js <args>` inside this repo');
});

Then('the README has the Windows first run section with the promised contents', () => {
  const readme = winRead('README.md');
  const start = readme.search(/^## Windows first run\s*$/m);
  check(start >= 0, 'a "## Windows first run" heading');
  const rest = readme.slice(start + 1);
  const next = rest.search(/^## (?!#)/m);
  const section = next === -1 ? rest : rest.slice(0, next);
  for (const needle of [
    '.\\scripts\\setup.bat',
    '.\\scripts\\setup.bat --local',
    'npm run build',
    'npm test',
    "'tsc' is not recognized",
    'No tests found',
    'Cannot find module',
    'Illegal characters in path',
    'rimraf --glob dist "*.tgz"',
    'npm run curl-to-tests --',
    '$env:ENV = ',
    'Remove-Item Env:',
    'LOG_LEVEL',
    'forward slashes',
    '.env.qa.local',
  ])
    check(section.includes(needle), `the section mentions ${needle}`);
  check(readme.includes('(#windows-first-run)'), 'linked from the top of the README');
});

Then('the clean script is the Windows-safe one', () => {
  check(pkg.scripts.clean === 'rimraf --glob dist "*.tgz"', `clean script: ${pkg.scripts.clean}`);
});

Then('no document selects a Playwright test file with a backslash path', () => {
  const problems: string[] = [];
  for (const file of documentFiles())
    for (const hit of backslashTestPaths(winRead(file))) problems.push(`${file}:${hit.line}: ${hit.text}`);
  checkEqual(problems, [], 'backslash test paths');
});

Then('every bash-only example in the README and docs has a PowerShell form next to it', () => {
  const problems: string[] = [];
  let checked = 0;
  for (const file of DOCS) {
    const text = winRead(file);
    checked += text.split(/\r?\n/).filter((l) => POSIX_ONLY.some((rule) => rule.line.test(l))).length;
    for (const hit of posixOnlyWithoutPowerShell(text)) problems.push(`${file}:${hit.line} (${hit.what}): ${hit.text}`);
  }
  check(checked >= 4, 'bash-only example lines that were checked');
  checkEqual(problems, [], 'bash-only examples without a PowerShell twin');
});

Then('the setup scripts show the PowerShell forms', () => {
  for (const file of ['scripts/setup.bat', 'scripts/create-package.bat', 'scripts/publish-package.bat']) {
    const text = winRead(file);
    check(text.includes('.\\scripts\\'), `${file} shows the .\\ form`);
    checkEqual(
      cmdOnlyInvocations(text).map((hit) => `${file}:${hit.line}: ${hit.text}`),
      [],
      `cmd-only invocations in ${file}`,
    );
  }
  check(winRead('scripts/publish-package.bat').includes('$env:NPM_REGISTRY_URL'), 'publish-package shows the registry in PowerShell form');
  check(winRead('scripts/setup.bat').includes('$env:NPM_REGISTRY_URL'), 'setup shows the registry in PowerShell form');
});

Then('the converter starts through its npm script', () => {
  const run = spawnSync('npm run curl-to-tests --silent -- --help', { cwd: root, shell: true, encoding: 'utf8', timeout: 120_000 });
  check(run.status === 0, `npm run curl-to-tests -- --help exit ${run.status}: ${run.stderr}`);
  check(run.stdout.includes('api-curl-to-playwright - turn curl commands into Playwright API tests'), 'usage heading');
  check(run.stdout.includes('npm run curl-to-tests -- <file.curl | folder | -> [options]'), 'usage invocation');
});

// ---- Windows docs negative controls -----------------------------------------------------------------------------------

Then('the npx-of-own-bin negative control flags and accepts the synthetic lines', () => {
  const BINS = ['api-curl-to-playwright'];
  checkEqual(
    npxOfOwnBin('Run it:\n\n    npx api-curl-to-playwright curl/x.curl', BINS),
    [{ line: 3, text: 'npx api-curl-to-playwright curl/x.curl' }],
    'unexplained npx flagged',
  );
  checkEqual(npxOfOwnBin('From a project that depends on this package:\n  npx api-curl-to-playwright curl/x.curl', BINS), [], 'explained above');
  checkEqual(npxOfOwnBin('works only from a **dependent project**\nnpx api-curl-to-playwright a', BINS), [], 'dependent project wording');
  checkEqual(npxOfOwnBin('only a project that **depends on** this package: `npx api-curl-to-playwright a`', BINS), [], 'same-line explanation');
  const far = ['depends on this package', ...Array(9).fill('filler'), 'npx api-curl-to-playwright a'].join('\n');
  check(npxOfOwnBin(far, BINS).length === 1, 'explanation too far above is flagged');
  checkEqual(npxOfOwnBin('npx playwright test\nnpx automation-scan-secrets', BINS), [], 'other bins are fine');
  checkEqual(npxOfOwnBin('npm run curl-to-tests -- a.curl', BINS), [], 'the npm script form is fine');
});

Then('the backslash-path negative control flags and accepts the synthetic lines', () => {
  check(backslashTestPaths('npx playwright test tests\\env.spec.ts').length === 1, 'backslash path flagged');
  check(backslashTestPaths('  npx playwright test --project=x tests\\a\\b.spec.ts').length === 1, 'nested backslash path flagged');
  checkEqual(backslashTestPaths('npx playwright test tests/env.spec.ts'), [], 'forward slashes fine');
  checkEqual(backslashTestPaths('npx playwright test -g "title"'), [], 'title only fine');
  checkEqual(backslashTestPaths('Backslash paths (`tests\\env.spec.ts`) give No tests found'), [], 'prose mention fine');
  checkEqual(backslashTestPaths('$env:ENV = "qa"; npx playwright test; .\\scripts\\setup.bat'), [], 'no path fine');
});

Then('the POSIX-only negative control flags and accepts the synthetic lines', () => {
  check(posixOnlyWithoutPowerShell('```bash\nexport NPM_REGISTRY_URL="x"\n```').length === 1, 'export flagged');
  check(posixOnlyWithoutPowerShell('ENV=stage npx playwright test').length === 1, 'prefix assignment flagged');
  check(posixOnlyWithoutPowerShell('pbpaste | npm run curl-to-tests -- - --stdout').length === 1, 'pbpaste flagged');
  check(posixOnlyWithoutPowerShell('(cd ../x && ./scripts/create-package.sh)').length === 1, 'subshell cd flagged');
  checkEqual(posixOnlyWithoutPowerShell('export NPM_REGISTRY_URL="x"\n```\n```powershell\n$env:NPM_REGISTRY_URL = "x"'), [], 'PowerShell twin accepted');
  checkEqual(posixOnlyWithoutPowerShell('pbpaste | a\nGet-Clipboard | a'), [], 'Get-Clipboard twin accepted');
  checkEqual(posixOnlyWithoutPowerShell('(cd ../x && y)\nPush-Location ..\\x; y; Pop-Location'), [], 'Push-Location twin accepted');
  const far = ['export A_B=1', ...Array(11).fill('filler'), '$env:A_B = 1'].join('\n');
  check(posixOnlyWithoutPowerShell(far).length === 1, 'twin too far below is flagged');
});

Then('the cmd-only negative control flags and accepts the synthetic lines', () => {
  check(cmdOnlyInvocations('REM Usage: scripts\\setup.bat --local').length === 1, 'bare scripts\\ form flagged');
  check(cmdOnlyInvocations('echo run scripts\\publish-package.bat now').length === 1, 'bare form in prose flagged');
  checkEqual(cmdOnlyInvocations('REM Usage: .\\scripts\\setup.bat --local'), [], '.\\ form fine');
  checkEqual(cmdOnlyInvocations('call scripts\\create-package.bat "%OUT_DIR%"'), [], 'call lines fine');
  checkEqual(cmdOnlyInvocations('REM plain scripts\\setup.bat works only in cmd.exe'), [], 'cmd.exe note fine');
});

Then('the bin-to-script negative control detects a bin without an alias', () => {
  const scripts = { 'curl-to-tests': 'node dist/cli/curlToTests.js' };
  const aliasFor = (target: string) => Object.values(scripts).includes(`node ${target.replace(/^\.\//, '')}`);
  check(aliasFor('./dist/cli/curlToTests.js') === true, 'known bin has an alias');
  check(aliasFor('./dist/cli/other.js') === false, 'unknown bin has no alias');
});
