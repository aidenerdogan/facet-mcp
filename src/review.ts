// Policy review is deliberately offline. Never return executable policies, URLs,
// descriptions, request credentials or generated headers from this module.
import { isDeepStrictEqual } from 'node:util';
import { loadTools } from './index.js';
import { isObject, type Environment } from './policy.js';
import { parseJSON, V1_MAX_DEPTH } from './json.js';
import { inspectProxyPolicy } from './proxy.js';

type Field = {pointer:string; type:'string'|'boolean'|'integer'; nullable?:boolean; maxLength?:number; enum?:string[]};
interface Tool {
  name: string;
  description: string;
  request?: {url:string; bearerTokenEnv?:string; query?:Record<string,string>};
  inputSchema: {properties:Record<string,unknown>; required:string[]};
  view: {fields:Record<string,string|Field>; maxBytes:number; list?:{pointer:string; maxItems:number}};
}
interface Policy {kind:'http'|'proxy'; version:string; protocol?:string; tools: Tool[]}

// An offline check can stand in for token presence, never for its syntax in production.
// Only known credential references are populated. No executable core escapes this scope.
function policy(text:string, env?: Environment): Policy {
  try {
    const doc = parseJSON(text, V1_MAX_DEPTH);
    if (!isObject(doc)) throw new Error();
    if (Object.hasOwn(doc,'proxyVersion')) {
      const entries = inspectProxyPolicy(text);
      return {kind:'proxy',version:String(doc.proxyVersion),protocol:String(doc.protocolVersion ?? '2025-11-25'),
        tools:entries as unknown as Tool[]};
    }
    const tools = Array.isArray(doc.tools) ? doc.tools : [doc];
    const offline: Record<string,string> = Object.create(null);
    for (const tool of tools) {
      if (isObject(tool) && isObject(tool.request) && typeof tool.request.bearerTokenEnv === 'string') {
        offline[tool.request.bearerTokenEnv] = 'offline';
      }
    }
    loadTools(text, env ?? offline);
    return {kind:'http', version:String(doc.facetVersion), tools:tools as Tool[]};
  } catch {
    throw new Error('INVALID_MANIFEST');
  }
}

function fieldRule(value:string|Field) {
  if (typeof value === 'string') return {pointer:value, type:'scalar', nullable:true};
  return {...value, nullable:value.nullable ?? false, enum:value.enum?.slice().sort()};
}

/** Show the operator which selectors and constraints are effective, without accessing secrets. */
export function inspectPolicy(text:string) {
  const {kind, version, protocol, tools} = policy(text);
  return {kind, version, protocol, tools:tools.map(tool => ({
    name:tool.name, authentication:tool.request?.bearerTokenEnv ? 'bearer' : 'none',
    required:[...tool.inputSchema.required].sort(),
    optional:Object.keys(tool.inputSchema.properties).filter(k => !tool.inputSchema.required.includes(k)).sort(),
    maxBytes:tool.view.maxBytes, list:tool.view.list,
    fields:Object.keys(tool.view.fields).sort().map(alias => {
      const rule = fieldRule(tool.view.fields[alias]!);
      const {pointer, type, nullable} = rule;
      return {alias, pointer, type, nullable, maxLength:'maxLength' in rule ? rule.maxLength : undefined,
        choices:'enum' in rule ? rule.enum?.length : undefined};
    })
  }))};
}

/** Fixed diagnostics only. A doctor check never makes a request or launches a command. */
export function diagnosePolicy(text:string, env:Environment = {}) {
  let parsed: Policy;
  try { parsed = policy(text); }
  catch { return {ready:false, code:'INVALID_MANIFEST'}; }
  const details = {kind:parsed.kind, version:parsed.version, toolCount:parsed.tools.length,
    authenticatedTools:parsed.tools.filter(tool => tool.request?.bearerTokenEnv).length};
  try { policy(text, env); }
  catch { return {ready:false, code:'CREDENTIAL_UNAVAILABLE', ...details}; }
  return {ready:true, code:'OK', ...details};
}

export interface PolicyChange {
  tool: string | null;
  code: string;
  review: boolean;
  field?: string;
  before?: number;
  after?: number;
}

function union(a: string[], b:string[]) {
  return [...new Set([...a, ...b])].sort();
}

/** Conservative review gate. A changed binding or schema requires review even
 * when the set of reachable records cannot be determined from the policy alone. */
export function diffPolicies(before:string, after:string) {
  const previous = policy(before);
  const next = policy(after);
  const changes:PolicyChange[] = [];
  if (previous.kind !== next.kind || previous.version !== next.version) {
    changes.push({tool:null, code:'PROFILE_CHANGED', review:true});
  }
  if (previous.protocol !== next.protocol) changes.push({tool:null,code:'UPSTREAM_PROTOCOL_CHANGED',review:true});
  const oldTools = new Map(previous.tools.map(t => [t.name,t]));
  const newTools = new Map(next.tools.map(t => [t.name,t]));
  for (const tool of union([...oldTools.keys()], [...newTools.keys()])) {
    const a = oldTools.get(tool), b = newTools.get(tool);
    function add(code:string, review=true, extra:Partial<Pick<PolicyChange,'field'|'before'|'after'>>={}) {
      changes.push({tool,code,review,...extra});
    }
    if (!a) { add('TOOL_ADDED'); continue; }
    if (!b) { add('TOOL_REMOVED',false); continue; }
    if (a.description !== b.description) add('DESCRIPTION_CHANGED');
    if (a.request?.url !== b.request?.url) add('ENDPOINT_CHANGED');
    if (a.request?.bearerTokenEnv !== b.request?.bearerTokenEnv) add('CREDENTIAL_CHANGED');
    if (!isDeepStrictEqual(a.request?.query ?? {}, b.request?.query ?? {})) add('QUERY_CHANGED');
    const normalized = (t:Tool) => ({...t.inputSchema,required:[...t.inputSchema.required].sort()});
    if (!isDeepStrictEqual(normalized(a), normalized(b))) add('INPUT_CHANGED');
    function limit(code:string, x:number, y:number) {
      if (x !== y) add(code + (y>x ? '_RAISED' : '_LOWERED'), y>x, {before:x, after:y});
    }
    limit('MAX_BYTES', a.view.maxBytes, b.view.maxBytes);
    if (a.view.list?.pointer !== b.view.list?.pointer) add('LIST_SOURCE_CHANGED');
    if (a.view.list && b.view.list) limit('MAX_ITEMS', a.view.list.maxItems, b.view.list.maxItems);
    const left = a.view.fields, right = b.view.fields;
    for (const field of union(Object.keys(left),Object.keys(right))) {
      if (!Object.hasOwn(left,field)) { add('FIELD_ADDED',true,{field}); continue; }
      // A removal can turn a previous whole-record mismatch into a success.
      if (!Object.hasOwn(right,field)) { add('FIELD_REMOVED',true,{field}); continue; }
      const {pointer:p, ...oldRule} = fieldRule(left[field]!);
      const {pointer:q, ...newRule} = fieldRule(right[field]!);
      if (p !== q) add('FIELD_SOURCE_CHANGED',true,{field});
      if (!isDeepStrictEqual(oldRule,newRule)) add('FIELD_CONSTRAINT_CHANGED',true,{field});
    }
  }
  return {reviewRequired:changes.some(c => c.review), changes};
}
