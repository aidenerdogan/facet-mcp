import { parseJSON, V1_MAX_DEPTH } from './json.js';
import type { Limits } from './options.js';
import { readHTTP } from './limits.js';
import { compileRequest, isObject, keys, requireValue, type Environment } from './policy.js';
import { compileView } from './projection.js';

export type ErrorCode =
  | 'UPSTREAM_ERROR' | 'INVALID_INPUT' | 'INVALID_RESPONSE'
  | 'VIEW_MISMATCH' | 'OUTPUT_TOO_LARGE' | 'BUSY';
export interface CoreResult {
  resultType: 'complete';
  isError: boolean;
  content: [{ type: 'text'; text: string }];
}
export interface RequestDefinition {
  method: 'GET';
  url: string;
  headers: { Accept: 'application/json'; Authorization?: string };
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

function compileTool(tool: unknown, env: Environment, v1: boolean, names: Set<string>): OfflineCore {
  keys(tool, ['name', 'description', 'inputSchema', 'request', 'view']);
  const { name, description } = tool;
  requireValue(validToolName(name) && !names.has(name));
  requireValue(typeof description === 'string');
  names.add(name);

  const request = compileRequest(tool.inputSchema, tool.request, env, v1);
  const project = compileView(tool.view, v1);
  const descriptor = { name, description, inputSchema: request.schema };
  return Object.freeze({
    describeTool: () => structuredClone(descriptor),
    buildRequest: request.buildRequest,
    execute(inputJSON: string, responseJSON: string): CoreResult {
      if (!request.validInput(inputJSON)) return error('INVALID_INPUT');
      const output = project(responseJSON);
      return typeof output === 'string' ? result(output) : error(output.error);
    }
  });
}

function load(text: string, env: Environment, allowBundle: boolean): OfflineCore[] {
  try {
    // Both closed manifest grammars fit well within this bound.
    const manifest = parseJSON(text, V1_MAX_DEPTH);
    requireValue(isObject(manifest) && Object.hasOwn(manifest, 'facetVersion'));
    const { facetVersion, ...rest } = manifest;
    const v1 = facetVersion === '1.0';
    requireValue(v1 || facetVersion === '0.1');
    const names = new Set<string>();
    if (Object.hasOwn(rest, 'tools')) {
      requireValue(v1 && allowBundle);
      keys(rest, ['tools']);
      const { tools } = rest;
      requireValue(Array.isArray(tools) && tools.length >= 1 && tools.length <= 64);
      return tools.map(tool => compileTool(tool, env, v1, names));
    }
    return [compileTool(rest, env, v1, names)];
  } catch {
    throw new Error('INVALID_MANIFEST');
  }
}

/** Load a single-tool manifest, with credentials only from the supplied map. */
export function loadManifest(text: string, env: Environment = {}): OfflineCore {
  return load(text, env, false)[0]!;
}

/** Validate a single tool or a complete v1 bundle before returning any tools. */
export function loadTools(text: string, env: Environment = {}): OfflineCore[] {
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
  redirected?: boolean;
  text(): Promise<string>;
  cancel?(): void | Promise<void>;
}>;

export async function executeHTTP(
  core: OfflineCore, inputJSON: string, transport: FetchTransport, signal?: AbortSignal, limits?:Limits
): Promise<CoreResult> {
  const request = core.buildRequest(inputJSON);
  if ('error' in request) return error('INVALID_INPUT');
  let body: string;
  try {
    body = await readHTTP(request, transport, signal, limits);
  } catch {
    return error('UPSTREAM_ERROR');
  }
  return core.execute(inputJSON, body);
}
