import { carryDetail, within } from './diagnostic.js';
import { parseJSON, V1_MAX_DEPTH } from './json.js';
import type { Limits } from './options.js';
import { readHTTP, MAX_BODY_BYTES, HTTP_TIMEOUT_MS } from './limits.js';
import { compileInput, compileRequest, isObject, keys, requireValue, type Environment } from './policy.js';
import { compileView, pointer, select } from './projection.js';

export type ErrorCode =
  | 'UPSTREAM_ERROR' | 'INVALID_INPUT' | 'INVALID_RESPONSE'
  | 'VIEW_MISMATCH' | 'OUTPUT_TOO_LARGE' | 'BUSY';
export interface CoreResult {
  resultType: 'complete';
  isError: boolean;
  structuredContent?: Record<string, unknown>;
  content: [{ type: 'text'; text: string }];
}
export interface RequestDefinition {
  method: 'GET';
  url: string;
  headers: { Accept: 'application/json'; Authorization?: string; 'X-API-Key'?: string };
}
export type RequestBuildResult = RequestDefinition | { error: 'INVALID_INPUT' };
export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
export interface OfflineCore {
  describeTool(): ToolDescriptor;
  execute(inputJSON: string, responseJSON: string): CoreResult;
  buildRequest(inputJSON: string): RequestBuildResult;
}

function result(text: string, isError = false): CoreResult {
  return { resultType: 'complete', isError, content: [{ type: 'text', text }] };
}

export function error(code: ErrorCode): CoreResult {
  return result(JSON.stringify({ error: code }), true);
}

const toolName = /^[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,126}[A-Za-z0-9_])?$/;
const reserved = new Set([
  'constructor', '__defineGetter__', '__defineSetter__', 'hasOwnProperty',
  '__lookupGetter__', '__lookupSetter__', 'isPrototypeOf', 'propertyIsEnumerable',
  'toString', 'valueOf', '__proto__', 'toLocaleString'
]);

export function validToolName(name: unknown): name is string {
  return typeof name === 'string' && toolName.test(name) && !reserved.has(name);
}

export interface LoadedCore extends OfflineCore {
  /** Supply complete raw responses in order, preserving exact numeric tokens. */
  executePages(inputJSON: string, responses: readonly string[]): CoreResult;
}

/** Count both approved content copies, independent of SDK framing. */
export function contentBytes(value: CoreResult): number {
  return Buffer.byteLength(value.content[0].text) +
    (value.structuredContent ? Buffer.byteLength(JSON.stringify(value.structuredContent)) : 0);
}

interface PageReader {
  read(body:string): CoreResult | undefined;
  /** The cursor the latest page asked the next request to carry. */
  cursor(): string | undefined;
}
interface PagePlan {
  start(): PageReader;
  request(input:string, page:number, cursor?:string): RequestBuildResult;
}
const cursorToken = /^[A-Za-z0-9._~+\/=:-]{1,256}$/;
// Only compiled policies can request more work. Page numbers and credentials
// are internal to the adapter and never become MCP arguments or descriptors.
const plans = new WeakMap<OfflineCore, PagePlan>();

function compileTool(tool: unknown, env: Environment, v1: boolean, names: Set<string>, advanced:boolean): LoadedCore {
  keys(tool, ['name', 'description', 'inputSchema', 'request', 'view']);
  const { name, description } = tool;
  requireValue(validToolName(name) && !names.has(name), 'name must be a unique tool name');
  requireValue(typeof description === 'string', 'description must be a string');
  names.add(name);

  const input = within('.inputSchema', () => compileInput(tool.inputSchema, v1));
  const request = within('.request', () => compileRequest(input, tool.request, env, v1, advanced));
  const project = within('.view', () => compileView(tool.view, v1, advanced));
  const descriptor = { name, description, inputSchema: request.schema };
  const {pagination} = request;
  const view = tool.view as {maxBytes:number; structured?:boolean; list?:{pointer:string;maxItems:number}};
  if (pagination) requireValue(view.list && view.list.pointer !== '' && view.list.pointer !== pagination.hasMore,
    'pagination needs a non-root view.list that differs from pagination.hasMore');
  const morePath = pagination && pointer(pagination.hasMore);
  const listPath = pagination && pointer(view.list!.pointer);
  const cursorPath = pagination?.cursor === undefined ? undefined : pointer(pagination.cursor);
  if (pagination?.cursor !== undefined) {
    requireValue(pagination.cursor !== view.list!.pointer, 'pagination.cursor must differ from view.list.pointer');
  }

  function finish(text:string): CoreResult {
    const output = result(text);
    if (advanced && view.structured === true) {
      // Reparse only approved text. The upstream object never crosses this boundary.
      const value = JSON.parse(text);
      output.structuredContent = view.list ? {items:value} : value;
      if (contentBytes(output) > view.maxBytes) return error('OUTPUT_TOO_LARGE');
    }
    return output;
  }

  function start():PageReader {
    let page = 0;
    // Accumulate only projected page interiors. Every compact array has a
    // two-byte frame. Never concatenate the raw responses or re-encode decimals.
    const parts: string[] = [];
    let count = 0, size = 2;
    let next: string | undefined;
    const read = (body:string): CoreResult | undefined => {
      let more: unknown = false;
      if (pagination && morePath && listPath) {
        let raw: unknown;
        try { raw = parseJSON(body,V1_MAX_DEPTH); }
        catch { return error('INVALID_RESPONSE'); }
        more = select(raw,morePath);
        const rows = select(raw,listPath);
        if (typeof more !== 'boolean' || !Array.isArray(rows)) return error('VIEW_MISMATCH');
        count += rows.length;
        page++;
        if (count > view.list!.maxItems || (more && page >= pagination.maxPages)) return error('VIEW_MISMATCH');
        if (cursorPath && more) {
          const token = select(raw,cursorPath);
          if (typeof token !== 'string' || !cursorToken.test(token)) return error('VIEW_MISMATCH');
          next = token;
        }
      }
      const text = project(body);
      if (typeof text !== 'string') return error(text.error);
      if (!pagination) return finish(text);
      if (text !== '[]') {
        size += Buffer.byteLength(text) - 2 + (parts.length ? 1 : 0);
        parts.push(text.slice(1,-1));
      }
      const cost = view.structured ? size * 2 + Buffer.byteLength('{"items":}') : size;
      if (cost > view.maxBytes) return error('OUTPUT_TOO_LARGE');
      if (!more) return finish('[' + parts.join(',') + ']');
      // Only an explicit true with capacity for another page can continue.
      return undefined;
    };
    return {read, cursor: () => next};
  }

  function executePages(input:string, responses:readonly string[]):CoreResult {
    if (!request.validInput(input)) return error('INVALID_INPUT');
    if (!Array.isArray(responses)) return error('VIEW_MISMATCH');
    const reader = start();
    for (let i = 0; i < responses.length; i++) {
      const outcome = reader.read(responses[i]!);
      if (outcome) return outcome.isError || i === responses.length - 1 ? outcome : error('VIEW_MISMATCH');
    }
    return error('VIEW_MISMATCH');
  }

  const core = Object.freeze({
    describeTool: () => structuredClone(descriptor),
    buildRequest: (input:string) => request.buildRequest(input),
    execute: (input:string, response:string) => executePages(input,[response]),
    executePages
  });
  if (pagination) plans.set(core, {start, request:request.buildRequest});
  return core;
}

