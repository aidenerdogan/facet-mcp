import { parseJSON, V1_MAX_DEPTH } from './json.js';
import { MAX_BODY_BYTES, HTTP_TIMEOUT_MS } from './limits.js';
import { keys } from './policy.js';

const defaults = {
  maxConcurrent:4, callsPerMinute:60, maxSessionBytes:Number.MAX_SAFE_INTEGER,
  timeoutMs:HTTP_TIMEOUT_MS, maxResponseBytes:MAX_BODY_BYTES,
  // Per-caller ceilings apply only when a host application partitions its callers.
  callerMaxConcurrent:4, callerCallsPerMinute:60
};
export type Limits = Readonly<typeof defaults>;

export function loadLimits(text='{}'):Limits {
  try {
    const value = parseJSON(text,V1_MAX_DEPTH);
    keys(value,[],Object.keys(defaults));
    const limits = {...defaults};
    for (const name of Object.keys(defaults) as (keyof Limits)[]) {
      if (!Object.hasOwn(value,name)) continue;
      const n = value[name];
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > defaults[name]) throw new Error();
      limits[name] = n;
    }
    return Object.freeze(limits);
  } catch { throw new Error('INVALID_LIMITS'); }
}

export interface CallMetric {
  outcome: 'success' | 'error' | 'busy' | 'budget';
  durationMs: number;
  outputBytes: number;
}

export interface ServerOptions {
  legacy?: boolean;
  /** An optional strict JSON limits document. Overrides can only lower server defaults. */
  limitsJSON?: string;
  /** Aggregate locally. No tool name, request values, headers or response data are provided. */
  onMetric?: (measurement:CallMetric) => void | Promise<void>;
}
