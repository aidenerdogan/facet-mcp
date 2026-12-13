// Policy review is deliberately offline. Never return executable policies, URLs,
// descriptions, request credentials or generated headers from this module.
import { isDeepStrictEqual } from 'node:util';
import { loadTools } from './index.js';
import { carryDetail, detailOf, manifestError } from './diagnostic.js';
import { isObject, type Environment } from './policy.js';
import { parseJSON, V1_MAX_DEPTH } from './json.js';
import { inspectProxyPolicy } from './proxy.js';

type Fields = Record<string,string|Field>;
interface Field {
  pointer: string;
  type: 'string'|'boolean'|'integer'|'decimal'|'object'|'list';
  nullable?: boolean;
  optional?: boolean;
  maxBytes?: number;
  maxLength?: number;
  enum?: string[];
  fields?: Fields;
  maxItems?: number;
}
interface Tool {
  name: string;
  description: string;
  request?: {
    url:string; bearerTokenEnv?:string; apiKeyEnv?:string; query?:Record<string,string>;
    pagination?: {pageKey:string; hasMore:string; maxPages:number; cursor?:string};
  };
  inputSchema: {properties:Record<string,unknown>; required:string[]};
  view: {fields:Fields; maxBytes:number; list?:{pointer:string; maxItems:number}; structured?:boolean};
}
interface Policy {kind:'http'|'proxy'; version:string; protocol?:string; tools: Tool[]}

// An offline check can stand in for token presence, never for its syntax in production.
// Only known credential references are populated. No executable core escapes this scope.
function policy(text:string, env?: Environment): Policy {
  try {
    const doc = parseJSON(text, V1_MAX_DEPTH);
    if (!isObject(doc)) throw manifestError('policy must be a JSON object');
    if (Object.hasOwn(doc,'proxyVersion')) {
      const entries = inspectProxyPolicy(text);
      return {kind:'proxy',version:String(doc.proxyVersion),protocol:String(doc.protocolVersion ?? '2025-11-25'),
        tools:entries as unknown as Tool[]};
    }
    const tools = Array.isArray(doc.tools) ? doc.tools : [doc];
    const offline: Record<string,string> = Object.create(null);
    for (const tool of tools) {
      if (!isObject(tool) || !isObject(tool.request)) continue;
      for (const name of [tool.request.bearerTokenEnv, tool.request.apiKeyEnv]) {
        if (typeof name === 'string') offline[name] = 'offline';
      }
    }
    loadTools(text, env ?? offline);
    return {kind:'http', version:String(doc.facetVersion), tools:tools as Tool[]};
  } catch (cause) {
    throw carryDetail(new Error('INVALID_MANIFEST'), cause);
  }
}

type EffectiveField = Omit<Field,'type'> & {type:Field['type']|'scalar'; nullable:boolean; optional:boolean};
function fieldRule(value:string|Field): EffectiveField {
  if (typeof value === 'string') return {pointer:value, type:'scalar', nullable:true, optional:false};
  return {...value, nullable:value.nullable ?? false, optional:value.optional ?? false,
    ...(value.enum ? {enum:value.enum.slice().sort()} : {})};
}

interface InspectedField extends Omit<EffectiveField,'enum'|'fields'|'optional'> {
  alias:string;
  optional?:boolean;
  choices?:number;
  /** A bound limits length, not the meaning or trustworthiness of the content. */
  textPolicy?:'free'|'bounded'|'enum';
  fields?:InspectedField[];
}

function inspectFields(fields:Fields, advanced:boolean):InspectedField[] {
  return Object.keys(fields).sort().map(alias => {
    const rule = fieldRule(fields[alias]!);
    const entry:InspectedField = {alias, pointer:rule.pointer, type:rule.type, nullable:rule.nullable};
    if (rule.type === 'scalar' || rule.type === 'string') {
      entry.textPolicy = rule.enum ? 'enum' :
        rule.maxLength !== undefined || rule.maxBytes !== undefined ? 'bounded' : 'free';
    }
    if (advanced) entry.optional = rule.optional;
    if (rule.maxLength !== undefined) entry.maxLength = rule.maxLength;
    if (rule.enum) entry.choices = rule.enum.length;
    if (rule.maxBytes !== undefined) entry.maxBytes = rule.maxBytes;
    if (rule.maxItems !== undefined) entry.maxItems = rule.maxItems;
    if (rule.fields) entry.fields = inspectFields(rule.fields, advanced);
    return entry;
  });
}

function authentication(tool:Tool) {
  if (tool.request?.apiKeyEnv) return 'apiKey';
  return tool.request?.bearerTokenEnv ? 'bearer' : 'none';
}

