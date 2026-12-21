import * as path from 'node:path';
import type { CurlEntry, Directives } from './curlFile';
import type { ParsedCurl } from './parseCurl';
import { isTokenLikeSegment, maskPathTokens } from '../client/logging';

export interface ParamRule {
  /** Matches the NAME of a header, query parameter, form field or JSON key. */
  pattern: RegExp;
  /** The environment variable its value is read from instead of being written into the test. */
  envVar: string;
}

export interface GenerateOptions {
  /** Shown in the header comment: where the commands came from. */
  source: string;
  /** Accepted for compatibility with the old spec output; generated features use the project's existing BDD steps, so this no longer changes the output. */
  testImport?: string;
  /** Accepted for compatibility with the old spec output; generated features use the project's existing BDD steps, so this no longer changes the output. */
  apiImport?: string;
  /** Tag added to every scenario. Default `@api`. */
  tag?: string;
  /** Keep the scheme and host in every URL instead of relying on API_BASE_URL. Automatic when the commands target more than one host. */
  keepHost?: boolean;
  /** Follow redirects on every request. By default only commands that had curl's -L do (curl does not follow redirects on its own). */
  followRedirects?: boolean;
  /** Keep the headers a browser adds (sec-fetch-*, user-agent, accept-language, ...) that "Copy as cURL" includes. Dropped by default. */
  keepAllHeaders?: boolean;
  /** Extra "this name holds a secret" rules. */
  params?: ParamRule[];
  /** Accepted for compatibility; generated features are not tied to a spec folder, so this no longer changes the output. */
  projectDir?: string;
  /** One scenario with every command as a step, instead of one scenario per command. */
  singleFlow?: boolean;
  /** Title of the generated `Feature:`. Default: the source file name. */
  title?: string;
  /** Accepted for compatibility; feature output always writes values in the scenarios (there is no CONSTANTS block in Gherkin). */
  inline?: boolean;
}

export interface GeneratedTests {
  /** The generated Gherkin feature source. */
  code: string;
  /** How many scenarios were generated. */
  tests: number;
  /** Environment variables the generated scenarios read - secrets and `$VAR`s from the commands. */
  envVars: string[];
  /** The host(s) the commands called; the scenarios use API_BASE_URL unless keepHost applies. */
  origins: string[];
  warnings: string[];
}

/** Names (header, query, form field, JSON key, XML element) that carry a credential. */
const SECRET_NAME =
  /pass(word|wd|code)?|pwd|secret|token|api[-_]?key|apikey|credential|authorization|signature|cookie|session/i;
/** Short names that would match inside ordinary words (`shipping`, `spinner`, `hotplug`), so they must stand alone: `pin`, `user_pin`, `userPin`, `OTP`. */
const SECRET_WORD = /(^|[^a-z])(pin|otp)([^a-z]|$)/i;

function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name) || SECRET_WORD.test(name.replace(/([a-z0-9])([A-Z])/g, '$1_$2'));
}
/** Headers a browser or curl adds that say nothing about the API contract. */
const NOISE_HEADER =
  /^(host|content-length|connection|accept-encoding|accept-language|cache-control|pragma|priority|upgrade-insecure-requests|dnt|te|sec-.*|user-agent|origin|referer)$/i;

function envNameFor(name: string): string {
  const snake = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  return snake.startsWith('API_') ? snake : `API_${snake}`;
}

class Context {
  readonly envVars = new Set<string>();
  readonly warnings: string[] = [];
  readonly origins = new Set<string>();
  readonly authClasses = new Set<string>();
  /** Variables saved by `# save:` so far in the flow being generated. */
  saved = new Set<string>();
  /** `# secret: inline` on the command being generated. */
  inlineSecrets = false;

  constructor(
    readonly options: GenerateOptions,
    readonly rules: ParamRule[],
  ) {}

  /** Registers an environment variable the generated feature reads and returns its `{{env:...}}` placeholder. */
  env(name: string): string {
    this.envVars.add(name);
    return `{{env:${name}}}`;
  }

  warn(message: string): void {
    this.warnings.push(message);
  }
}

