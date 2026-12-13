import { label, manifestError } from './diagnostic.js';
import { parseJSON, V1_MAX_DEPTH } from './json.js';
import type { RequestBuildResult, RequestDefinition } from './index.js';

type Obj = Record<string, unknown>;
export type Environment = Readonly<Record<string, string | undefined>>;
export const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
const placeholder = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const unpairedSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function isObject(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function safeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

export function requireValue(valid: unknown, reason?: string): asserts valid {
  if (!valid) throw manifestError(reason);
}

function names(list: string[]): string {
  return list.slice(0, 5).map(label).join(', ') + (list.length > 5 ? ', ...' : '');
}

export function keys(value: unknown, required: string[], optional: string[] = []): asserts value is Obj {
  if (!isObject(value)) throw manifestError('expected an object');
  const missing = required.filter(k => !Object.hasOwn(value, k));
  const unexpected = Object.keys(value).filter(k => !required.includes(k) && !optional.includes(k));
  if (missing.length || unexpected.length) {
    throw manifestError([
      missing.length ? 'missing ' + names(missing) : '',
      unexpected.length ? 'unexpected ' + names(unexpected) : ''
    ].filter(Boolean).join('; '));
  }
}

/** Count code points without allocating a second copy of a potentially large string. */
export function withinLength(value: string, min: number, max: number): boolean {
  let length = 0;
  for (const _ of value) if (++length > max) return false;
  return length >= min;
}

function inputRule(rule: unknown): (value: unknown) => boolean {
  requireValue(isObject(rule));
  if (rule.type === 'string') {
    keys(rule, ['type', 'minLength', 'maxLength']);
    const { minLength, maxLength } = rule;
    requireValue(safeInteger(minLength) && safeInteger(maxLength) && minLength >= 0 && minLength <= maxLength);
    return value => typeof value === 'string' && !unpairedSurrogate.test(value) &&
      withinLength(value, minLength, maxLength);
  }
  keys(rule, ['type', 'minimum', 'maximum']);
  const { minimum, maximum } = rule;
  requireValue(rule.type === 'integer' && safeInteger(minimum) && safeInteger(maximum) && minimum <= maximum);
  return value => safeInteger(value) && value >= minimum && value <= maximum;
}

export function compileInput(schema: unknown, v1: boolean) {
  keys(schema, ['type', 'properties', 'required', 'additionalProperties']);
  const { properties, required } = schema;
  requireValue(schema.type === 'object' && schema.additionalProperties === false &&
    isObject(properties) && Array.isArray(required));
  const rules = new Map<string, (value: unknown) => boolean>();
  for (const [name, rule] of Object.entries(properties)) {
    requireValue(identifier.test(name));
    rules.set(name, inputRule(rule));
  }
  const mandatory = new Set<string>();
  for (const name of required) {
    requireValue(typeof name === 'string' && rules.has(name) && !mandatory.has(name));
    mandatory.add(name);
  }
  requireValue(v1 || mandatory.size === rules.size);
  function parseInput(inputJSON: string): Obj | undefined {
    let args: unknown;
    try { args = parseJSON(inputJSON, v1 ? V1_MAX_DEPTH : undefined); } catch { return; }
    if (!isObject(args)) return;
    for (const name of mandatory) if (!Object.hasOwn(args, name)) return;
    for (const [name, value] of Object.entries(args)) if (!rules.get(name)?.(value)) return;
    return args;
  }
  return { schema, rules, mandatory, parseInput };
}

const pchar = "(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})";
const staticSegment = new RegExp('^' + pchar + '*$');
const staticQuery = new RegExp('^(?:' + pchar + '|[/?])*$');

function parseURL(url: unknown) {
  // Preserve every static byte, including repeated slashes and a bare '?'.
  requireValue(typeof url === 'string' && !/[^\x21-\x7e]/.test(url), 'url must be printable ASCII without spaces');
  const raw = /^https:\/\/([^/]+)(\/[^?]*)(\?.*)?$/.exec(url);
  requireValue(raw, 'url must be an absolute https URL with a path');
  const host = raw[1]!;
  const labels = host.split('.');
  requireValue(host.length <= 253 && labels.length >= 2 &&
    labels.every(label => !label.startsWith('xn--')) &&
    labels.slice(0, -1).every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    /^[a-z]{2,63}$/.test(labels.at(-1)!), 'host must be a lowercase DNS name with no port, IP address or punycode');
  const suffix = raw[3] ?? '';
  requireValue(staticQuery.test(suffix.slice(1)), 'static query contains characters outside the allowed set');

  const pathArgs = new Set<string>();
  const segments = raw[2]!.split('/');
  for (const segment of segments) {
    const match = placeholder.exec(segment);
    if (match) {
      pathArgs.add(match[1]!);
    } else {
      const dots = segment.replace(/%2e/gi, '.');
      requireValue(dots !== '.' && dots !== '..' && staticSegment.test(segment), 'path segment is not a placeholder or safe literal');
    }
  }
  return { host, segments, pathArgs, suffix };
}

function queryParameters(query: unknown) {
  requireValue(isObject(query));
  return Object.keys(query).sort().map(key => {
    const value = query[key];
    requireValue(identifier.test(key) && typeof value === 'string');
    const match = placeholder.exec(value);
    requireValue(match);
    return { key, name: match[1]! };
  });
}

function credential(request: Obj, env: Environment, field: string): string | undefined {
  if (!Object.hasOwn(request, field)) return;
  const key = request[field];
  requireValue(typeof key === 'string' && identifier.test(key) && Object.hasOwn(env, key), field + ' names an environment variable that is not set');
  const token = env[key];
  requireValue(typeof token === 'string' && /^[A-Za-z0-9._~+\/-]+=*$/.test(token), field + ' value has characters outside the token set');
  return token;
}

function encode(value: unknown): string {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g,
    char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}

export function compileRequest(input: ReturnType<typeof compileInput>, request: unknown, env: Environment, v1: boolean, advanced = false) {
  const { schema, rules, mandatory, parseInput } = input;
  keys(request, ['method', 'url'], advanced ? ['bearerTokenEnv', 'apiKeyEnv', 'query', 'pagination'] :
    v1 ? ['bearerTokenEnv', 'query'] : ['bearerTokenEnv']);
  requireValue(request.method === 'GET', 'method must be GET');
  const { host, segments, pathArgs, suffix } = parseURL(request.url);
  const query = Object.hasOwn(request, 'query') ? queryParameters(request.query) : [];
  requireValue(!suffix || query.length === 0, 'use either a static query in url or a query binding, not both');
  for (const name of pathArgs) requireValue(mandatory.has(name), 'every url placeholder must be a required input');
  const used = new Set(pathArgs);
  for (const { name } of query) {
    requireValue(rules.has(name), 'query binding names an input that is not declared');
    used.add(name);
  }
  requireValue(used.size === rules.size, 'every input must be used by the url or a query binding');
  const bearer = credential(request, env, 'bearerTokenEnv');
  const apiKey = credential(request, env, 'apiKeyEnv');
  requireValue(!bearer || !apiKey, 'use bearerTokenEnv or apiKeyEnv, not both');
  let pagination: {pageKey:string; hasMore:string; maxPages:number; cursor?:string} | undefined;
  if (Object.hasOwn(request,'pagination')) {
    const config = request.pagination;
    keys(config,['pageKey','hasMore','maxPages'],['cursor']);
    const {pageKey, hasMore, maxPages, cursor} = config;
    requireValue(!suffix && typeof pageKey === 'string' && identifier.test(pageKey) &&
      !query.some(binding => binding.key === pageKey));
    requireValue(typeof hasMore === 'string' && hasMore.startsWith('/') && !/~(?![01])/.test(hasMore));
    requireValue(safeInteger(maxPages) && maxPages >= 1 && maxPages <= 10, 'pagination.maxPages must be 1 to 10');
    if (cursor !== undefined) {
      requireValue(typeof cursor === 'string' && cursor.startsWith('/') && !/~(?![01])/.test(cursor) && cursor !== hasMore,
        'pagination.cursor must be a JSON Pointer that differs from pagination.hasMore');
    }
    pagination = cursor === undefined ? {pageKey, hasMore, maxPages} : {pageKey, hasMore, maxPages, cursor};
  }

  function validatedInput(inputJSON: string): Obj | undefined {
    const args = parseInput(inputJSON);
    if (!args) return;
    for (const name of pathArgs) if (args[name] === '.' || args[name] === '..') return;
    return args;
  }

  return {
    schema, pagination,
    validInput: (inputJSON: string) => validatedInput(inputJSON) !== undefined,
    buildRequest(inputJSON: string, page = 1, cursor?: string): RequestBuildResult {
      const args = validatedInput(inputJSON);
      if (!args) return { error: 'INVALID_INPUT' };
      const path = segments.map(segment => segment.startsWith('{')
        ? encode(args[segment.slice(1, -1)]) : segment).join('/');
      const params: string[] = [];
      for (const { key, name } of query) {
        if (Object.hasOwn(args, name)) params.push(key + '=' + encode(args[name]));
      }
      if (pagination?.cursor === undefined) {
        if (pagination) params.push(pagination.pageKey + '=' + page);
      } else if (page > 1) {
        // A continuation always carries the cursor the previous response supplied.
        if (cursor === undefined) return { error: 'INVALID_INPUT' };
        params.push(pagination.pageKey + '=' + encode(cursor));
      }
      const url = 'https://' + host + path + (params.length ? '?' + params.join('&') : suffix);
      const headers: RequestDefinition['headers'] = { Accept: 'application/json' };
      if (bearer !== undefined) headers.Authorization = 'Bearer ' + bearer;
      if (apiKey !== undefined) headers['X-API-Key'] = apiKey;
      return { method: 'GET', url, headers };
    }
  };
}