function load(text: string, env: Environment, allowBundle: boolean): LoadedCore[] {
  try {
    // All closed manifest grammars fit well within this bound.
    const manifest = parseJSON(text, V1_MAX_DEPTH);
    requireValue(isObject(manifest) && Object.hasOwn(manifest, 'facetVersion'), 'facetVersion is required');
    const { facetVersion, ...rest } = manifest;
    const advanced = facetVersion === '1.1';
    const v1 = advanced || facetVersion === '1.0';
    requireValue(v1 || facetVersion === '0.1', 'facetVersion must be 0.1, 1.0 or 1.1');
    const names = new Set<string>();
    if (Object.hasOwn(rest, 'tools')) {
      requireValue(v1 && allowBundle, 'tools bundles need facetVersion 1.0 or 1.1');
      keys(rest, ['tools']);
      const { tools } = rest;
      requireValue(Array.isArray(tools) && tools.length >= 1 && tools.length <= 64, 'tools must hold 1 to 64 entries');
      return tools.map((tool, i) => within('tools[' + i + ']', () => compileTool(tool, env, v1, names, advanced)));
    }
    return [compileTool(rest, env, v1, names, advanced)];
  } catch (cause) {
    throw carryDetail(new Error('INVALID_MANIFEST'), cause);
  }
}

/** Load a single-tool manifest, with credentials only from the supplied map. */
export function loadManifest(text: string, env: Environment = {}): LoadedCore {
  return load(text, env, false)[0]!;
}

/** Validate a single tool or a complete v1 bundle before returning any tools. */
export function loadTools(text: string, env: Environment = {}): LoadedCore[] {
  return load(text, env, true);
}

/** Minimal fetch-compatible boundary with no default transport or ambient network access. */
export type FetchTransport = (
  url: string,
  init: {
    method: 'GET';
    headers: RequestDefinition['headers'];
    redirect: 'error';
    signal?: AbortSignal;
    maxResponseBytes?: number;
    timeoutMs?: number;
  }
) => Promise<{
  status: number;
  /** Streamed bytes after decompression, before text decoding, when known. */
  readonly bodyBytes?: number;
  redirected?: boolean;
  text(): Promise<string>;
  cancel?(): void | Promise<void>;
}>;

export async function executeHTTP(
  core: OfflineCore, inputJSON: string, transport: FetchTransport, signal?: AbortSignal, limits?:Limits
): Promise<CoreResult> {
  const request = core.buildRequest(inputJSON);
  if ('error' in request) return error('INVALID_INPUT');
  const plan = plans.get(core);
  if (!plan) {
    let body: string;
    try { body = await readHTTP(request, transport, signal, limits); }
    catch { return error('UPSTREAM_ERROR'); }
    return core.execute(inputJSON, body);
  }
  const remaining = {
    deadline: performance.now() + Math.min(limits?.timeoutMs ?? HTTP_TIMEOUT_MS, HTTP_TIMEOUT_MS),
    bytes: Math.min(limits?.maxResponseBytes ?? MAX_BODY_BYTES, MAX_BODY_BYTES)
  };
  const reader = plan.start();
  for (let page = 1; ; page++) {
    const next = page === 1 ? request : plan.request(inputJSON,page,reader.cursor());
    if ('error' in next) return error('INVALID_INPUT');
    let body: string;
    try { body = await readHTTP(next,transport,signal,limits,remaining); }
    catch { return error('UPSTREAM_ERROR'); }
    const outcome = reader.read(body);
    if (signal?.aborted || performance.now() >= remaining.deadline) return error('UPSTREAM_ERROR');
    if (outcome) return outcome;
  }
}
