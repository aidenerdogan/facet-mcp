import { within } from './diagnostic.js';
import { parseJSON, V1_MAX_DEPTH, type NumberSources } from './json.js';
import { identifier, isObject, keys, requireValue, safeInteger, withinLength } from './policy.js';

type Projection = string | { error: 'INVALID_RESPONSE' | 'VIEW_MISMATCH' | 'OUTPUT_TOO_LARGE' };

export function pointer(path: unknown): string[] {
  requireValue(typeof path === 'string' && path.startsWith('/') && !/~(?![01])/.test(path),
    'pointer must be a JSON Pointer starting with /');
  return path.slice(1).split('/').map(k => k.replace(/~1/g, '/').replace(/~0/g, '~'));
}

export function select(value: unknown, path: string[]): unknown {
  for (const key of path) {
    if (!isObject(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

function scalar(value: unknown): boolean {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || safeInteger(value);
}

function field(rule: unknown, v1: boolean) {
  if (typeof rule === 'string') return { path: pointer(rule), accepts: scalar };
  requireValue(v1);
  keys(rule, ['pointer', 'type'], ['nullable', 'enum', 'maxLength']);
  const { type } = rule;
  requireValue(type === 'string' || type === 'integer' || type === 'boolean', 'type must be string, integer or boolean');
  const nullable = Object.hasOwn(rule, 'nullable') ? rule.nullable : false;
  requireValue(typeof nullable === 'boolean', 'nullable must be a boolean');

  let choices: Set<string> | undefined;
  if (Object.hasOwn(rule, 'enum')) {
    const values = rule.enum;
    requireValue(type === 'string' && Array.isArray(values) && values.length > 0 &&
      values.every(value => typeof value === 'string'), 'enum must be a non-empty list of strings on a string field');
    choices = new Set(values);
    requireValue(choices.size === values.length, 'enum values must be unique');
  }
  let limit: number | undefined;
  if (Object.hasOwn(rule, 'maxLength')) {
    requireValue(type === 'string' && safeInteger(rule.maxLength) && rule.maxLength >= 0,
      'maxLength must be a non-negative integer on a string field');
    limit = rule.maxLength;
  }

  return {
    path: pointer(rule.pointer),
    accepts(value: unknown, lengths?: Map<string, number>): boolean {
      if (value === null) return nullable;
      if (type === 'integer') return safeInteger(value);
      if (type === 'boolean') return typeof value === 'boolean';
      if (typeof value !== 'string' || (choices && !choices.has(value))) return false;
      if (limit === undefined || value.length <= limit) return true;
      if (value.length > 2 * limit) return false;
      if (!lengths) return withinLength(value, 0, limit);
      if (!lengths.has(value)) {
        let length = 0;
        for (const _ of value) length++;
        lengths.set(value,length);
      }
      return lengths.get(value)! <= limit;
    }
  };
}

function listRule(list: unknown) {
  keys(list, ['pointer', 'maxItems']);
  const { maxItems } = list;
  requireValue(safeInteger(maxItems) && maxItems >= 1 && maxItems <= 1000, 'maxItems must be 1 to 1000');
  return { path: list.pointer === '' ? [] : pointer(list.pointer), maxItems };
}

export function compileView(view: unknown, v1: boolean, advanced = false) {
  if (advanced) {
    requireValue(v1);
    return compileAdvanced(view);
  }
  keys(view, ['fields', 'maxBytes'], v1 ? ['list'] : []);
  const { fields, maxBytes } = view;
  requireValue(isObject(fields), 'fields must be an object');
  requireValue(safeInteger(maxBytes) && maxBytes >= 256, 'maxBytes must be an integer of at least 256');
  const columns = within('.fields', () => Object.keys(fields).sort().map(name => within('.' + name, () => {
    requireValue(identifier.test(name), 'field alias must be an identifier');
    return { name, ...field(fields[name], v1) };
  })));
  requireValue(!v1 || columns.length > 0, 'select at least one field');
  const list = Object.hasOwn(view, 'list') ? within('.list', () => listRule(view.list)) : undefined;

  return function project(responseJSON: string): Projection {
    let raw: unknown;
    try { raw = parseJSON(responseJSON, v1 ? V1_MAX_DEPTH : undefined); }
    catch { return { error: 'INVALID_RESPONSE' }; }
    if (!list && !isObject(raw)) return { error: 'INVALID_RESPONSE' };
    const rows = list ? select(raw, list.path) : [raw];
    if (!Array.isArray(rows) || (list && rows.length > list.maxItems)) return { error: 'VIEW_MISMATCH' };

    // Stop building output on overflow, but validate later fields and rows.
    // A bad selection always takes precedence over the content byte limit.
    const parts: string[] = [];
    let remaining = maxBytes;
    function append(text: string) {
      remaining -= Buffer.byteLength(text, 'utf8');
      if (remaining >= 0) parts.push(text);
    }
    if (list) append('[');
    for (const [index, row] of rows.entries()) {
      if (!isObject(row)) return { error: 'VIEW_MISMATCH' };
      append(index === 0 ? '{' : ',{');
      for (const [i, column] of columns.entries()) {
        const value = select(row, column.path);
        if (!column.accepts(value)) return { error: 'VIEW_MISMATCH' };
        if (remaining < 0) continue;
        // Identifiers contain only ASCII letters, digits and underscores.
        append((i === 0 ? '"' : ',"') + column.name + '":');
        if (remaining >= 0) append(JSON.stringify(value));
      }
      append('}');
    }
    if (list) append(']');
    return remaining < 0 ? { error: 'OUTPUT_TOO_LARGE' } : parts.join('');
  };
}

const MAX_NESTED_FIELDS = 8;
const MAX_FIELD_VISITS = 10_000;
const MAX_ADVANCED_BYTES = 2_097_152;
const decimalToken = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

type AdvancedRule =
  | {kind: 'scalar'; accepts: (value: unknown, lengths?:Map<string,number>) => boolean}
  | {kind: 'decimal'; nullable: boolean}
  | {kind: 'object'; nullable: boolean; fields: Column[]}
  | {kind: 'list'; nullable: boolean; fields: Column[]; maxItems: number};

interface Column {
  name: string;
  path: string[];
  optional: boolean;
  maxBytes: number;
  rule: AdvancedRule;
}

function compileColumns(fields: unknown, depth: number, structured: boolean): Column[] {
  requireValue(isObject(fields) && Object.keys(fields).length > 0, 'fields must be a non-empty object');
  return Object.keys(fields).sort().map((name): Column => within('.' + name, () => {
    requireValue(identifier.test(name) && (!structured || name !== '__proto__'), 'field alias must be an identifier');
    const spec = fields[name];
    if (typeof spec === 'string') {
      return {name, path: pointer(spec), optional: false, maxBytes: Infinity, rule: {kind: 'scalar', accepts: scalar}};
    }
    requireValue(isObject(spec));
    const optional = Object.hasOwn(spec, 'optional') ? spec.optional : false;
    const nullable = Object.hasOwn(spec, 'nullable') ? spec.nullable : false;
    const maxBytes = Object.hasOwn(spec, 'maxBytes') ? spec.maxBytes : Number.MAX_SAFE_INTEGER;
    requireValue(typeof optional === 'boolean' && typeof nullable === 'boolean' &&
      safeInteger(maxBytes) && maxBytes >= 1);
    const base = {name, optional, maxBytes};
    const common = ['optional', 'nullable', 'maxBytes'];
    if (spec.type === 'object' || spec.type === 'list') {
      const kind = spec.type;
      requireValue(depth < MAX_NESTED_FIELDS, 'nesting is limited to ' + MAX_NESTED_FIELDS + ' levels');
      keys(spec, kind === 'list' ? ['pointer', 'type', 'fields', 'maxItems'] : ['pointer', 'type', 'fields'], common);
      const children = within('.fields', () => compileColumns(spec.fields, depth + 1, structured));
      const path = pointer(spec.pointer);
      if (kind === 'object') return {...base, path, rule: {kind, nullable, fields: children}};
      const {maxItems} = spec;
      requireValue(safeInteger(maxItems) && maxItems >= 1 && maxItems <= 1000, 'maxItems must be 1 to 1000');
      return {...base, path, rule: {kind, nullable, fields: children, maxItems}};
    }
    if (spec.type === 'decimal') {
      keys(spec, ['pointer', 'type'], common);
      return {...base, path: pointer(spec.pointer), rule: {kind: 'decimal', nullable}};
    }
    // The original scalar compiler still owns all string/integer/boolean rules.
    const {optional: _optional, maxBytes: _maxBytes, ...scalarSpec} = spec;
    const {path, accepts} = field(scalarSpec, true);
    return {...base, path, rule: {kind: 'scalar', accepts}};
  }));
}

function compileAdvanced(view: unknown) {
  keys(view, ['fields', 'maxBytes'], ['list', 'structured']);
  const {maxBytes} = view;
  requireValue(safeInteger(maxBytes) && maxBytes >= 256 && maxBytes <= MAX_ADVANCED_BYTES,
    'maxBytes must be 256 to ' + MAX_ADVANCED_BYTES);
  requireValue(!Object.hasOwn(view, 'structured') || typeof view.structured === 'boolean');
  const structured = view.structured === true;
  const columns = within('.fields', () => compileColumns(view.fields, 0, structured));
  const list = Object.hasOwn(view, 'list') ? within('.list', () => listRule(view.list)) : undefined;
  const usesDecimals = (fields: Column[]): boolean => fields.some(({rule}) =>
    rule.kind === 'decimal' || ('fields' in rule && usesDecimals(rule.fields)));
  const preserveNumbers = usesDecimals(columns);

  return function project(responseJSON: string): Projection {
    const sources: NumberSources | undefined = preserveNumbers ? new WeakMap() : undefined;
    let raw: unknown;
    try { raw = parseJSON(responseJSON, V1_MAX_DEPTH, sources); }
    catch { return {error: 'INVALID_RESPONSE'}; }
    if (!list && !isObject(raw)) return {error: 'INVALID_RESPONSE'};

    // A single bounded writer handles every nesting level. After an overflow
    // keep checking shapes and values so VIEW_MISMATCH always takes priority.
    const parts: string[] = [];
    let remaining = maxBytes;
    let visits = 0;
    // A page can select the same large string under thousands of aliases.
    // Cache scans only for the lifetime of this projection.
    const lengths = new Map<string,number>();
    const checked = new Set<string>();
    function append(text: string) {
      if (remaining < 0) return;
      remaining -= Buffer.byteLength(text, 'utf8');
      if (remaining >= 0) parts.push(text);
    }
    function array(rows: unknown, fields: Column[], maxItems: number): boolean {
      if (!Array.isArray(rows) || rows.length > maxItems) return false;
      append('[');
      for (const [index, row] of rows.entries()) {
        if (index) append(',');
        if (!record(row, fields)) return false;
      }
      append(']');
      return true;
    }
    function record(row: unknown, fields: Column[]): boolean {
      if (!isObject(row)) return false;
      append('{');
      let emitted = false;
      nextField: for (const {name, path, rule, optional, maxBytes} of fields) {
        if (++visits > MAX_FIELD_VISITS) return false;
        let owner = row;
        for (let i = 0; i < path.length - 1; i++) {
          const key = path[i]!;
          if (!Object.hasOwn(owner, key)) {
            if (optional) continue nextField;
            return false;
          }
          const next = owner[key];
          if (!isObject(next)) return false;
          owner = next;
        }
        const key = path.at(-1)!;
        if (!Object.hasOwn(owner, key)) {
          if (optional) continue;
          return false;
        }
        const value = owner[key];
        if (remaining >= 0) append((emitted ? ',"' : '"') + name + '":');
        emitted = true;
        const before = remaining;
        if (rule.kind === 'scalar') {
          if (!rule.accepts(value,lengths)) return false;
          // An isolated UTF-16 surrogate cannot round-trip through every SDK.
          if (structured && typeof value === 'string' && !checked.has(value)) {
            if (/[\uD800-\uDFFF]/u.test(value)) return false;
            checked.add(value);
          }
          if (remaining >= 0) append(JSON.stringify(value));
        } else if (value === null && rule.nullable) {
          append('null');
        } else if (rule.kind === 'decimal') {
          const token = typeof value === 'number' ? sources?.get(owner)?.get(key) : value;
          if (typeof token !== 'string' || token.length > 128 || !decimalToken.test(token)) return false;
          if (remaining >= 0) append(JSON.stringify(token));
        } else if (rule.kind === 'object') {
          if (!record(value, rule.fields)) return false;
        } else if (!array(value, rule.fields, rule.maxItems)) return false;
        if (before - remaining > maxBytes) remaining = -1;
      }
      append('}');
      return true;
    }

    const valid = list ? array(select(raw, list.path), columns, list.maxItems) : record(raw, columns);
    if (!valid) return {error: 'VIEW_MISMATCH'};
    return remaining < 0 ? {error: 'OUTPUT_TOO_LARGE'} : parts.join('');
  };
}
