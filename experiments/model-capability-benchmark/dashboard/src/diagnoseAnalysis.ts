import type { ComparisonScope, DecisionModelSummary } from './types';
import { CATEGORIES, capSummary, diagnosticSummary, finite } from './insights.ts';
import { overallPaired } from './insightStats.ts';

/* ───────────── Reasoning budget sweep ───────────── */

/** Configurations derived from one source model that differ only by recorded reasoning budget. */
export interface BudgetGroup { source: string; models: DecisionModelSummary[] }

export function budgetGroups(scope: ComparisonScope): BudgetGroup[] {
  const groups = new Map<string, DecisionModelSummary[]>();
  for (const m of scope.decision.model_summaries) {
    if (!finite(m.reasoning_budget) || !m.source_model_signature) continue;
    groups.set(m.source_model_signature, [...(groups.get(m.source_model_signature) ?? []), m]);
  }
  return [...groups.entries()]
    .map(([source, models]) => ({ source, models: models.sort((a, b) => a.reasoning_budget! - b.reasoning_budget!) }))
    .filter(g => new Set(g.models.map(m => m.reasoning_budget)).size >= 2);
}

export interface BudgetPoint {
  model: DecisionModelSummary;
  budget: number;
  /** 0–100 quality for the capability (or the official equal-weight overall score). */
  quality: number | null;
  /** 95% interval for a single capability (binary evidence), null for the overall score. */
  low: number | null;
  high: number | null;
  n: number | null;
  failures: Record<string, number>;
  tokensPerCase: number | null;
  secondsPerCorrect: number | null;
  /** Paired B − A against the best budget (pp); null when this is the best or not comparable. */
  vsBest: { delta: number; low: number; high: number; significant: boolean } | null;
}

export interface BudgetSeries {
  cap: string;
  points: BudgetPoint[];
  best: BudgetPoint | null;
  /** Smallest budget whose quality is not significantly below the best budget (paired test). */
  enough: BudgetPoint | null;
  /** Best minus worst quality across budgets, in points. */
  spread: number | null;
  /** True when the worst budget is significantly below the best one. */
  sensitive: boolean;
}

export function budgetSeries(scope: ComparisonScope, models: DecisionModelSummary[], cap: string): BudgetSeries {
  const points: BudgetPoint[] = models.map(m => {
    const evidence = cap === 'all' ? null : scope.binary_evidence.find(e => e.model_signature === m.model_signature && e.capability_id === cap);
    const quality = cap === 'all' ? m.overall_quality_score : capSummary(scope, m.model_signature, cap)?.normalized_quality_score ?? null;
    const ci = evidence?.metric_matches_primary && evidence.ci95 ? evidence.ci95 : null;
    const d = diagnosticSummary(scope, m.model_signature, cap);
    const failures = Object.fromEntries(Object.entries(d?.error_counts ?? {}).filter(([k, v]) => k !== 'correct' && v > 0));
    return {
      model: m, budget: m.reasoning_budget!, quality: finite(quality) ? quality : null,
      low: ci ? ci[0] * 100 : null, high: ci ? ci[1] * 100 : null, n: d?.n ?? null, failures,
      tokensPerCase: d && d.output_tokens_total != null && d.output_tokens_observed === d.n ? d.output_tokens_total / d.n : null,
      secondsPerCorrect: d?.seconds_per_correct ?? null, vsBest: null,
    };
  });
  const scored = points.filter(p => p.quality != null);
  // Ties go to the smaller budget: it delivers the same quality for less work.
  const best = scored.reduce<BudgetPoint | null>((top, p) => !top || p.quality! > top.quality! ? p : top, null);
  if (best) for (const p of points) {
    if (p === best) continue;
    const paired = overallPaired(scope, best.model.model_signature, p.model.model_signature, cap);
    if (paired) p.vsBest = { delta: paired.delta, low: paired.low, high: paired.high, significant: paired.significant };
  }
  const enough = best ? points.find(p => p === best || (p.vsBest && !p.vsBest.significant)) ?? best : null;
  const qualities = scored.map(p => p.quality!);
  const worst = scored.reduce<BudgetPoint | null>((low, p) => !low || p.quality! < low.quality! ? p : low, null);
  return {
    cap, points, best, enough,
    spread: qualities.length ? Math.max(...qualities) - Math.min(...qualities) : null,
    sensitive: !!worst && worst !== best && !!worst.vsBest?.significant && worst.vsBest.delta < 0,
  };
}

