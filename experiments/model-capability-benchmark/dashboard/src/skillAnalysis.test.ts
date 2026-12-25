import assert from 'node:assert/strict';
import test from 'node:test';
import { caseLabel, caseLocation, saturatedSkills, separatingSkills, skillMatrix, twinTable } from './skillAnalysis.ts';
import type { ComparisonScope, DecisionModelSummary, SkillPayload, SkillRow } from './types';

const row = (skill: string, correct: number, n: number): SkillRow => ({
  skill, n, correct, score: correct / n, ci95: null, rest_score: null, lift: null, n_adjusted: n, expected_score: null,
  adjusted_lift: null, p_weak: 1, p_strong: 1, signal: 'inconclusive', by_capability: {}, failed_cases: [], failed_capabilities: [],
});
const payload: SkillPayload = {
  taxonomy_id: 't', taxonomy_version: '1', min_cases_for_signal: 4, signal_policy: '',
  skills: [
    { id: 'abstention', label: 'Abstention', description: '', n_cases: 7, capabilities: [] },
    { id: 'routing', label: 'Routing', description: '', n_cases: 16, capabilities: [] },
    { id: 'tiny', label: 'Tiny', description: '', n_cases: 3, capabilities: [] },
  ],
  case_skills: {}, twins: [{ id: 'ledger', cases: ['adv2-struct-01', 'adv2-code-03'], note: 'n' }],
  profiles: [
    { model_signature: 'small', n: 48, overall: 0.3, skills: [row('abstention', 0, 7), row('routing', 15, 16), row('tiny', 3, 3)], twins: [{ twin: 'ledger', cases: ['adv2-struct-01', 'adv2-code-03'], outcomes: [0, 0], pattern: 'neither' }] },
    { model_signature: 'big', n: 48, overall: 0.6, skills: [row('abstention', 6, 7), row('routing', 16, 16), row('tiny', 0, 3)], twins: [{ twin: 'ledger', cases: ['adv2-struct-01', 'adv2-code-03'], outcomes: [0, 1], pattern: 'second_only' }] },
  ],
  insights: [],
};
const model = (sig: string, q: number) => ({ model_signature: sig, overall_quality_score: q }) as DecisionModelSummary;
const scope = { skills: payload, decision: { model_summaries: [model('small', 29), model('big', 62), model('unprofiled', 99)] } } as unknown as ComparisonScope;

test('case locations map sample ids to capability and Error Analysis keys', () => {
  assert.deepEqual(caseLocation('adv2-struct-06'), { cap: 'advanced-v2-structured-output', key: 'advanced-v2-structured:adv2-struct-06' });
  assert.deepEqual(caseLocation('adv2-code-03'), { cap: 'advanced-v2-coding', key: 'advanced-v2-coding:adv2-code-03' });
  assert.deepEqual(caseLocation('adv2-qa-20'), { cap: 'advanced-v2-qa-abstention', key: 'advanced-v2x-qa:adv2-qa-20' });
  assert.equal(caseLocation('qa-01'), null);
  assert.equal(caseLabel('adv2-struct-06'), 'structured-06');
});

test('skill matrix keeps only profiled configurations, best first', () => {
  assert.deepEqual(skillMatrix(scope).map(r => r.model.model_signature), ['big', 'small']);
  assert.deepEqual(skillMatrix({ ...scope, skills: undefined }), []);
});

test('separating skills ignore tiny samples; saturated skills are flagged', () => {
  const rows = skillMatrix(scope);
  const spread = separatingSkills(payload, rows);
  assert.deepEqual(spread.map(s => s.skill.id), ['abstention', 'routing']);
  assert.equal(spread[0].best.model.model_signature, 'big');
  assert.ok(Math.abs(spread[0].spread - 6 / 7) < 1e-9);
  assert.deepEqual(saturatedSkills(payload, rows).map(s => s.id), ['routing']);
});

test('twin table counts format dissociations', () => {
  const [twin] = twinTable(payload, skillMatrix(scope));
  assert.equal(twin.gaps, 1);
  assert.deepEqual(twin.cells.map(c => c.outcomes), [[0, 1], [0, 0]]);
});
