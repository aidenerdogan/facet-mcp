// Details name a location and a rule, never a value, so they are safe to print.
const trail: string[] = [];
const safe = /^[A-Za-z0-9_.\-\[\]]{1,64}$/;

export function label(text: unknown): string {
  return typeof text === 'string' && safe.test(text) ? text : '?';
}

export function within<T>(where: string, run: () => T): T {
  const separator = where.startsWith('.') ? '.' : '';
  trail.push(separator + label(where.slice(separator.length)));
  try { return run(); } finally { trail.pop(); }
}

// Only errors this module marked can explain themselves, so a foreign error's own fields are never printed.
const details = new WeakMap<object, string>();

function withDetail(error: Error, detail: string): Error {
  details.set(error, detail);
  return error;
}

export function manifestError(reason?: string): Error {
  const where = trail.join('').replace(/^\./, '');
  return withDetail(new Error('INVALID_MANIFEST'),
    [where, reason].filter(Boolean).join(': ') || 'policy is not valid');
}

export function detailOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null ? details.get(error) : undefined;
}

export function reasonOf(cause: unknown): string | undefined {
  const errno = (cause as {code?: unknown} | null)?.code;
  return detailOf(cause) ??
    (typeof errno === 'string' && /^E[A-Z]+$/.test(errno) ? 'cannot read a file (' + errno + ')' : undefined);
}

export function explained(code: string, detail: string | undefined): Error {
  const error = new Error(code);
  return detail === undefined ? error : withDetail(error, detail);
}

export function carryDetail(replacement: Error, cause: unknown): Error {
  const detail = detailOf(cause);
  return detail === undefined ? replacement : withDetail(replacement, detail);
}

export function describe(where: string, error: unknown): string | undefined {
  const detail = detailOf(error);
  return detail === undefined ? undefined : label(where) + (detail ? ': ' + detail : '');
}
