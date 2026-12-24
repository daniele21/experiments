import { useEffect, useState } from 'react';

/** Local-only per-case evidence built by `uv run model-bench case-evidence`. */
export interface CaseMetric { name: string; value: number | null; primary: boolean }
export interface CaseEvidence {
  input: unknown;
  prompt_id: string | null;
  reference: unknown;
  label_count?: number | null;
  task?: string;
  run_id: string | null;
  attempt: number;
  timestamp_utc?: string;
  expected: unknown;
  prediction: unknown;
  evaluation_valid: boolean | null;
  evaluation_error: string | null;
  metrics: CaseMetric[];
  output: string | null;
  output_chars: number;
  reasoning: string | null;
  reasoning_chars: number;
  normalized_output: unknown;
  finish_reason: string | null;
  inference_valid: boolean | null;
  error_kind: string | null;
  error_message: string | null;
  latency_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
}
export interface ModelCaseEvidence {
  schema_version: string;
  model_signature: string;
  model_key: string | null;
  capabilities: Record<string, { scope: string; benchmark_signature: string; expected_cases: number; cases: Record<string, CaseEvidence> }>;
}
export interface CaseEvidenceIndex {
  schema_version: string;
  generated_at_utc: string;
  bundle_generated_at_utc?: string;
  prompts: Record<string, string>;
  models: Record<string, { file: string; model_key: string | null; capabilities: string[] }>;
}

export type Loadable<T> = { status: 'loading' } | { status: 'missing'; reason: string } | { status: 'ready'; data: T };

const BASE = '/__mcb_cases/';
let indexPromise: Promise<CaseEvidenceIndex | null> | null = null;
const modelPromises = new Map<string, Promise<ModelCaseEvidence | null>>();

async function fetchJson<T>(name: string): Promise<T | null> {
  try {
    const response = await fetch(BASE + name, { cache: 'no-store' });
    if (!response.ok) return null;
    return await response.json() as T;
  } catch {
    return null;
  }
}

export function loadIndex(): Promise<CaseEvidenceIndex | null> {
  indexPromise ??= fetchJson<CaseEvidenceIndex>('index.json');
  return indexPromise;
}

export async function loadModel(signature: string): Promise<ModelCaseEvidence | null> {
  const index = await loadIndex();
  const entry = index?.models[signature];
  if (!entry) return null;
  let promise = modelPromises.get(signature);
  if (!promise) {
    promise = fetchJson<ModelCaseEvidence>(entry.file);
    modelPromises.set(signature, promise);
  }
  return promise;
}

export const MISSING_HELP = 'Case inputs and outputs are local-only. Build them with `uv run model-bench case-evidence` from the benchmark folder, then open the dashboard with `npm run dev`.';

export function useCaseIndex(): Loadable<CaseEvidenceIndex> {
  const [state, setState] = useState<Loadable<CaseEvidenceIndex>>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    loadIndex().then(index => { if (alive) setState(index ? { status: 'ready', data: index } : { status: 'missing', reason: MISSING_HELP }); });
    return () => { alive = false; };
  }, []);
  return state;
}

export function useModelEvidence(signature: string | null): Loadable<ModelCaseEvidence> {
  const [state, setState] = useState<{ key: string | null; value: Loadable<ModelCaseEvidence> }>({ key: null, value: { status: 'loading' } });
  useEffect(() => {
    if (!signature) return;
    let alive = true;
    loadModel(signature).then(data => {
      if (alive) setState({ key: signature, value: data ? { status: 'ready', data } : { status: 'missing', reason: MISSING_HELP } });
    });
    return () => { alive = false; };
  }, [signature]);
  return state.key === signature ? state.value : { status: 'loading' };
}

/** Load several models' evidence (for the same-case-across-models view). */
export function useManyModelEvidence(signatures: string[]): Record<string, ModelCaseEvidence | null> {
  const key = signatures.join('|');
  const [state, setState] = useState<{ key: string; value: Record<string, ModelCaseEvidence | null> }>({ key: '', value: {} });
  useEffect(() => {
    let alive = true;
    Promise.all(signatures.map(async s => [s, await loadModel(s)] as const)).then(rows => {
      if (alive) setState({ key, value: Object.fromEntries(rows) });
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? state.value : {};
}

/** Stable JSON for comparing expected vs predicted values field by field. */
export function fieldDiff(expected: unknown, prediction: unknown): Array<{ field: string; expected: unknown; prediction: unknown; match: boolean }> | null {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isObj(expected) || !isObj(prediction)) return null;
  const fields = Array.from(new Set([...Object.keys(expected), ...Object.keys(prediction)])).sort();
  return fields.map(field => {
    const e = expected[field], p = prediction[field];
    return { field, expected: e, prediction: p, match: JSON.stringify(e) === JSON.stringify(p) };
  });
}

export function pretty(value: unknown): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

/** Heuristic hint for a failed case; descriptive, never overrides the evaluator verdict. */
export function failureHint(c: CaseEvidence): string | null {
  if (c.finish_reason === 'length') return 'Output was cut at the token limit before a final answer.';
  if (c.error_kind === 'timeout') return 'The request timed out.';
  if (c.error_kind && c.error_kind !== 'invalid_response') return `Inference error (${c.error_kind}).`;
  if (c.inference_valid === false || c.evaluation_valid === false) return 'The response could not be parsed into the required structure.';
  const norm = (v: unknown) => String(typeof v === 'object' ? JSON.stringify(v) : v ?? '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  const exp = c.expected, pred = c.prediction;
  const unwrap = (v: unknown) => (typeof v === 'object' && v !== null && 'answer' in (v as Record<string, unknown>)) ? (v as Record<string, unknown>).answer : v;
  const e = norm(unwrap(exp)), p = norm(unwrap(pred));
  if (e && p && e !== p && (p.startsWith(e) || p.endsWith(e) || p.includes(e))) return 'The prediction contains the expected answer plus extra text (e.g. units). Possibly a strict-matching artefact — check the evaluator.';
  if (typeof exp === 'object' && typeof pred === 'object') return 'Structured answer differs in one or more fields — see the field comparison.';
  return null;
}
