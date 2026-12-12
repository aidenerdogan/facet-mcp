export const V1_MAX_DEPTH = 128;

/** JSON.parse alone loses duplicate keys. This grammar walk rejects them first. */
export function parseJSON(text: string, maxDepth = Infinity): unknown {
  let i = 0;
  const bad = (): never => { throw new Error('INVALID_JSON'); };
  // The duplicate check and JSON.parse must inspect the very same primitive.
  if (typeof text !== 'string') bad();
  const ws = () => { while (/[\x20\t\r\n]/.test(text[i] ?? '\0')) i++; };
  const string = (): string => {
    const start = i++;
    while (i < text.length) {
      const c = text[i++];
      if (c === '"') return JSON.parse(text.slice(start, i)) as string;
      if (c === '\\') i++;
    }
    return bad();
  };
  const value = (depth: number): void => {
    ws();
    if (text[i] === '"') { string(); return; }
    if (text[i] === '{' || text[i] === '[') {
      // Depth counts enclosing containers. Scalars at the last level are valid.
      if (depth >= maxDepth) bad();
      const object = text[i++] === '{';
      const close = object ? '}' : ']';
      const keys = new Set<string>();
      ws();
      if (text[i] === close) { i++; return; }
      for (;;) {
        ws();
        if (object) {
          if (text[i] !== '"') bad();
          const key = string();
          if (keys.has(key)) bad();
          keys.add(key); ws();
          if (text[i++] !== ':') bad();
        }
        value(depth + 1); ws();
        if (text[i] === close) { i++; return; }
        if (text[i++] !== ',') bad();
      }
    }
    const token = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
    if (!token) bad();
    i += token![0].length;
  };
  value(0); ws();
  if (i !== text.length) bad();
  const result: unknown = JSON.parse(text);
  const finite = (v: unknown): void => {
    if (typeof v === 'number' && !Number.isFinite(v)) bad();
    if (v && typeof v === 'object') for (const x of Object.values(v)) finite(x);
  };
  finite(result);
  return result;
}