/* ───────────── Failure modes ───────────── */

export const FAILURE_KEYS = CATEGORIES.map(([k]) => k).filter(k => k !== 'correct');
/** Failures that come from the form of the response rather than its content. */
export const FORMAT_KEYS = ['invalid_output', 'truncated'];
export const INFRA_KEYS = ['timeout', 'technical'];

export interface FailureCell { cap: string; n: number; failures: Record<string, number>; total: number }
export interface FailureRow {
  model: DecisionModelSummary;
  cells: FailureCell[];
  n: number;
  total: number;
  byCategory: Record<string, number>;
  /** Share of failures due to format/truncation rather than a wrong answer. */
  formatShare: number | null;
}

export function failureMatrix(scope: ComparisonScope, models: DecisionModelSummary[]): FailureRow[] {
  const caps = Object.keys(scope.expected_cases);
  const cells = scope.diagnostics?.schema_version === '1' ? scope.diagnostics.cells : [];
  return models.flatMap(model => {
    const row: FailureCell[] = [];
    for (const cap of caps) {
      const cell = cells.find(c => c.model_signature === model.model_signature && c.capability_id === cap);
      if (!cell || cell.summary.n !== scope.expected_cases[cap]) continue;
      const failures: Record<string, number> = {};
      for (const k of FAILURE_KEYS) if ((cell.summary.error_counts[k] ?? 0) > 0) failures[k] = cell.summary.error_counts[k];
      row.push({ cap, n: cell.summary.n, failures, total: Object.values(failures).reduce((a, b) => a + b, 0) });
    }
    if (!row.length) return [];
    const byCategory: Record<string, number> = {};
    for (const c of row) for (const [k, v] of Object.entries(c.failures)) byCategory[k] = (byCategory[k] ?? 0) + v;
    const total = row.reduce((a, c) => a + c.total, 0);
    const format = FORMAT_KEYS.reduce((a, k) => a + (byCategory[k] ?? 0), 0);
    return [{ model, cells: row, n: row.reduce((a, c) => a + c.n, 0), total, byCategory, formatShare: total ? format / total : null }];
  });
}

/** Scope-wide totals per failure category, largest first. */
export function failureTotals(rows: FailureRow[]): Array<{ key: string; count: number; share: number }> {
  const totals: Record<string, number> = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.byCategory)) totals[k] = (totals[k] ?? 0) + v;
  const all = Object.values(totals).reduce((a, b) => a + b, 0);
  return Object.entries(totals).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count, share: all ? count / all : 0 }));
}

/* ───────────── Output length vs correctness ───────────── */

export interface LengthCell { cap: string; correct: number; wrong: number; medianCorrect: number; medianWrong: number; ratio: number }
export interface LengthRow { model: DecisionModelSummary; cells: LengthCell[]; ratio: number | null }

const median = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b); const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };

/**
 * Median output tokens of wrong vs correct answers per capability (≥ `min` of each).
 * Ratio > 1: wrong answers are longer (overthinking, loops); < 1: shorter (gives up, too little thinking).
 * Only valid answers with a recorded token count are used.
 */
export function lengthSignal(scope: ComparisonScope, models: DecisionModelSummary[], min = 5): LengthRow[] {
  const cells = scope.diagnostics?.schema_version === '1' ? scope.diagnostics.cells : [];
  return models.flatMap(model => {
    const out: LengthCell[] = [];
    for (const cell of cells.filter(c => c.model_signature === model.model_signature)) {
      const ok: number[] = [], ko: number[] = [];
      for (const c of Object.values(cell.cases)) {
        if (!finite(c.output_tokens) || c.output_tokens <= 0) continue;
        if (c.correct) ok.push(c.output_tokens); else if (c.category === 'wrong_answer') ko.push(c.output_tokens);
      }
      if (ok.length < min || ko.length < min) continue;
      const mc = median(ok), mw = median(ko);
      out.push({ cap: cell.capability_id, correct: ok.length, wrong: ko.length, medianCorrect: mc, medianWrong: mw, ratio: mw / mc });
    }
    if (!out.length) return [];
    // Geometric mean keeps 2× and 0.5× symmetric.
    const ratio = Math.exp(out.reduce((s, c) => s + Math.log(c.ratio), 0) / out.length);
    return [{ model, cells: out, ratio }];
  });
}
