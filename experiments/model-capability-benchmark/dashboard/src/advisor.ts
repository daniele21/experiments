import type { ComparisonScope, DecisionModelSummary } from './types';
import { capSummary, finite, measures } from './insights.ts';
import { overallPaired, type OverallPaired } from './insightStats.ts';

/** Strip the suite prefix so presets apply to Core and Advanced alike. */
export const baseCap = (cap: string) => cap.replace(/^advanced-(?:v2-)?/, '');

/** Unlisted capabilities count as 'Normal' (equal weights = official score). */
export const DEFAULT_WEIGHT = 2;

export const PRESETS: Array<{ id: string; name: string; hint: string; weights: Record<string, number> }> = [
  { id: 'balanced', name: 'Balanced', hint: 'Every capability counts the same (official score).', weights: {} },
  { id: 'extraction', name: 'Data extraction', hint: 'Valid JSON first, then routing.', weights: { 'structured-output': 3, 'intent-classification': 1, 'oos-calibration': 1, 'qa-abstention': 0, 'mathematical-reasoning': 0 } },
  { id: 'support', name: 'Support assistant', hint: 'Grounded answers, knowing when to abstain, routing.', weights: { 'qa-abstention': 3, 'oos-calibration': 2, 'intent-classification': 2, 'structured-output': 1, 'mathematical-reasoning': 0 } },
  { id: 'routing', name: 'Intent routing', hint: 'Classify requests and reject out-of-scope ones.', weights: { 'intent-classification': 3, 'oos-calibration': 3, 'structured-output': 1, 'qa-abstention': 0, 'mathematical-reasoning': 0 } },
  { id: 'reasoning', name: 'Reasoning', hint: 'Math & logic, with structured output.', weights: { 'mathematical-reasoning': 3, 'structured-output': 1, 'qa-abstention': 1, 'intent-classification': 0, 'oos-calibration': 0 } },
];

/** Resolve a preset (or custom weights keyed by base id) to the suite's capability ids. */
export function resolveWeights(scope: ComparisonScope, byBase: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.keys(scope.expected_cases).map(c => [c, byBase[baseCap(c)] ?? DEFAULT_WEIGHT]));
}

export interface AdvisorInput { weights: Record<string, number>; maxMemory: number | null; maxP50: number | null; floor: number | null }
export interface AdvisorRow {
  model: DecisionModelSummary;
  score: number;
  caps: Array<{ cap: string; quality: number; weight: number }>;
  p50: number | null;
  memory: number | null;
  /** Paired weighted difference vs the top configuration (top − this ≥ 0 means worse). */
  vsTop: OverallPaired | null;
  tied: boolean;
  strongest: string | null;
  weakest: string | null;
}
export interface AdvisorResult {
  ranked: AdvisorRow[];
  excluded: Array<{ model: DecisionModelSummary; reason: string }>;
  alternative: { row: AdvisorRow; why: string } | null;
}

export function advise(scope: ComparisonScope, models: DecisionModelSummary[], input: AdvisorInput, label: (cap: string) => string = c => c): AdvisorResult {
  const active = Object.entries(input.weights).filter(([c, w]) => w > 0 && Object.hasOwn(scope.expected_cases, c));
  const total = active.reduce((s, [, w]) => s + w, 0);
  const excluded: AdvisorResult['excluded'] = [];
  const rows: AdvisorRow[] = [];
  if (!total) return { ranked: [], excluded: models.map(model => ({ model, reason: 'No capability has a weight above zero' })), alternative: null };
  for (const model of models) {
    const caps = active.map(([cap, weight]) => ({ cap, weight, quality: capSummary(scope, model.model_signature, cap)?.normalized_quality_score }));
    if (caps.some(c => !finite(c.quality))) { excluded.push({ model, reason: 'Missing a score on a weighted capability' }); continue; }
    const v = measures(scope, model, 'all');
    if (input.maxMemory != null) {
      if (!finite(v.memory)) { excluded.push({ model, reason: 'Peak memory not recorded' }); continue; }
      if (v.memory > input.maxMemory) { excluded.push({ model, reason: `Peak memory ${v.memory.toFixed(1)} GiB > ${input.maxMemory} GiB` }); continue; }
    }
    if (input.maxP50 != null) {
      if (!finite(v.p50)) { excluded.push({ model, reason: 'Latency not recorded' }); continue; }
      if (v.p50 > input.maxP50) { excluded.push({ model, reason: `P50 ${v.p50.toFixed(1)} s > ${input.maxP50} s` }); continue; }
    }
    const scored = caps as Array<{ cap: string; weight: number; quality: number }>;
    const low = scored.filter(c => input.floor != null && c.quality < input.floor);
    if (low.length) { excluded.push({ model, reason: `Below ${input.floor} on ${low.map(c => label(c.cap)).join(', ')}` }); continue; }
    const byQuality = [...scored].sort((a, b) => b.quality - a.quality);
    rows.push({
      model, caps: scored, score: scored.reduce((s, c) => s + c.weight * c.quality, 0) / total,
      p50: finite(v.p50) ? v.p50 : null, memory: finite(v.memory) ? v.memory : null, vsTop: null, tied: false,
      strongest: byQuality.length > 1 ? byQuality[0].cap : null, weakest: byQuality.length > 1 ? byQuality[byQuality.length - 1].cap : null,
    });
  }
  rows.sort((a, b) => b.score - a.score);
  const top = rows[0];
  if (top) {
    top.tied = true;
    for (const r of rows.slice(1)) {
      r.vsTop = overallPaired(scope, r.model.model_signature, top.model.model_signature, 'all', input.weights);
      r.tied = !!r.vsTop && !r.vsTop.significant;
    }
  }
  // A cheaper choice that is statistically as good as the top one.
  let alternative: AdvisorResult['alternative'] = null;
  if (top) for (const r of rows.slice(1).filter(x => x.tied)) {
    const faster = r.p50 != null && top.p50 != null && r.p50 <= top.p50 * 0.67;
    const lighter = r.memory != null && top.memory != null && r.memory <= top.memory * 0.8;
    if (!faster && !lighter) continue;
    const why = [faster ? `${(top.p50! / r.p50!).toFixed(1)}× faster at P50` : '', lighter ? `${(top.memory! - r.memory!).toFixed(1)} GiB less peak memory` : ''].filter(Boolean).join(' and ');
    alternative = { row: r, why };
    break;
  }
  return { ranked: rows, excluded, alternative };
}
