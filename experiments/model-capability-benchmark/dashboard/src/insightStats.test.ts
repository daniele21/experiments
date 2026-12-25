import assert from 'node:assert/strict';
import test from 'node:test';
import { alignedDiffs, compareWithLeader, inTopGroup, overallPaired, scoreInterval } from './insightStats.ts';
import type { BinaryEvidence, ComparisonScope, DecisionModelSummary } from './types';

const ev = (model: string, cap: string, outcomes: number[], primary = true): BinaryEvidence => ({
  model_signature: model, model_key: model, capability_id: cap, benchmark_signature: 'sig-' + cap, metric: 'accuracy',
  metric_matches_primary: primary, outcomes: Object.fromEntries(outcomes.map((v, i) => ['case-' + i, v])), ci95: null, difficulty: [],
});
const scope = (evidence: BinaryEvidence[], caps: Record<string, number>, models: Array<[string, number]> = []) => ({
  scope: 'core', expected_cases: caps, binary_evidence: evidence,
  decision: { model_summaries: models.map(([id, q]) => ({ model_signature: id, model_key: id, overall_quality_score: q }) as DecisionModelSummary) },
}) as unknown as ComparisonScope;

test('aligned differences require identical case ids, benchmark and metric', () => {
  assert.deepEqual(alignedDiffs(ev('a', 'x', [1, 0, 1]), ev('b', 'x', [1, 1, 0])), [0, 1, -1]);
  assert.equal(alignedDiffs(ev('a', 'x', [1, 0]), ev('b', 'x', [1, 0, 1])), null);
  assert.equal(alignedDiffs(ev('a', 'x', [1]), { ...ev('b', 'x', [1]), benchmark_signature: 'other' }), null);
  assert.equal(alignedDiffs(ev('a', 'x', [1]), undefined), null);
});

test('overall paired delta is an equal-weight mean across capabilities', () => {
  // Capability x: B gains 1 of 2 cases (+50pp); capability y: no change on 10 cases.
  const s = scope([ev('a', 'x', [0, 1]), ev('b', 'x', [1, 1]), ev('a', 'y', Array(10).fill(1)), ev('b', 'y', Array(10).fill(1))], { x: 2, y: 10 });
  const p = overallPaired(s, 'a', 'b')!;
  assert.equal(p.delta, 25);
  assert.equal(p.n, 12);
  assert.ok(p.low <= p.delta && p.delta <= p.high);
  assert.equal(overallPaired(s, 'a', 'b', 'y')!.delta, 0);
  assert.equal(overallPaired(s, 'a', 'a'), null);
});

test('large consistent gains are significant, identical outcomes are not', () => {
  const s = scope([ev('a', 'x', Array(100).fill(0)), ev('b', 'x', Array(100).fill(1)), ev('c', 'x', Array(100).fill(0))], { x: 100 });
  assert.equal(overallPaired(s, 'a', 'b')!.significant, true);
  const same = overallPaired(s, 'a', 'c')!;
  assert.equal(same.significant, false);
  assert.equal(same.low, 0);
});

test('bootstrap is deterministic and flags diagnostic metrics', () => {
  const s = scope([ev('a', 'x', [1, 0, 1, 0, 1]), ev('b', 'x', [1, 1, 0, 1, 1], false)], { x: 5 });
  assert.deepEqual(overallPaired(s, 'a', 'b'), overallPaired(s, 'a', 'b'));
  assert.equal(overallPaired(s, 'a', 'b')!.diagnostic, true);
});

test('top group contains the leader and configurations not significantly worse', () => {
  const s = scope([
    ev('lead', 'x', Array(100).fill(1)), ev('close', 'x', [...Array(99).fill(1), 0]), ev('far', 'x', Array(100).fill(0)),
  ], { x: 100 }, [['close', 99], ['lead', 100], ['far', 0]]);
  const cmp = compareWithLeader(s, s.decision.model_summaries)!;
  assert.equal(cmp.leader, 'lead');
  assert.equal(inTopGroup(cmp, 'lead'), true);
  assert.equal(inTopGroup(cmp, 'close'), true);
  assert.equal(inTopGroup(cmp, 'far'), false);
  assert.equal(inTopGroup(null, 'lead'), false);
});

test('weighted paired delta follows capability weights and ignores zero weights', () => {
  const s = scope([ev('a', 'x', [0, 1]), ev('b', 'x', [1, 1]), ev('a', 'y', Array(10).fill(1)), ev('b', 'y', Array(10).fill(1))], { x: 2, y: 10 });
  assert.equal(overallPaired(s, 'a', 'b', 'all', { x: 3, y: 1 })!.delta, 37.5);
  const onlyX = overallPaired(s, 'a', 'b', 'all', { x: 1, y: 0 })!;
  assert.equal(onlyX.delta, 50);
  assert.equal(onlyX.capabilities, 1);
  assert.equal(overallPaired(s, 'a', 'b', 'all', { x: 1, y: 1 })!.delta, overallPaired(s, 'a', 'b')!.delta);
});

const summaries = (caps: Record<string, Record<string, [number, number]>>, overall: Record<string, number>) => ({
  scope: 'advanced-v2', expected_cases: Object.fromEntries(Object.keys(Object.values(caps)[0]).map((c) => [c, 16])), binary_evidence: [],
  decision: {
    model_summaries: Object.entries(overall).map(([id, q]) => ({ model_signature: id, model_key: id, overall_quality_score: q })),
    capability_summaries: Object.entries(caps).flatMap(([id, byCap]) => Object.entries(byCap).map(([c, [score, n]]) => ({ model_signature: id, capability_id: c, normalized_quality_score: score, observed_case_count: n }))),
  },
}) as unknown as ComparisonScope;

test('score interval matches an Agresti-Coull interval for one capability', () => {
  const s = summaries({ a: { x: [50, 16] } }, { a: 50 });
  const ci = scoreInterval(s, 'a', 'x')!;
  // p~ = 10/20 = 0.5, se = sqrt(0.25/20) -> half-width 21.9 pp.
  assert.ok(Math.abs(ci.half - 21.91) < 0.05, String(ci.half));
  assert.equal(ci.score, 50);
  assert.equal(ci.n, 16);
});

test('overall interval narrows with more capabilities and keeps the published score', () => {
  const s = summaries({ a: { x: [50, 16], y: [50, 16], z: [50, 16], w: [50, 16] } }, { a: 50 });
  const overall = scoreInterval(s, 'a')!, single = scoreInterval(s, 'a', 'x')!;
  assert.ok(Math.abs(overall.half - single.half / 2) < 1e-9);
  assert.equal(overall.n, 64);
});

test('perfect scores keep a non-zero interval clamped to 100', () => {
  const ci = scoreInterval(summaries({ a: { x: [100, 16] } }, { a: 100 }), 'a', 'x')!;
  assert.equal(ci.high, 100);
  assert.ok(ci.low < 100 && ci.low > 75);
});

test('score interval is null without complete capability evidence', () => {
  assert.equal(scoreInterval(summaries({ a: { x: [50, 0] } }, { a: 50 }), 'a'), null);
  assert.equal(scoreInterval(summaries({ a: { x: [50, 16] } }, { a: 50 }), 'missing'), null);
});
