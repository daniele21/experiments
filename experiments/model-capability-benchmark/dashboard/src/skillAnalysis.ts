import type { ComparisonScope, DecisionModelSummary, SkillMeta, SkillPayload, SkillProfile, SkillRow } from './types';

const DATASET_BY_PREFIX: Record<string, [string, string]> = {
  struct: ['advanced-v2-structured-output', 'advanced-v2-structured'], qa: ['advanced-v2-qa-abstention', 'advanced-v2-qa'],
  math: ['advanced-v2-mathematical-reasoning', 'advanced-v2-math'], intent: ['advanced-v2-intent-classification', 'advanced-v2-intent'],
  oos: ['advanced-v2-oos-calibration', 'advanced-v2-oos'], code: ['advanced-v2-coding', 'advanced-v2-coding'],
};

/** Capability and Error Analysis case key (`dataset:sample`) of an Advanced v2 sample id. */
export function caseLocation(sampleId: string): { cap: string; key: string } | null {
  const [, prefix = '', number = ''] = sampleId.split('-');
  const hit = DATASET_BY_PREFIX[prefix];
  if (!hit) return null;
  // Extended cases (17-32) live in the advanced-v2x-* datasets.
  const dataset = Number(number) > 16 ? hit[1].replace('advanced-v2-', 'advanced-v2x-') : hit[1];
  return { cap: hit[0], key: `${dataset}:${sampleId}` };
}

export const caseLabel = (sampleId: string) => sampleId.replace(/^adv2-/, '').replace('struct-', 'structured-');

export interface SkillMatrixRow { model: DecisionModelSummary; profile: SkillProfile; bySkill: Record<string, SkillRow> }

/** Profiled configurations in the scope's quality order. */
export function skillMatrix(scope: ComparisonScope): SkillMatrixRow[] {
  const payload = scope.skills;
  if (!payload) return [];
  const profiles = new Map(payload.profiles.map(p => [p.model_signature, p]));
  return [...scope.decision.model_summaries]
    .sort((a, b) => (b.overall_quality_score ?? -1) - (a.overall_quality_score ?? -1))
    .flatMap(model => {
      const profile = profiles.get(model.model_signature);
      return profile ? [{ model, profile, bySkill: Object.fromEntries(profile.skills.map(r => [r.skill, r])) }] : [];
    });
}

export interface SkillSpread { skill: SkillMeta; best: SkillMatrixRow; worst: SkillMatrixRow; spread: number }

/** Skills that separate the profiled configurations most (max − min score), ignoring tiny samples. */
export function separatingSkills(payload: SkillPayload, rows: SkillMatrixRow[], minCases = 4): SkillSpread[] {
  if (rows.length < 2) return [];
  return payload.skills.flatMap(skill => {
    const scored = rows.filter(r => (r.bySkill[skill.id]?.n ?? 0) >= minCases && r.bySkill[skill.id].score != null);
    if (scored.length < 2) return [];
    const sorted = [...scored].sort((a, b) => b.bySkill[skill.id].score! - a.bySkill[skill.id].score!);
    const best = sorted[0], worst = sorted[sorted.length - 1];
    return [{ skill, best, worst, spread: best.bySkill[skill.id].score! - worst.bySkill[skill.id].score! }];
  }).sort((a, b) => b.spread - a.spread);
}

/** Skills on which every profiled configuration scores at least `ceiling`: they no longer discriminate. */
export function saturatedSkills(payload: SkillPayload, rows: SkillMatrixRow[], ceiling = 0.9): SkillMeta[] {
  if (!rows.length) return [];
  return payload.skills.filter(s => rows.every(r => (r.bySkill[s.id]?.score ?? 0) >= ceiling));
}

export interface TwinRow { id: string; note: string; cases: [string, string]; cells: Array<{ row: SkillMatrixRow; outcomes: [number, number] | null }>; gaps: number }

export function twinTable(payload: SkillPayload, rows: SkillMatrixRow[]): TwinRow[] {
  return payload.twins.map(t => {
    const cells = rows.map(row => ({ row, outcomes: row.profile.twins.find(x => x.twin === t.id)?.outcomes ?? null }));
    return { id: t.id, note: t.note ?? '', cases: t.cases, cells, gaps: cells.filter(c => c.outcomes && c.outcomes[0] !== c.outcomes[1]).length };
  });
}