/** Show the operator which selectors and constraints are effective, without accessing secrets. */
export function inspectPolicy(text:string, options:{destinations?:boolean} = {}) {
  const {kind, version, protocol, tools} = policy(text);
  return {kind, version, protocol, tools:tools.map(tool => ({
    name:tool.name, authentication:authentication(tool),
    ...(options.destinations === true && tool.request ? {
      destination:{
        host:new URL(tool.request.url).host,
        credentialEnv:tool.request.bearerTokenEnv ?? tool.request.apiKeyEnv ?? null
      }
    } : {}),
    required:[...tool.inputSchema.required].sort(),
    optional:Object.keys(tool.inputSchema.properties).filter(k => !tool.inputSchema.required.includes(k)).sort(),
    maxBytes:tool.view.maxBytes, list:tool.view.list,
    ...(version === '1.1' ? {structured:tool.view.structured ?? false} : {}),
    ...(tool.request?.pagination ? {pagination:{maxPages:tool.request.pagination.maxPages,
      ...(tool.request.pagination.cursor === undefined ? {} : {cursor:true})}} : {}),
    fields:inspectFields(tool.view.fields, version === '1.1')
  }))};
}

/** Fixed diagnostics only. A doctor check never makes a request or launches a command. */
function explanation(cause: unknown, explain: boolean) {
  const detail = explain ? detailOf(cause) : undefined;
  return detail === undefined ? {} : {detail};
}

export function diagnosePolicy(text:string, env:Environment = {}, explain = false) {
  let parsed: Policy;
  try { parsed = policy(text); }
  catch (cause) { return {ready:false, code:'INVALID_MANIFEST', ...explanation(cause, explain)}; }
  const details = {kind:parsed.kind, version:parsed.version, toolCount:parsed.tools.length,
    authenticatedTools:parsed.tools.filter(tool => authentication(tool) !== 'none').length};
  try { policy(text, env); }
  catch (cause) { return {ready:false, code:'CREDENTIAL_UNAVAILABLE', ...details, ...explanation(cause, explain)}; }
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
    if (a.request?.bearerTokenEnv !== b.request?.bearerTokenEnv ||
        a.request?.apiKeyEnv !== b.request?.apiKeyEnv) add('CREDENTIAL_CHANGED');
    if (!isDeepStrictEqual(a.request?.query ?? {}, b.request?.query ?? {})) add('QUERY_CHANGED');
    if (!isDeepStrictEqual(a.request?.pagination, b.request?.pagination)) add('PAGINATION_CHANGED');
    if ((a.view.structured ?? false) !== (b.view.structured ?? false)) add('STRUCTURED_CHANGED');
    const normalized = (t:Tool) => ({...t.inputSchema,required:[...t.inputSchema.required].sort()});
    if (!isDeepStrictEqual(normalized(a), normalized(b))) add('INPUT_CHANGED');
    function limit(code:string, x:number, y:number) {
      if (x !== y) add(code + (y>x ? '_RAISED' : '_LOWERED'), y>x, {before:x, after:y});
    }
    limit('MAX_BYTES', a.view.maxBytes, b.view.maxBytes);
    if (a.view.list?.pointer !== b.view.list?.pointer) add('LIST_SOURCE_CHANGED');
    if (a.view.list && b.view.list) limit('MAX_ITEMS', a.view.list.maxItems, b.view.list.maxItems);
    function compareFields(left:Fields, right:Fields, prefix:string) {
      for (const alias of union(Object.keys(left),Object.keys(right))) {
        // Aliases are identifiers so dotted paths are unambiguous at any depth.
        const field = prefix + alias;
        if (!Object.hasOwn(left,alias)) { add('FIELD_ADDED',true,{field}); continue; }
        // A removal can turn a previous whole-record mismatch into a success.
        if (!Object.hasOwn(right,alias)) { add('FIELD_REMOVED',true,{field}); continue; }
        const {pointer:p, fields:oldFields, ...oldRule} = fieldRule(left[alias]!);
        const {pointer:q, fields:newFields, ...newRule} = fieldRule(right[alias]!);
        if (p !== q) add('FIELD_SOURCE_CHANGED',true,{field});
        if (!isDeepStrictEqual(oldRule,newRule)) add('FIELD_CONSTRAINT_CHANGED',true,{field});
        if (oldFields && newFields) compareFields(oldFields,newFields,field+'.');
      }
    }
    compareFields(a.view.fields,b.view.fields,'');
  }
  return {reviewRequired:changes.some(c => c.review), changes};
}
