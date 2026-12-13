import { carryDetail } from './diagnostic.js';
import { loadManifest } from './index.js';
import { parseJSON, V1_MAX_DEPTH } from './json.js';
import { identifier, isObject, keys, requireValue, safeInteger } from './policy.js';

type Obj = Record<string, unknown>;
type Components = 'schemas' | 'parameters' | 'responses';
const annotations = ['title', 'description', 'example', 'examples', 'deprecated'];
const outputAnnotations = [...annotations, 'readOnly', 'writeOnly'];

// OpenAPI reserves x- members for extensions. They are ignored, every other member stays closed.
function closed(value: unknown, required: string[], optional: string[] = []): asserts value is Obj {
  const known = isObject(value)
    ? Object.fromEntries(Object.entries(value).filter(([name]) => !name.startsWith('x-')))
    : value;
  keys(known, required, optional);
}

function member(value: unknown, key: string): unknown {
  requireValue(isObject(value) && Object.hasOwn(value, key));
  return value[key];
}

// Only named, same-document components of the expected kind can be resolved.
// No URL resolution, files, sibling overrides or recursive schema expansion.
function resolve(spec: Obj, kind: Components, value: unknown): Obj {
  const seen = new Set<string>();
  while (isObject(value) && Object.hasOwn(value, '$ref')) {
    keys(value, ['$ref']);
    const ref = value.$ref;
    requireValue(typeof ref === 'string' && !seen.has(ref) && seen.size < V1_MAX_DEPTH);
    seen.add(ref);
    const prefix = '#/components/' + kind + '/';
    requireValue(ref.startsWith(prefix));
    const name = ref.slice(prefix.length);
    requireValue(/^[A-Za-z0-9._-]+$/.test(name));
    value = member(member(spec.components, kind), name);
  }
  requireValue(isObject(value));
  return value;
}

