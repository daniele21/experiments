import assert from 'node:assert/strict';
import test from 'node:test';
import { advise, PRESETS, resolveWeights } from './advisor.ts';
import type { BinaryEvidence, ComparisonScope, DecisionModelSummary } from './types';

const N = 40;
const ev = (model: string, cap: string, correct: number): BinaryEvidence => ({
  model_signature: model, model_key: model, capability_id: cap, benchmark_signature: 'b-' + cap, metric: 'accuracy', metric_matches_primary: true,
  outcomes: Object.fromEntries(Array.from({ length: N }, (_, i) => ['c' + i, i < correct ? 1 : 0])), ci95: null, difficulty: [],
});
const model = (sig: string, p50: number, memGiB: number | null): DecisionModelSummary => ({
  model_signature: sig, model_key: sig, overall_quality_score: 0, latency_p50_ms: p50 * 1000,
  resource_summary: memGiB == null ? {} : { process_rss_bytes_peak: memGiB * 1073741824 },
}) as unknown as DecisionModelSummary;
// big: strong at structured output, slow and heavy; small: nearly as good, fast and light; weak: poor at structured output.
const correct: Record<string, Record<string, number>> = {
  big: { 'structured-output': 38, 'mathematical-reasoning': 30 },
  small: { 'structured-output': 37, 'mathematical-reasoning': 10 },
  weak: { 'structured-output': 15, 'mathematical-reasoning': 35 },
};
const models = [model('big', 9, 30), model('small', 1, 6), model('weak', 2, null)];
const scope = {
  scope: 'core', expected_cases: { 'structured-output': N, 'mathematical-reasoning': N },
  decision: {
    model_summaries: models,
    capability_summaries: Object.entries(correct).flatMap(([sig, caps]) => Object.entries(caps).map(([cap, c]) => ({ model_signature: sig, capability_id: cap, normalized_quality_score: c / N * 100 }))),
  },
  binary_evidence: Object.entries(correct).flatMap(([sig, caps]) => Object.entries(caps).map(([cap, c]) => ev(sig, cap, c))),
} as unknown as ComparisonScope;

test('weights change the ranking and suggest a cheaper tied alternative', () => {
  const extraction = resolveWeights(scope, PRESETS.find(p => p.id === 'extraction')!.weights);
  assert.deepEqual(extraction, { 'structured-output': 3, 'mathematical-reasoning': 0 });
  const r = advise(scope, models, { weights: extraction, maxMemory: null, maxP50: null, floor: null });
  assert.deepEqual(r.ranked.map(x => x.model.model_signature), ['big', 'small', 'weak']);
  assert.equal(r.ranked[1].tied, true);
  assert.equal(r.ranked[2].tied, false);
  assert.equal(r.alternative?.row.model.model_signature, 'small');
  assert.match(r.alternative!.why, /9\.0× faster/);
  const reasoning = advise(scope, models, { weights: resolveWeights(scope, PRESETS.find(p => p.id === 'reasoning')!.weights), maxMemory: null, maxP50: null, floor: null });
  // Math weighs 3×: 'small' (25 on math) drops to last despite its structured-output score.
  assert.deepEqual(reasoning.ranked.map(x => x.model.model_signature), ['big', 'weak', 'small']);
});

test('constraints exclude configurations with an explicit reason', () => {
  const weights = resolveWeights(scope, {});
  const r = advise(scope, models, { weights, maxMemory: 16, maxP50: null, floor: null });
  assert.deepEqual(r.ranked.map(x => x.model.model_signature), ['small']);
  assert.deepEqual(r.excluded.map(x => [x.model.model_signature, x.reason]), [['big', 'Peak memory 30.0 GiB > 16 GiB'], ['weak', 'Peak memory not recorded']]);
  const floor = advise(scope, models, { weights, maxMemory: null, maxP50: null, floor: 50 });
  assert.deepEqual(floor.ranked.map(x => x.model.model_signature), ['big']);
  assert.equal(advise(scope, models, { weights: { 'structured-output': 0, 'mathematical-reasoning': 0 }, maxMemory: null, maxP50: null, floor: null }).ranked.length, 0);
});
