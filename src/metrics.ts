import type { CallMetric } from './options.js';

type Outcome = CallMetric['outcome'];
type Counters = Record<Outcome,number>;
const outcomes: readonly Outcome[] = ['success', 'error', 'busy', 'budget'];
const boundsMs = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

export interface FacetMetricsSnapshot {
  calls: Counters;
  outputBytes: Counters;
  durationMs: {
    count: number;
    sum: number;
    /** Cumulative counts at inclusive upper bounds. Count includes all durations. */
    buckets: {le:number; count:number}[];
  };
}

export interface FacetMetrics {
  onMetric(metric: CallMetric): void;
  /** An independent, JSON-serializable copy. Reading it never resets counters. */
  snapshot(): FacetMetricsSnapshot;
  /** Prometheus text exposition with duration converted to seconds. */
  prometheus(): string;
}

function add(current:number, increment:number) {
  return Math.min(Number.MAX_SAFE_INTEGER, current + increment);
}

/** One in-memory collector per desired aggregation scope. No per-call history,
 * dynamic labels, clock, timers, network traffic or logging. */
export function createFacetMetrics(): FacetMetrics {
  const calls: Counters = {success:0, error:0, busy:0, budget:0};
  const outputBytes: Counters = {...calls};
  const buckets = boundsMs.map(le => ({le, count:0}));
  let count = 0, sum = 0;

  function onMetric(metric:CallMetric) {
    if (!metric || typeof metric !== 'object') return;
    const {outcome, durationMs, outputBytes:bytes} = metric;
    // Do not coerce values or use caller-provided strings as label names.
    if (!outcomes.includes(outcome) || !Number.isSafeInteger(durationMs) || durationMs < 0 ||
        !Number.isSafeInteger(bytes) || bytes < 0) return;
    calls[outcome] = add(calls[outcome], 1);
    outputBytes[outcome] = add(outputBytes[outcome], bytes);
    count = add(count, 1);
    sum = add(sum, durationMs);
    for (const bucket of buckets) {
      if (durationMs <= bucket.le) bucket.count = add(bucket.count, 1);
    }
  }

  function snapshot(): FacetMetricsSnapshot {
    return {
      calls:{...calls}, outputBytes:{...outputBytes},
      durationMs:{count, sum, buckets:buckets.map(bucket => ({...bucket}))}
    };
  }

  function prometheus() {
    const lines = [
      '# HELP facetsieve_calls_total Known tool calls by outcome.',
      '# TYPE facetsieve_calls_total counter',
      ...outcomes.map(key => `facetsieve_calls_total{outcome="${key}"} ${calls[key]}`),
      '# HELP facetsieve_output_bytes_total Compact content bytes including errors and structured copies.',
      '# TYPE facetsieve_output_bytes_total counter',
      ...outcomes.map(key => `facetsieve_output_bytes_total{outcome="${key}"} ${outputBytes[key]}`),
      '# HELP facetsieve_call_duration_seconds Known tool call duration across all outcomes.',
      '# TYPE facetsieve_call_duration_seconds histogram',
      ...buckets.map(b => `facetsieve_call_duration_seconds_bucket{le="${b.le / 1000}"} ${b.count}`),
      `facetsieve_call_duration_seconds_bucket{le="+Inf"} ${count}`,
      `facetsieve_call_duration_seconds_sum ${sum / 1000}`,
      `facetsieve_call_duration_seconds_count ${count}`
    ];
    return lines.join('\n') + '\n';
  }

  return {onMetric, snapshot, prometheus};
}
