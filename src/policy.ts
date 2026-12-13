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

export function requireValue(valid: unknown): asserts valid {
  if (!valid) throw new Error('INVALID_MANIFEST');
}

export function keys(value: unknown, required: string[], optional: string[] = []): asserts value is Obj {
  requireValue(isObject(value) && required.every(k => Object.hasOwn(value, k)) &&
    Object.keys(value).every(k => required.includes(k) || optional.includes(k)));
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
  requireValue(typeof url === 'string' && !/[^\x21-\x7e]/.test(url));
  const raw = /^https:\/\/([^/]+)(\/[^?]*)(\?.*)?$/.exec(url);
  requireValue(raw);
  const host = raw[1]!;
  const labels = host.split('.');
  requireValue(host.length <= 253 && labels.length >= 2 &&
    labels.every(label => !label.startsWith('xn--')) &&
    labels.slice(0, -1).every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    /^[a-z]{2,63}$/.test(labels.at(-1)!));
  const suffix = raw[3] ?? '';
  requireValue(staticQuery.test(suffix.slice(1)));

  const pathArgs = new Set<string>();
  const segments = raw[2]!.split('/');
  for (const segment of segments) {
    const match = placeholder.exec(segment);
    if (match) {
      pathArgs.add(match[1]!);
    } else {
      const dots = segment.replace(/%2e/gi, '.');
      requireValue(dots !== '.' && dots !== '..' && staticSegment.test(segment));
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
  requireValue(typeof key === 'string' && identifier.test(key) && Object.hasOwn(env, key));
  const token = env[key];
  requireValue(typeof token === 'string' && /^[A-Za-z0-9._~+\/-]+=*$/.test(token));
  return token;
}

function encode(value: unknown): string {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g,
    char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}

export function compileRequest(input: unknown, request: unknown, env: Environment, v1: boolean, advanced = false) {
  const { schema, rules, mandatory, parseInput } = compileInput(input, v1);
  keys(request, ['method', 'url'], advanced ? ['bearerTokenEnv', 'apiKeyEnv', 'query', 'pagination'] :
    v1 ? ['bearerTokenEnv', 'query'] : ['bearerTokenEnv']);
  requireValue(request.method === 'GET');
  const { host, segments, pathArgs, suffix } = parseURL(request.url);
  const query = Object.hasOwn(request, 'query') ? queryParameters(request.query) : [];
  requireValue(!suffix || query.length === 0);
  for (const name of pathArgs) requireValue(mandatory.has(name));
  const used = new Set(pathArgs);
  for (const { name } of query) {
    requireValue(rules.has(name));
    used.add(name);
  }
  requireValue(used.size === rules.size);
  const bearer = credential(request, env, 'bearerTokenEnv');
  const apiKey = credential(request, env, 'apiKeyEnv');
  requireValue(!bearer || !apiKey);
  let pagination: {pageKey:string; hasMore:string; maxPages:number} | undefined;
  if (Object.hasOwn(request,'pagination')) {
    const config = request.pagination;
    keys(config,['pageKey','hasMore','maxPages']);
    const {pageKey, hasMore, maxPages} = config;
    requireValue(!suffix && typeof pageKey === 'string' && identifier.test(pageKey) &&
      !query.some(binding => binding.key === pageKey));
    requireValue(typeof hasMore === 'string' && hasMore.startsWith('/') && !/~(?![01])/.test(hasMore));
    requireValue(safeInteger(maxPages) && maxPages >= 1 && maxPages <= 10);
    pagination = {pageKey, hasMore, maxPages};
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
    buildRequest(inputJSON: string, page = 1): RequestBuildResult {
      const args = validatedInput(inputJSON);
      if (!args) return { error: 'INVALID_INPUT' };
      const path = segments.map(segment => segment.startsWith('{')
        ? encode(args[segment.slice(1, -1)]) : segment).join('/');
      const params: string[] = [];
      for (const { key, name } of query) {
        if (Object.hasOwn(args, name)) params.push(key + '=' + encode(args[name]));
      }
      if (pagination) params.push(pagination.pageKey + '=' + page);
      const url = 'https://' + host + path + (params.length ? '?' + params.join('&') : suffix);
      const headers: RequestDefinition['headers'] = { Accept: 'application/json' };
      if (bearer !== undefined) headers.Authorization = 'Bearer ' + bearer;
      if (apiKey !== undefined) headers['X-API-Key'] = apiKey;
      return { method: 'GET', url, headers };
    }
  };
}
