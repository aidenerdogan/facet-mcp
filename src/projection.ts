import { parseJSON, V1_MAX_DEPTH } from './json.js';
import { identifier, isObject, keys, requireValue, safeInteger, withinLength } from './policy.js';

type Projection = string | { error: 'INVALID_RESPONSE' | 'VIEW_MISMATCH' | 'OUTPUT_TOO_LARGE' };

function pointer(path: unknown): string[] {
  requireValue(typeof path === 'string' && path.startsWith('/') && !/~(?![01])/.test(path));
  return path.slice(1).split('/').map(k => k.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function select(value: unknown, path: string[]): unknown {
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
  requireValue(type === 'string' || type === 'integer' || type === 'boolean');
  const nullable = Object.hasOwn(rule, 'nullable') ? rule.nullable : false;
  requireValue(typeof nullable === 'boolean');

  let choices: Set<string> | undefined;
  if (Object.hasOwn(rule, 'enum')) {
    const values = rule.enum;
    requireValue(type === 'string' && Array.isArray(values) && values.length > 0 &&
      values.every(value => typeof value === 'string'));
    choices = new Set(values);
    requireValue(choices.size === values.length);
  }
  let limit: number | undefined;
  if (Object.hasOwn(rule, 'maxLength')) {
    requireValue(type === 'string' && safeInteger(rule.maxLength) && rule.maxLength >= 0);
    limit = rule.maxLength;
  }

  return {
    path: pointer(rule.pointer),
    accepts(value: unknown): boolean {
      if (value === null) return nullable;
      if (type === 'integer') return safeInteger(value);
      if (type === 'boolean') return typeof value === 'boolean';
      return typeof value === 'string' && (!choices || choices.has(value)) &&
        (limit === undefined || withinLength(value, 0, limit));
    }
  };
}

function listRule(list: unknown) {
  keys(list, ['pointer', 'maxItems']);
  const { maxItems } = list;
  requireValue(safeInteger(maxItems) && maxItems >= 1 && maxItems <= 1000);
  return { path: list.pointer === '' ? [] : pointer(list.pointer), maxItems };
}

export function compileView(view: unknown, v1: boolean) {
  keys(view, ['fields', 'maxBytes'], v1 ? ['list'] : []);
  const { fields, maxBytes } = view;
  requireValue(isObject(fields) && safeInteger(maxBytes) && maxBytes >= 256);
  const columns = Object.keys(fields).sort().map(name => {
    requireValue(identifier.test(name));
    return { name, ...field(fields[name], v1) };
  });
  requireValue(!v1 || columns.length > 0);
  const list = Object.hasOwn(view, 'list') ? listRule(view.list) : undefined;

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