function operation(spec: Obj, path: string) {
  requireValue(typeof spec.openapi === 'string' && /^3\.[01]\.(?:0|[1-9]\d*)$/.test(spec.openapi));
  requireValue(isObject(spec.info) && typeof spec.info.title === 'string' && typeof spec.info.version === 'string');
  requireValue(!Object.hasOwn(spec, 'jsonSchemaDialect'));
  requireValue(Array.isArray(spec.servers) && spec.servers.length === 1);
  const server: unknown = spec.servers[0];
  closed(server, ['url'], ['description']);
  requireValue(typeof server.url === 'string' && /^https:\/\/[^/?#{}]+(?:\/[^?#{}]*)?$/.test(server.url));
  requireValue(path.startsWith('/') && !path.startsWith('//') && !/[?#]/.test(path));

  const item = member(spec.paths, path);
  closed(item, ['get'], ['summary', 'description', 'parameters', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace']);
  const get = item.get;
  closed(get, ['responses'], ['summary', 'description', 'parameters', 'security', 'operationId',
    'deprecated', 'tags', 'externalDocs']);
  for (const source of [spec, get]) {
    if (Object.hasOwn(source, 'security')) requireValue(Array.isArray(source.security) && !source.security.length);
  }
  const url = server.url.replace(/\/$/, '') + path;
  return { item, get, url, v31: spec.openapi.startsWith('3.1.') };
}

function inputRule(schema: Obj) {
  if (schema.type === 'string') {
    closed(schema, ['type', 'minLength', 'maxLength'], annotations);
    return { type: 'string', minLength: schema.minLength, maxLength: schema.maxLength };
  }
  requireValue(schema.type === 'integer');
  closed(schema, ['type', 'minimum', 'maximum'], annotations);
  return { type: 'integer', minimum: schema.minimum, maximum: schema.maximum };
}

function argumentsFor(spec: Obj, path: string, item: Obj, get: Obj) {
  const properties = new Map<string, Obj>();
  const required: string[] = [];
  const query = new Map<string, string>();
  const unbound = new Set(path.split('/').filter(s => s.startsWith('{')));
  for (const source of [item, get]) {
    if (!Object.hasOwn(source, 'parameters')) continue;
    requireValue(Array.isArray(source.parameters));
    for (const value of source.parameters) {
      const param = resolve(spec, 'parameters', value);
      closed(param, ['name', 'in', 'schema'], ['description', 'required', 'style', 'explode',
        'allowReserved', 'deprecated', 'example', 'examples']);
      const name = param.name;
      requireValue(typeof name === 'string' && identifier.test(name) && !properties.has(name));
      requireValue(param.required === undefined || typeof param.required === 'boolean');
      requireValue(param.explode === undefined || typeof param.explode === 'boolean');
      const binding = '{' + name + '}';
      if (param.in === 'path') {
        requireValue(param.required === true && unbound.delete(binding));
        requireValue((param.style === undefined || param.style === 'simple') && param.allowReserved === undefined);
      } else {
        requireValue(param.in === 'query' && (param.style === undefined || param.style === 'form'));
        requireValue(param.allowReserved === undefined || param.allowReserved === false);
        query.set(name, binding);
      }
      if (param.required) required.push(name);
      properties.set(name, inputRule(resolve(spec, 'schemas', param.schema)));
    }
  }
  requireValue(unbound.size === 0);
  const inputSchema = { type: 'object', properties: Object.fromEntries(properties), required, additionalProperties: false };
  return { inputSchema, query: query.size ? Object.fromEntries(query) : undefined };
}

function responseSchema(spec: Obj, get: Obj): Obj {
  const responses = get.responses;
  requireValue(isObject(responses) && Object.keys(responses).every(code => code === '200' || code === 'default' || /^[1345](?:\d\d|XX)$/.test(code)));
  const response = resolve(spec, 'responses', member(responses, '200'));
  closed(response, ['description', 'content'], ['headers', 'links']);
  requireValue(typeof response.description === 'string');
  keys(response.content, ['application/json']);
  const media = response.content['application/json'];
  closed(media, ['schema'], ['example', 'examples']);
  return resolve(spec, 'schemas', media.schema);
}

function readable(schema: Obj): void {
  requireValue(schema.readOnly === undefined || typeof schema.readOnly === 'boolean');
  requireValue(schema.writeOnly === undefined || schema.writeOnly === false);
}

function select(spec: Obj, root: Obj, pointer: unknown, enclosing = 0): Obj {
  requireValue(typeof pointer === 'string' && pointer.startsWith('/') && !/~(?![01])/.test(pointer));
  const tokens = pointer.slice(1).split('/');
  requireValue(enclosing + tokens.length <= V1_MAX_DEPTH);
  let schema = root;
  for (const token of tokens) {
    readable(schema);
    closed(schema, ['type', 'properties'], [...outputAnnotations, 'required', 'additionalProperties']);
    requireValue(schema.type === 'object');
    const { required, additionalProperties } = schema;
    requireValue(required === undefined || (Array.isArray(required) &&
      required.every(name => typeof name === 'string') && new Set(required).size === required.length));
    requireValue(additionalProperties === undefined || typeof additionalProperties === 'boolean' ||
      isObject(additionalProperties));
    const name = token.replace(/~1/g, '/').replace(/~0/g, '~');
    schema = resolve(spec, 'schemas', member(schema.properties, name));
  }
  readable(schema);
  return schema;
}

function selectedField(schema: Obj, pointer: string, v31: boolean) {
  let type = schema.type;
  let nullable = false;
  if (v31 && Array.isArray(type)) {
    requireValue(type.length === 2 && type.includes('null'));
    type = type.find(t => t !== 'null');
    nullable = true;
  } else if (!v31 && Object.hasOwn(schema, 'nullable')) {
    requireValue(typeof schema.nullable === 'boolean');
    nullable = schema.nullable;
  }
  requireValue(type === 'string' || type === 'integer' || type === 'boolean');
  const allowed = [...outputAnnotations];
  if (!v31) allowed.push('nullable');
  if (type === 'string') allowed.push('enum', 'maxLength');
  closed(schema, ['type'], allowed);

  let choices: string[] | undefined;
  if (Object.hasOwn(schema, 'enum')) {
    const values = schema.enum;
    requireValue(Array.isArray(values) && new Set(values).size === values.length);
    requireValue(values.every(v => typeof v === 'string' || (v === null && nullable)));
    // A nullable type with an enum still has to satisfy enum membership.
    nullable = values.includes(null);
    choices = values.filter(v => v !== null);
  }
  return { pointer, type, nullable: nullable || undefined, enum: choices, maxLength: schema.maxLength };
}

function viewFor(spec: Obj, options: Obj, root: Obj, v31: boolean) {
  const { fields, list, maxBytes } = options;
  requireValue(isObject(fields) && Object.keys(fields).length > 0);
  let row = root;
  let enclosing = 0;
  if (Object.hasOwn(options, 'list')) {
    keys(list, ['pointer', 'maxItems']);
    requireValue(typeof list.pointer === 'string');
    const array = list.pointer === '' ? root : select(spec, root, list.pointer);
    // Include the array itself and all its parent objects in the runtime depth bound.
    enclosing = list.pointer.split('/').length;
    readable(array);
    closed(array, ['type', 'items'], [...outputAnnotations, 'maxItems']);
    requireValue(array.type === 'array' && safeInteger(list.maxItems));
    if (Object.hasOwn(array, 'maxItems')) {
      requireValue(safeInteger(array.maxItems) && list.maxItems <= array.maxItems);
    }
    row = resolve(spec, 'schemas', array.items);
  }
  const selected = Object.entries(fields).map(([name, pointer]) => {
    requireValue(typeof pointer === 'string');
    return [name, selectedField(select(spec, row, pointer, enclosing), pointer, v31)];
  });
  return { fields: Object.fromEntries(selected), list, maxBytes };
}

/** Compile one explicitly selected GET from local JSON. No filesystem, network or environment access. */
export function importOpenAPI(specText: string, optionsText: string): string {
  try {
    const spec = parseJSON(specText, V1_MAX_DEPTH);
    const options = parseJSON(optionsText, V1_MAX_DEPTH);
    requireValue(isObject(spec));
    keys(options, ['path', 'method', 'name', 'description', 'fields', 'maxBytes'], ['list']);
    const { path, method, name, description } = options;
    requireValue(method === 'GET' && typeof path === 'string');
    const { item, get, url, v31 } = operation(spec, path);
    const { inputSchema, query } = argumentsFor(spec, path, item, get);
    const view = viewFor(spec, options, responseSchema(spec, get), v31);
    const text = JSON.stringify({
      facetVersion: '1.0', name, description, inputSchema, request: { method, url, query }, view
    }, null, 2) + '\n';
    // The same validator used by the server checks every generated constraint and URL.
    loadManifest(text);
    return text;
  } catch (cause) {
    throw carryDetail(new Error('INVALID_OPENAPI'), cause);
  }
}