/** The environment variable a named value must come from, when its NAME marks it as secret (or a --param rule says so). */
function secretVar(ctx: Context, name: string): string | undefined {
  if (ctx.inlineSecrets) return undefined;
  const rule = ctx.rules.find((r) => r.pattern.test(name));
  if (rule) return rule.envVar;
  return isSecretName(name) ? envNameFor(name) : undefined;
}

/**
 * An XML body with the text of every credential-named element (`<Password>`, `<soap:Token>`, `<ClientSecret>`) and
 * attribute (`pin="1234"`) replaced by an `{{env:...}}` placeholder. A value that is already a placeholder is left alone.
 */
function envifyXml(ctx: Context, xml: string): string {
  if (ctx.inlineSecrets) return xml;
  const placeholder = (name: string) => `{{env:${secretVar(ctx, name) ?? envNameFor(name)}}}`;
  const isPlaceholder = (value: string) => /\$\{[A-Za-z_]|\{\{/.test(value);
  return xml
    .replace(
      /(<((?:[\w.-]+:)?([\w.-]+))(?:\s[^<>]*)?>)([^<]+)(<\/\2\s*>)/g,
      (match, open: string, _qualified: string, local: string, text: string, close: string) =>
        secretVar(ctx, local) !== undefined && text.trim() !== '' && !isPlaceholder(text)
          ? `${open}${placeholder(local)}${close}`
          : match,
    )
    .replace(
      /(\s)([\w.:-]+)(\s*=\s*)(["'])([^"']*)\4/g,
      (match, space: string, name: string, eq: string, quote: string, value: string) => {
        const local = name.split(':').pop() ?? name;
        return secretVar(ctx, local) !== undefined && value !== '' && !isPlaceholder(value)
          ? `${space}${name}${eq}${quote}${placeholder(local)}${quote}`
          : match;
      },
    );
}

/** A URL path with every token-like segment (`/reset/9f8a...`, a JWT, `/token/<value>`) replaced by an `{{env:...}}` placeholder. */
function envifyPath(ctx: Context, path: string): string {
  if (ctx.inlineSecrets) return path;
  const segments = path.split('/');
  let counter = 0;
  const out = segments.map((segment, index) => {
    if (segment === '' || /\$\{[A-Za-z_]|\{\{|\{\w+\}/.test(segment)) return segment;
    if (!isTokenLikeSegment(segment, segments[index - 1])) return segment;
    counter++;
    const base =
      segments[index - 1] && /^[A-Za-z][\w-]*$/.test(segments[index - 1] as string)
        ? `${segments[index - 1]}_token`
        : 'path_token';
    const name = secretVar(ctx, base) ?? envNameFor(base);
    ctx.warn(
      `A URL path segment looks like a token and was not written into the test - set ${name}${counter > 1 ? ` (and the other path tokens)` : ''}`,
    );
    return `{{env:${name}${counter > 1 ? `_${counter}` : ''}}}`;
  });
  return out.join('/');
}

/**
 * A text value the way a feature file carries it: `${VAR}` shell references become `{{env:VAR}}` (the steps resolve
 * them from the environment), `{{env:...}}` and `{{saved}}` placeholders stay, anything else stays as written.
 */
function bddText(ctx: Context, value: string, shellVars: string[]): string {
  let out = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) =>
    shellVars.includes(name) ? ctx.env(name) : match,
  );
  out = out.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, inner: string) => {
    if (inner.startsWith('env:')) {
      ctx.envVars.add(inner.slice(4).split('|')[0] as string);
      return match;
    }
    if (ctx.saved.has(inner)) return match;
    ctx.warn(
      `{{${inner}}} is not a variable saved by an earlier "# save:" in this flow; it was left as text`,
    );
    return match;
  });
  return out;
}

/** A named value: an `{{env:...}}` placeholder when its name marks it secret, else the text as written. */
function namedValue(ctx: Context, name: string, value: string, shellVars: string[]): string {
  const alreadyIndirect = /\$\{[A-Za-z_]|\{\{/.test(value);
  const secret = alreadyIndirect ? undefined : secretVar(ctx, name);
  return secret ? ctx.env(secret) : bddText(ctx, value, shellVars);
}

/** A credential value: from the environment unless it is deliberately inline (`# secret: inline`) or already indirect. */
function valueOrEnv(ctx: Context, value: string, fallbackEnv: string, shellVars: string[]): string {
  return ctx.inlineSecrets || /\$\{[A-Za-z_]|\{\{/.test(value)
    ? bddText(ctx, value, shellVars)
    : ctx.env(fallbackEnv);
}

/** Escapes a value for a quoted Gherkin string. */
function gherkinString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

function quoted(value: string): string {
  return `"${gherkinString(value)}"`;
}

/** Escapes a cell of a Gherkin data table. */
function tableCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, '\\n');
}

function splitUrl(
  ctx: Context,
  parsed: ParsedCurl,
  keepHost: boolean,
): { target: string; absolute: boolean; queryEntries: Array<[string, string | string[]]> } {
  const raw = parsed.url;
  const startsWithVariable = /^\$\{[A-Za-z_]/.test(raw);
  let urlText = raw;
  let queryText = '';
  const q = urlText.indexOf('?');
  if (q !== -1) {
    queryText = urlText.slice(q + 1);
    urlText = urlText.slice(0, q);
  }
  const hash = queryText.indexOf('#');
  if (hash !== -1) queryText = queryText.slice(0, hash);

  let target = urlText;
  if (!startsWithVariable) {
    const origin = /^(https?:\/\/[^/]+)(\/.*)?$/i.exec(urlText);
    if (origin) {
      ctx.origins.add((origin[1] as string).toLowerCase());
      target = keepHost ? urlText : ((origin[2] as string | undefined) ?? '/');
    } else if (!urlText.startsWith('/')) {
      // "localhost:3000/x" or "api.example.com/x" - curl assumes http://
      const bare = /^([^/]+)(\/.*)?$/.exec(urlText);
      if (bare) {
        ctx.origins.add(`http://${(bare[1] as string).toLowerCase()}`);
        target = keepHost ? `http://${urlText}` : ((bare[2] as string | undefined) ?? '/');
      }
    }
  }
  // a token in the path is a secret too: keep it out of the file, read it from the environment
  const hostPart = /^(https?:\/\/[^/]+)/i.exec(target)?.[1] ?? '';
  target = hostPart + envifyPath(ctx, target.slice(hostPart.length));
  if (
    /\{[A-Za-z_]\w*\}/.test(target.replace(/\$\{[A-Za-z_]\w*\}/g, '').replace(/\{\{[^}]*\}\}/g, ''))
  ) {
    ctx.warn(
      `The URL path contains {name}: the ApiClient treats that as a path parameter, so pass it in pathParams (or write the value into the path) - ${target}`,
    );
  }

  const queryEntries: Array<[string, string | string[]]> = [];
  if (queryText) {
    const grouped = new Map<string, string[]>();
    for (const pair of queryText.split('&')) {
      if (pair === '') continue;
      const eq = pair.indexOf('=');
      const decode = (text: string) => {
        try {
          return decodeURIComponent(text.replace(/\+/g, ' '));
        } catch {
          return text;
        }
      };
      const name = decode(eq === -1 ? pair : pair.slice(0, eq));
      const value = eq === -1 ? '' : decode(pair.slice(eq + 1));
      grouped.set(name, [...(grouped.get(name) ?? []), value]);
    }
    for (const [name, values] of grouped)
      queryEntries.push([name, values.length === 1 ? (values[0] as string) : values]);
  }
  return {
    target,
    absolute: startsWithVariable || /^https?:\/\//i.test(target),
    queryEntries,
  };
}

function contentTypeOf(parsed: ParsedCurl): string | undefined {
  return parsed.headers.find((h) => h.name.toLowerCase() === 'content-type')?.value;
}

/** A JSON value with secrets and placeholders converted the way the steps resolve them, for a `with JSON:` docstring. */
function jsonForDocstring(ctx: Context, value: unknown, shellVars: string[], keyName?: string): unknown {
  if (typeof value === 'string')
    return keyName !== undefined ? namedValue(ctx, keyName, value, shellVars) : bddText(ctx, value, shellVars);
  if (Array.isArray(value)) return value.map((item) => jsonForDocstring(ctx, item, shellVars, keyName));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        jsonForDocstring(ctx, item, shellVars, key),
      ]),
    );
  return value;
}

interface BuiltRequest {
  /** `Given`/`And` lines before the send: auth and headers. */
  givens: string[];
  /** The `When` send step, with any docstring / table lines. */
  send: string[];
}

/**
 * One curl command as BDD steps, using only the step vocabulary of src/bdd/steps.ts (which includes, for a GET
 * that must not follow redirects, the "without following redirects" step). Anything that vocabulary cannot express
 * (a body read from a file, a per-request timeout, a multipart text field next to a file, an expected JSON null)
 * is reported in the warnings instead of being silently dropped.
 */
function buildRequest(ctx: Context, parsed: ParsedCurl, keepHost: boolean): BuiltRequest {
  const options = ctx.options;
  const shellVars = parsed.variables;
  const givens: string[] = [];
  let keyword = 'Given';
  const given = (text: string) => {
    givens.push(`${keyword} ${text}`);
    keyword = 'And';
  };

  const { target, queryEntries } = splitUrl(ctx, parsed, keepHost);

  // ---- auth: turned into the framework's own auth steps, with the secret read from the environment ----
  const headers = [...parsed.headers];
  const takeHeader = (predicate: (name: string, value: string) => boolean) => {
    const index = headers.findIndex((h) => predicate(h.name.toLowerCase(), h.value));
    return index === -1 ? undefined : headers.splice(index, 1)[0];
  };
  const authHeader = takeHeader((name) => name === 'authorization');
  if (parsed.basicAuth) {
    ctx.authClasses.add('BasicAuth');
    const user = valueOrEnv(ctx, parsed.basicAuth.user, 'API_USER', shellVars);
    const password =
      parsed.basicAuth.password === undefined
        ? ctx.env('API_PASSWORD')
        : valueOrEnv(ctx, parsed.basicAuth.password, 'API_PASSWORD', shellVars);
    given(`I am authenticated as ${quoted(user)} with the password ${quoted(password)}`);
  }
  if (authHeader) {
    const bearer = /^bearer\s+(.+)$/i.exec(authHeader.value);
    const basic = /^basic\s+(.+)$/i.exec(authHeader.value);
    if (bearer) {
      ctx.authClasses.add('BearerAuth');
      given(
        `I am authenticated with the bearer token ${quoted(valueOrEnv(ctx, bearer[1] as string, 'API_TOKEN', shellVars))}`,
      );
    } else if (basic && !ctx.inlineSecrets && !/\$\{[A-Za-z_]|\{\{/.test(basic[1] as string)) {
      ctx.authClasses.add('BasicAuth');
      given(
        `I am authenticated as ${quoted(ctx.env('API_USER'))} with the password ${quoted(ctx.env('API_PASSWORD'))}`,
      );
      ctx.warn(
        'The Basic credentials in the Authorization header were not written into the test - set API_USER and API_PASSWORD',
      );
    } else {
      headers.unshift(authHeader); // some other scheme: keep as a header, value from the environment below
    }
  }
  const apiKeyHeader = takeHeader(
    (name) => name === 'x-api-key' || name === 'api-key' || name === 'apikey',
  );
  if (apiKeyHeader) {
    ctx.authClasses.add('ApiKeyAuth');
    given(
      `I use the API key ${quoted(valueOrEnv(ctx, apiKeyHeader.value, 'API_KEY', shellVars))} in the header ${quoted(apiKeyHeader.name)}`,
    );
  }
  if (parsed.cookie !== undefined) headers.push({ name: 'Cookie', value: parsed.cookie });

  // ---- body: decide the send step ----
  const type = contentTypeOf(parsed);
  const typeLower = (type ?? '').toLowerCase();
  const dropContentType = () => {
    const index = headers.findIndex((h) => h.name.toLowerCase() === 'content-type');
    if (index !== -1) headers.splice(index, 1);
  };

  type Body =
    | { kind: 'json'; doc: string }
    | { kind: 'xml'; doc: string }
    | { kind: 'form'; entries: Array<[string, string]> }
    | { kind: 'raw'; text: string }
    | { kind: 'upload'; field: string; file: string }
    | { kind: 'none' };
  let body: Body = { kind: 'none' };

  if (parsed.form.length > 0) {
    dropContentType();
    const fileField = parsed.form.find((f) => f.file);
    const textFields = parsed.form.filter((f) => !f.file);
    if (fileField) {
      body = { kind: 'upload', field: fileField.name, file: fileField.value };
      for (const extra of parsed.form.filter((f) => f.file && f !== fileField))
        ctx.warn(
          `The multipart field "${extra.name}" holds another file: the BDD upload step sends one file, so it was left out`,
        );
      for (const field of textFields)
        ctx.warn(
          `The multipart field "${field.name}" is sent next to a file upload: the BDD upload step cannot add it, so it was left out`,
        );
      if (parsed.method.toUpperCase() !== 'POST')
        ctx.warn('The BDD upload step always sends a POST; the multipart command used another method');
      if (fileField.mimeType || fileField.fileName)
        ctx.warn(
          'The uploaded file type/name from curl -F cannot be expressed by the BDD upload step; it was left out',
        );
    } else {
      body = {
        kind: 'form',
        entries: parsed.form.map((f) => [f.name, namedValue(ctx, f.name, f.value, shellVars)]),
      };
      ctx.warn(
        'The command sends multipart form fields without a file: they are sent as form data, the closest step the BDD vocabulary has',
      );
    }
  } else if (parsed.bodyFile !== undefined) {
    ctx.warn(
      `The body is read from the file ${parsed.bodyFile}: no BDD step sends a body from a file, so the request is sent without a body`,
    );
    if (parsed.json || typeLower.includes('json')) dropContentType();
  } else if (parsed.body !== undefined) {
    const text = parsed.body;
    let parsedJson: { ok: boolean; value?: unknown } = { ok: false };
    if (parsed.json || typeLower.includes('json') || /^\s*[[{]/.test(text)) {
      try {
        parsedJson = { ok: true, value: JSON.parse(text) };
      } catch {
        parsedJson = { ok: false };
      }
    }
    if (parsedJson.ok) {
      if (!parsed.json && !typeLower.includes('json')) {
        ctx.warn(
          'The body looks like JSON but the command has no JSON Content-Type: curl would have sent it as form-urlencoded. It is sent as JSON here.',
        );
      }
      body = {
        kind: 'json',
        doc: JSON.stringify(jsonForDocstring(ctx, parsedJson.value, shellVars), null, 2),
      };
      if (/^application\/json\s*(;.*)?$/i.test(type ?? '') || !type) dropContentType();
    } else if (typeLower.includes('xml')) {
      body = { kind: 'xml', doc: bddText(ctx, envifyXml(ctx, text), shellVars) };
      if (/^application\/xml\s*(;.*)?$/i.test(type ?? '')) dropContentType();
    } else if (
      typeLower.includes('x-www-form-urlencoded') ||
      (!type && /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(text))
    ) {
      const params = new URLSearchParams(text);
      const keys = [...params.keys()];
      if (new Set(keys).size !== keys.length) {
        body = { kind: 'raw', text: bddText(ctx, text, shellVars) };
        ctx.warn(
          'The form body repeats a field name, which a form object cannot hold; it is sent as a raw body',
        );
      } else {
        body = {
          kind: 'form',
          entries: [...params.entries()].map(([k, v]) => [k, namedValue(ctx, k, v, shellVars)]),
        };
        dropContentType();
      }
    } else {
      const looksXml = /^\s*<[?!\w]/.test(text);
      body = { kind: 'raw', text: bddText(ctx, looksXml ? envifyXml(ctx, text) : text, shellVars) };
      if (looksXml) body = { kind: 'xml', doc: (body as { text: string }).text };
    }
  }

  // ---- headers: what is left, without browser noise, secrets from the environment ----
  let dropped = 0;
  for (const header of headers) {
    const lower = header.name.toLowerCase();
    if (lower === 'content-length' || lower === 'host' || lower === 'connection') {
      dropped++;
      continue;
    }
    if (
      !options.keepAllHeaders &&
      NOISE_HEADER.test(header.name) &&
      !(lower === 'user-agent' && parsed.headers.length === 0)
    ) {
      dropped++;
      continue;
    }
    given(
      `I set the header ${quoted(header.name)} to ${quoted(namedValue(ctx, header.name, header.value, shellVars))}`,
    );
  }
  if (dropped > 0)
    ctx.warn(
      `Dropped ${dropped} header(s) that describe the client rather than the API (Host, Content-Length, sec-*, User-Agent, Accept-Language ...); use --keep-all-headers to keep them`,
    );

  // ---- query: carried in the path, so repeated names (tag=a&tag=b) survive - a table cannot hold them twice ----
  let fullTarget = bddText(ctx, target, shellVars);
  if (queryEntries.length > 0) {
    const encode = (value: string) =>
      value.includes('{{') || value.includes('${') ? value : encodeURIComponent(value);
    const pairs: string[] = [];
    for (const [name, value] of queryEntries) {
      const values = Array.isArray(value) ? value : [value];
      for (const v of values)
        pairs.push(
          `${encodeURIComponent(name)}=${encode(namedValue(ctx, name, v, shellVars))}`,
        );
    }
    fullTarget = `${fullTarget}${fullTarget.includes('?') ? '&' : '?'}${pairs.join('&')}`;
  }

  if (parsed.timeoutSeconds !== undefined)
    ctx.warn(
      `curl -m ${parsed.timeoutSeconds} is not applied: the BDD steps have no per-request timeout`,
    );
  if (parsed.insecure)
    ctx.warn(
      'curl -k (insecure TLS) is not applied per request: set IGNORE_HTTPS_ERRORS=true in the .env file for this environment, or pass ignoreHTTPSErrors',
    );

  const method = parsed.method.toUpperCase();
  const verbKnown = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method);
  if (!verbKnown)
    ctx.warn(
      `HTTP method ${parsed.method} is not one of the ApiClient's verbs; it is sent with apiClient.request()`,
    );

  const noFollow = !parsed.followRedirects && !options.followRedirects;
  const send: string[] = [];
  if (body.kind === 'upload') {
    send.push(`When I upload the file ${quoted(body.file)} as ${quoted(body.field)} to ${quoted(fullTarget)}`);
  } else if (body.kind === 'json') {
    send.push(`When I send a ${method} request to ${quoted(fullTarget)} with JSON:`);
    send.push('  """', ...body.doc.split('\n').map((l) => `  ${l}`), '  """');
  } else if (body.kind === 'xml') {
    send.push(`When I send a ${method} request to ${quoted(fullTarget)} with XML:`);
    send.push('  """', ...body.doc.split('\n').map((l) => `  ${l}`), '  """');
  } else if (body.kind === 'form') {
    send.push(`When I send a ${method} request to ${quoted(fullTarget)} with form data:`);
    for (const [name, value] of body.entries) send.push(`  | ${tableCell(name)} | ${tableCell(value)} |`);
  } else if (body.kind === 'raw') {
    if (/\n/.test(body.text))
      ctx.warn('The raw body spans several lines: the BDD raw-body step takes one line, so the newlines were kept escaped in the step text');
    send.push(
      `When I send a ${method} request to ${quoted(fullTarget)} with the raw body ${quoted(body.text)}`,
    );
  } else if (noFollow && method === 'GET') {
    // the shipped step (src/bdd/steps.ts, registerApiSteps) for a GET that must not follow redirects
    send.push(`When I send a GET request to ${quoted(fullTarget)} without following redirects`);
  } else {
    send.push(`When I send a ${method} request to ${quoted(fullTarget)}`);
  }
  return { givens, send };
}

/** Expands a dotted expect-json path (`query.tag`, no brackets) into a nested object for the body-matches step. */
function nestedObject(fieldPath: string, value: unknown): Record<string, unknown> | undefined {
  if (/[[\]]/.test(fieldPath)) return undefined;
  const parts = fieldPath.split('.').filter(Boolean);
  if (parts.length === 0) return undefined;
  let current: unknown = value;
  for (let i = parts.length - 1; i >= 0; i--) current = { [parts[i] as string]: current };
  return current as Record<string, unknown>;
}

function assertions(ctx: Context, directives: Directives): string[] {
  const lines: string[] = [];
  let keyword = 'Then';
  const then = (text: string) => {
    lines.push(`${keyword} ${text}`);
    keyword = 'And';
  };

  // ---- status ----
  const status = directives.expect;
  if (!status || /^2xx$/i.test(status)) {
    then('the response is successful');
  } else if (/^[1-5]xx$/i.test(status)) {
    const klass = Number(status.charAt(0));
    then(`the response status is between ${klass * 100} and ${klass * 100 + 99}`);
  } else if (status.includes(',')) {
    then(`the response status is one of ${quoted(status.split(',').join(', '))}`);
  } else {
    then(`the response status is ${status}`);
  }

  // ---- body fields ----
  for (const check of directives.expectJson) {
    if (check.present) {
      then(`the response field ${quoted(check.path)} exists`);
      continue;
    }
    const value = check.value;
    if (typeof value === 'string') then(`the response field ${quoted(check.path)} equals ${quoted(value)}`);
    else if (typeof value === 'number') then(`the response field ${quoted(check.path)} equals ${value}`);
    else if (typeof value === 'boolean') then(`the response field ${quoted(check.path)} is ${value}`);
    else if (value === null) {
      ctx.warn(
        `An expected JSON null at "${check.path}" cannot be expressed with the BDD response steps; that check was left out of the generated scenario`,
      );
    } else {
      const nested = nestedObject(check.path, value);
      if (!nested) {
        ctx.warn(
          `The expected value at "${check.path}" is an array or object under a path with an index: the BDD response steps cannot express it, so that check was left out of the generated scenario`,
        );
      } else {
        then('the response body matches JSON:');
        lines.push('  """', ...JSON.stringify(nested, null, 2).split('\n').map((l) => `  ${l}`), '  """');
      }
    }
  }
  // ---- headers ----
  for (const header of directives.expectHeader) {
    then(
      header.contains
        ? `the response header ${quoted(header.name)} contains ${quoted(header.value)}`
        : `the response header ${quoted(header.name)} is ${quoted(header.value)}`,
    );
  }
  for (const text of directives.expectBodyContains) then(`the response body contains ${quoted(text)}`);
  if (directives.maxMs !== undefined) then(`the response time is under ${directives.maxMs} ms`);
  if (directives.schema) then(`the response matches the JSON schema ${quoted(directives.schema)}`);
  return lines;
}

function titleOf(entry: CurlEntry): string {
  if (entry.directives.name) return entry.directives.name;
  // the title is written into the file, so a token in the path must not be in it
  const url = maskPathTokens(
    entry.parsed.url.replace(/^https?:\/\/[^/]+/i, '').replace(/\?.*$/, '') || '/',
  );
  return `${entry.parsed.method} ${url}`;
}

function indentLines(lines: string[], pad: string): string[] {
  return lines.flatMap((line) => line.split('\n').map((l) => (l === '' ? '' : `${pad}${l}`)));
}

/** Turns parsed curl commands into a Gherkin feature that uses the package's existing API step vocabulary. */
export function generateTests(entries: CurlEntry[], options: GenerateOptions): GeneratedTests {
  const ctx = new Context(options, options.params ?? []);
  const tag = options.tag ?? '@api';
  const keepHostAuto = options.keepHost === true;

  // Decide keepHost up front: more than one host in the commands means API_BASE_URL cannot stand for them all.
  const hosts = new Set<string>();
  for (const entry of entries) {
    const raw = entry.parsed.url;
    const origin = /^(https?:\/\/[^/?#]+)/i.exec(raw);
    if (origin) hosts.add((origin[1] as string).toLowerCase());
  }
  const keepHost = keepHostAuto || hosts.size > 1;
  if (hosts.size > 1 && !keepHostAuto)
    ctx.warn(
      `The commands call ${hosts.size} different hosts (${[...hosts].join(', ')}), so full URLs are kept instead of using API_BASE_URL`,
    );

  // Group: flows are consecutive entries sharing a flow name; everything else is its own scenario.
  type Unit = { flow?: string; entries: CurlEntry[] };
  const units: Unit[] = [];
  for (const entry of entries) {
    const flowName = options.singleFlow
      ? entry.flow ?? options.title ?? path.basename(options.source)
      : entry.flow;
    const last = units[units.length - 1];
    if (flowName !== undefined && last && last.flow === flowName) last.entries.push(entry);
    else units.push({ flow: flowName, entries: [entry] });
  }

  const body: string[] = [];
  const seenTitles = new Map<string, number>();
  units.forEach((unit) => {
    const tags = [
      ...new Set([tag, ...unit.entries.flatMap((e) => e.directives.tags)].filter(Boolean)),
    ];
    const skipReason = unit.entries.map((e) => e.directives.skip).find(Boolean);
    if (skipReason !== undefined) tags.push('@skip');
    const base = unit.flow !== undefined ? unit.flow : titleOf(unit.entries[0] as CurlEntry);
    const count = (seenTitles.get(base) ?? 0) + 1;
    seenTitles.set(base, count);
    // Playwright refuses two tests with the same title in one file: a repeat gets its line number.
    const title =
      count === 1 ? base : `${base} (line ${(unit.entries[0] as CurlEntry).line})`;

    ctx.saved = new Set(
      unit.flow !== undefined ? unit.entries.flatMap((e) => e.directives.save.map((s) => s.variable)) : [],
    );
    // saved values are only known once earlier steps have run; start empty and add as each save is emitted
    const declaredSaved = ctx.saved;
    ctx.saved = new Set();

    const lines: string[] = [];
    const isFlow = unit.flow !== undefined;
    unit.entries.forEach((entry) => {
      ctx.inlineSecrets = entry.directives.inlineSecrets === true;
      const request = buildRequest(ctx, entry.parsed, keepHost);
      lines.push(...request.givens, ...request.send, ...assertions(ctx, entry.directives));
      for (const save of entry.directives.save) {
        if (!isFlow) {
          ctx.warn(
            `"# save: ${save.variable}" above the command on line ${entry.line} was ignored: values are only carried between commands inside a "# flow:"`,
          );
          continue;
        }
        lines.push(`And I remember the response field ${quoted(save.path)} as ${quoted(save.variable)}`);
        ctx.saved.add(save.variable);
      }
      for (const warning of entry.parsed.warnings) ctx.warn(`line ${entry.line}: ${warning}`);
    });
    void declaredSaved;

    const first = unit.entries[0] as CurlEntry;
    body.push(
      `# curl ${isFlow ? `commands from line ${first.line}` : `command on line ${first.line}`}${skipReason ? ` - skipped: ${skipReason.replace(/\n/g, ' ')}` : ''}`,
    );
    if (tags.length > 0) body.push(tags.join(' '));
    body.push(`Scenario: ${title}`);
    body.push(...indentLines(lines, '  '));
    body.push('');
  });

  // placeholders produced inside XML bodies (envifyXml) register here too
  for (const match of body.join('\n').matchAll(/\{\{env:([A-Z][A-Z0-9_]*)/g))
    ctx.envVars.add(match[1] as string);

  const title = options.title ?? path.basename(options.source).replace(/\.[^.]+$/, '');
  const header = [
    `# Generated by api-curl-to-playwright from ${options.source}.`,
    '# Edit freely - or keep the curl file as the source of truth and regenerate to a new file.',
    ...(ctx.envVars.size > 0
      ? [
          `# Values recognised as secrets are read from the environment, not written into this file; set (e.g. in .env.<ENV>.local): ${[...ctx.envVars].sort().join(', ')}`,
          '# Anything the converter did not recognise as a secret is written as it was in the curl command: review this file before committing it.',
        ]
      : []),
  ];
  const origins = [...ctx.origins].sort();
  if (!keepHost && origins.length > 0)
    header.push(
      `# Requests go to API_BASE_URL - set it to ${origins[0]} to call what the curl file called.`,
    );

  const code = [
    ...header,
    `Feature: ${title}`,
    '',
    ...indentLines(body, '  ').slice(0, -1),
    '',
  ].join('\n');

  return {
    code,
    tests: units.length,
    envVars: [...ctx.envVars].sort(),
    origins,
    warnings: [...new Set(ctx.warnings)],
  };
}
