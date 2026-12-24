import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetGroups, budgetSeries, failureMatrix, failureTotals, lengthSignal } from './diagnoseAnalysis.ts';
import type { BinaryEvidence, ComparisonScope, DecisionModelSummary, DiagnosticCell } from './types';

const N = 40;
const outcomes = (correct: number) => Array.from({ length: N }, (_, i) => (i < correct ? 1 : 0));
const ev = (model: string, cap: string, values: number[]): BinaryEvidence => ({
  model_signature: model, model_key: 'q', capability_id: cap, benchmark_signature: 'b-' + cap, metric: 'accuracy',
  metric_matches_primary: true, outcomes: Object.fromEntries(values.map((v, i) => ['c' + i, v])), ci95: [0.1, 0.9], difficulty: [],
});
const cell = (model: string, cap: string, counts: Record<string, number>): DiagnosticCell => ({
  model_signature: model, capability_id: cap, benchmark_signature: 'b-' + cap, metric: 'accuracy', cases: {},
  summary: { n: N, correct: counts.correct ?? 0, error_counts: counts, output_tokens_total: N * 10, output_tokens_observed: N, seconds_per_correct: 2 } as unknown as DiagnosticCell['summary'],
});
const model = (sig: string, budget: number | undefined, quality: number, source = 'src'): DecisionModelSummary =>
  ({ model_signature: sig, model_key: 'q', reasoning_budget: budget, source_model_signature: budget ? source : undefined, overall_quality_score: quality }) as DecisionModelSummary;

// Budgets 64/128/256 on one capability: 64 is clearly worse, 128 and 256 are statistically tied.
const correct = { b64: 10, b128: 36, b256: 37 };
const models = [model('b256', 256, 92.5), model('b64', 64, 25), model('b128', 128, 90), model('ref', undefined, 95)];
const scope = {
  scope: 'advanced', expected_cases: { x: N },
  decision: {
    model_summaries: models,
    capability_summaries: Object.entries(correct).map(([sig, c]) => ({ model_signature: sig, capability_id: 'x', normalized_quality_score: c / N * 100 })),
  },
  binary_evidence: Object.entries(correct).map(([sig, c]) => ev(sig, 'x', outcomes(c))),
  diagnostics: {
    schema_version: '1', policy: '', models: [],
    cells: [cell('b64', 'x', { correct: 10, wrong_answer: 25, truncated: 5 }), cell('b128', 'x', { correct: 36, wrong_answer: 4 }), cell('b256', 'x', { correct: 37, invalid_output: 3 })],
  },
} as unknown as ComparisonScope;

test('budget groups keep only derived configurations with several budgets, sorted by budget', () => {
  const [group, ...rest] = budgetGroups(scope);
  assert.equal(rest.length, 0);
  assert.deepEqual(group.models.map(m => m.reasoning_budget), [64, 128, 256]);
});

test('budget series finds the smallest budget not significantly worse than the best', () => {
  const series = budgetSeries(scope, budgetGroups(scope)[0].models, 'x');
  assert.equal(series.best?.budget, 256);
  assert.equal(series.enough?.budget, 128);
  assert.equal(series.sensitive, true);
  assert.equal(series.spread, (37 - 10) / N * 100);
  const b64 = series.points[0];
  assert.ok(b64.vsBest && b64.vsBest.significant && b64.vsBest.delta < 0);
  assert.deepEqual(b64.failures, { wrong_answer: 25, truncated: 5 });
  assert.equal(b64.tokensPerCase, 10);
  assert.deepEqual([b64.low, b64.high], [10, 90]);
});

test('failure matrix separates format failures from wrong answers', () => {
  const rows = failureMatrix(scope, models);
  assert.equal(rows.length, 3); // the reference model has no diagnostics
  const b64 = rows.find(r => r.model.model_signature === 'b64')!;
  assert.equal(b64.total, 30);
  assert.equal(b64.formatShare, 5 / 30);
  assert.equal(rows.find(r => r.model.model_signature === 'b128')!.formatShare, 0);
  assert.deepEqual(failureTotals(rows).map(t => [t.key, t.count]), [['wrong_answer', 29], ['truncated', 5], ['invalid_output', 3]]);
});

test('length signal compares median tokens of wrong and correct answers', () => {
  const cases = Object.fromEntries([
    ...Array.from({ length: 6 }, (_, i) => ['ok' + i, { correct: 1, category: 'correct', output_tokens: 100 + i }]),
    ...Array.from({ length: 6 }, (_, i) => ['ko' + i, { correct: 0, category: 'wrong_answer', output_tokens: 300 + i }]),
    ['bad', { correct: 0, category: 'invalid_output', output_tokens: 5000 }],
  ]);
  const s = { ...scope, diagnostics: { schema_version: '1', policy: '', models: [], cells: [{ ...cell('b64', 'x', {}), cases }] } } as unknown as ComparisonScope;
  const [row] = lengthSignal(s, models);
  assert.equal(row.cells[0].medianCorrect, 102.5);
  assert.equal(row.cells[0].medianWrong, 302.5);
  assert.ok(Math.abs(row.ratio! - 302.5 / 102.5) < 1e-9);
  assert.equal(lengthSignal(s, models, 7).length, 0);
});
