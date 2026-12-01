import { parseJSON } from './json.js';
type Obj = Record<string, unknown>;
type Scalar = string | number | boolean | null;
export type ErrorCode = 'UPSTREAM_ERROR' | 'INVALID_INPUT' | 'INVALID_RESPONSE' | 'VIEW_MISMATCH' | 'OUTPUT_TOO_LARGE';
export interface CoreResult { resultType: 'complete'; isError: boolean; content: [{type: 'text'; text: string}] }
export interface RequestDefinition {
  method: 'GET';
  url: string;
  headers: { Accept: 'application/json'; Authorization?: string };
}
export type RequestBuildResult = RequestDefinition | { error: 'INVALID_INPUT' };
export interface ToolDescriptor { name: string; description: string; inputSchema: Record<string, unknown> }
export interface OfflineCore {
  describeTool(): ToolDescriptor;
  execute(inputJSON: string, responseJSON: string): CoreResult;
  buildRequest(inputJSON: string): RequestBuildResult;
}
const object = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v: Obj, k: string) => Object.hasOwn(v, k);
const unpairedSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const argumentName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const controls = /[\u0000-\u001f\u007f-\u009f]/;
function requireValue(ok: unknown): asserts ok { if (!ok) throw new Error('INVALID_MANIFEST'); }
function keys(v: unknown, required: string[], optional: string[] = []): asserts v is Obj {
  requireValue(object(v) && required.every(k => own(v, k)) && Object.keys(v).every(k => [...required, ...optional].includes(k)));
}
function pointer(p: unknown): string[] {
  requireValue(typeof p === 'string' && p.startsWith('/') && !/~(?![01])/.test(p));
  return p.slice(1).split('/').map(k => k.replace(/~1/g, '/').replace(/~0/g, '~'));
}
function result(text: string, isError = false): CoreResult { return {resultType:'complete', isError, content:[{type:'text', text}]}; }
const error = (code: ErrorCode) => result(JSON.stringify({error:code}), true);
/** Loads JSON text, snapshots policy, validates explicit environment; never reads process.env. */
export function loadManifest(text: string, env: Readonly<Record<string, string | undefined>> = {}): OfflineCore {
  try { return load(text, env); } catch { throw new Error('INVALID_MANIFEST'); }
}
function load(text: string, env: Readonly<Record<string, string | undefined>>): OfflineCore {
  const m = parseJSON(text);
  keys(m, ['facetVersion','name','description','inputSchema','request','view']);
  requireValue(m.facetVersion === '0.1' && typeof m.name === 'string' && m.name.length > 0 && typeof m.description === 'string');
  requireValue(/^[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,126}[A-Za-z0-9_])?$/.test(m.name) &&
    !/[^A-Za-z0-9_.-]/.test(m.name) && !Object.hasOwn(Object.prototype, m.name));
  const s = m.inputSchema;
  keys(s, ['type','properties','required','additionalProperties']);
  requireValue(s.type === 'object' && s.additionalProperties === false && object(s.properties) && Array.isArray(s.required));
  const properties = s.properties;
  const names = Object.keys(properties);
  requireValue(names.every(name => argumentName.test(name)));
  requireValue(s.required.length === names.length && new Set(s.required).size === names.length && names.every(k => s.required instanceof Array && s.required.includes(k)));
  for (const rule of Object.values(properties)) {
    requireValue(object(rule));
    const str = rule.type === 'string';
    keys(rule, str ? ['type','minLength','maxLength'] : ['type','minimum','maximum']);
    requireValue(str || rule.type === 'integer');
    const lo = rule[str ? 'minLength' : 'minimum'];
    const hi = rule[str ? 'maxLength' : 'maximum'];
    requireValue(typeof lo === 'number' && typeof hi === 'number' && Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && lo <= hi && (!str || lo >= 0));
  }
  const r = m.request;
  keys(r, ['method','url'], ['bearerTokenEnv']);
  requireValue(r.method === 'GET' && typeof r.url === 'string' && !controls.test(r.url));
  // SPEC §3.4: explicit ASCII grammar; never normalize manifest URL text.
  const raw = /^https:\/\/([^/]+)(\/[^?]*)(\?.*)?$/.exec(r.url);
  requireValue(raw && !/[^\x21-\x7e]/.test(r.url));
  const host = raw[1]!;
  const labels = host.split('.');
  requireValue(host.length <= 253 && labels.length >= 2 &&
    labels.every(label => !label.startsWith('xn--')) &&
    labels.slice(0,-1).every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    /^[a-z]{2,63}$/.test(labels.at(-1)!));
  const pchar = "(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})";
  const staticSegment = new RegExp('^' + pchar + '*$');
  const query = new RegExp('^(?:' + pchar + '|[/?])*$');
  requireValue(query.test((raw[3] ?? '').slice(1)));
  const rawPath = raw[2]!;
  const original = rawPath.split('/');
  for (const segment of rawPath.split('/')) {
    const dots = segment.replace(/%2e/gi, '.');
    requireValue(dots !== '.' && dots !== '..');
    requireValue(staticSegment.test(segment) || /^\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(segment));
  }
  const used: string[] = [];
  for (const segment of rawPath.split('/')) {
    if (/[{}]/.test(segment)) {
      requireValue(/^\{[^{}]+\}$/.test(segment));
      const name = segment.slice(1,-1);
      requireValue(argumentName.test(name));
      used.push(name);
    }
  }
  requireValue(used.every(k => names.includes(k)) && names.every(k => used.includes(k)));
  let bearerToken: string | undefined;
  if (own(r,'bearerTokenEnv')) {
    requireValue(typeof r.bearerTokenEnv === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(r.bearerTokenEnv));
    const token = Object.hasOwn(env,r.bearerTokenEnv) ? env[r.bearerTokenEnv] : undefined;
    requireValue(typeof token === 'string' && token.length > 0 && !controls.test(token) && /^[A-Za-z0-9._~+\/-]+=*$/.test(token));
    bearerToken = token;
  }
  const v = m.view;
  keys(v, ['fields','maxBytes']);
  requireValue(object(v.fields) && typeof v.maxBytes === 'number' && Number.isSafeInteger(v.maxBytes) && v.maxBytes >= 256);
  requireValue(Object.keys(v.fields).every(name => argumentName.test(name) && !/[^A-Za-z0-9_]/.test(name)));
  const budget = v.maxBytes;
  const fields = Object.keys(v.fields).sort().map(k => [k,pointer((v.fields as Obj)[k])] as const);
  // Both public operations share this single validation boundary.
  function validatedInput(inputJSON: string): Obj | null {
    try {
      const input = parseJSON(inputJSON);
      if (!object(input) || Object.keys(input).length !== names.length || !names.every(k => own(input,k))) return null;
      for (const k of names) {
        const rule = properties[k] as Obj, value = input[k];
        if (rule.type === 'string') {
          if (typeof value !== 'string' || unpairedSurrogate.test(value) || [...value].length < (rule.minLength as number) || [...value].length > (rule.maxLength as number) || value === '.' || value === '..') return null;
        } else if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (rule.minimum as number) || value > (rule.maximum as number)) return null;
      }
      return input;
    } catch { return null; }
  }
  const authority = raw[1]!;
  const suffix = r.url.slice('https://'.length + authority.length + rawPath.length);
  const descriptor: ToolDescriptor = {name: m.name, description: m.description, inputSchema: s};
  return Object.freeze({
    describeTool(): ToolDescriptor { return structuredClone(descriptor); },
    buildRequest(inputJSON: string): RequestBuildResult {
      const input = validatedInput(inputJSON);
      if (!input) return {error:'INVALID_INPUT'};
      const path = original.map(segment => {
        if (!segment.startsWith('{')) return segment;
        const value = input[segment.slice(1,-1)] as string | number;
        return encodeURIComponent(String(value)).replace(/[!'()*]/g,
          char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
      }).join('/');
      const headers: RequestDefinition['headers'] = {Accept:'application/json'};
      if (bearerToken !== undefined) headers.Authorization = 'Bearer ' + bearerToken;
      return {method:'GET', url:'https://' + authority + path + suffix, headers};
    },
    execute(inputJSON: string, responseJSON: string): CoreResult {
      if (!validatedInput(inputJSON)) return error('INVALID_INPUT');
    let raw: unknown;
    try { raw = parseJSON(responseJSON); if (!object(raw)) return error('INVALID_RESPONSE'); } catch { return error('INVALID_RESPONSE'); }
    const out: Record<string, Scalar> = Object.create(null) as Record<string, Scalar>;
    for (const [name, path] of fields) {
      let value: unknown = raw;
      for (const member of path) {
        if (!object(value) || !own(value,member)) return error('VIEW_MISMATCH');
        value = value[member];
      }
      if (value !== null && !['string','number','boolean'].includes(typeof value)) return error('VIEW_MISMATCH');
      if (typeof value === 'number' && !Number.isSafeInteger(value)) return error('VIEW_MISMATCH');
      out[name] = value as Scalar;
    }
    // ASCII identifiers exclude index keys; safe integers need no general float formatting.
    const text = JSON.stringify(out);
    return Buffer.byteLength(text,'utf8') <= budget ? result(text) : error('OUTPUT_TOO_LARGE');
  }});
}

/** Minimal fetch-compatible boundary; no default transport or ambient network access. */
export type FetchTransport = (
  url: string,
  init: { method: 'GET'; headers: RequestDefinition['headers']; redirect: 'error' }
) => Promise<{ status: number; redirected?: boolean; text(): Promise<string> }>;

export async function executeHTTP(
  core: OfflineCore, inputJSON: string, transport: FetchTransport
): Promise<CoreResult> {
  const request = core.buildRequest(inputJSON);
  if ('error' in request) return error('INVALID_INPUT');
  let body: string;
  try {
    const response = await transport(request.url, {
      method: request.method, headers: request.headers, redirect: 'error'
    });
    const status = response.status;
    if (!Number.isInteger(status) || status < 200 || status >= 300) return error('UPSTREAM_ERROR');
    const redirected = response.redirected;
    if (redirected !== undefined && redirected !== false) return error('UPSTREAM_ERROR');
    body = await response.text();
    if (typeof body !== 'string') return error('UPSTREAM_ERROR');
  } catch {
    return error('UPSTREAM_ERROR');
  }
  return core.execute(inputJSON, body);
}
