import type { BinaryEvidence, ComparisonScope, DecisionModelSummary } from './types';

/**
 * Paired, equal-weight statistics over the aligned binary case evidence.
 *
 * The official overall score is the equal-weight mean of capability scores, so the
 * paired difference is computed the same way: per-capability mean of (B − A) case
 * outcomes, averaged across capabilities. The 95% interval comes from a bootstrap
 * stratified by capability (cases are resampled within each capability), with a
 * fixed seed so the page is deterministic.
 */
export interface OverallPaired {
  n: number;
  capabilities: number;
  /** B − A in percentage points. */
  delta: number;
  low: number;
  high: number;
  significant: boolean;
  /** True when at least one capability uses a diagnostic metric instead of the primary one. */
  diagnostic: boolean;
}

const BOOTSTRAP = 2000;

function rng(seed = 42) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function evidence(scope: ComparisonScope, model: string, cap: string): BinaryEvidence | undefined {
  return scope.binary_evidence.find((e) => e.model_signature === model && e.capability_id === cap);
}

/** Aligned per-case differences (B − A) for one capability, or null when not exactly comparable. */
export function alignedDiffs(a: BinaryEvidence | undefined, b: BinaryEvidence | undefined): number[] | null {
  if (!a || !b) return null;
  if (a.benchmark_signature !== b.benchmark_signature || a.metric !== b.metric || a.capability_id !== b.capability_id) return null;
  const ids = Object.keys(a.outcomes).sort();
  if (!ids.length || ids.length !== Object.keys(b.outcomes).length) return null;
  const diffs: number[] = [];
  for (const id of ids) {
    const l = a.outcomes[id], r = b.outcomes[id];
    if (!(id in b.outcomes) || (l !== 0 && l !== 1) || (r !== 0 && r !== 1)) return null;
    diffs.push(r - l);
  }
  return diffs;
}

/** `weights` (capability → weight ≥ 0) turns the equal-weight mean into a weighted one; zero-weight capabilities are ignored. */
export function overallPaired(scope: ComparisonScope, a: string, b: string, cap = 'all', weights?: Record<string, number>): OverallPaired | null {
  if (a === b) return null;
  const caps = (cap === 'all' ? Object.keys(scope.expected_cases) : [cap]).filter(c => !weights || (weights[c] ?? 0) > 0);
  if (!caps.length) return null;
  const strata: number[][] = [];
  const w: number[] = [];
  let diagnostic = false;
  for (const c of caps) {
    const l = evidence(scope, a, c), r = evidence(scope, b, c);
    const diffs = alignedDiffs(l, r);
    if (!diffs) return null;
    if (!l!.metric_matches_primary || !r!.metric_matches_primary) diagnostic = true;
    strata.push(diffs);
    w.push(weights ? weights[c] : 1);
  }
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const W = w.reduce((s, x) => s + x, 0);
  const delta = strata.reduce((s, d, i) => s + w[i] * mean(d), 0) / W * 100;
  const random = rng();
  const samples = new Float64Array(BOOTSTRAP);
  for (let i = 0; i < BOOTSTRAP; i++) {
    let total = 0;
    for (let j = 0; j < strata.length; j++) {
      const diffs = strata[j];
      let sum = 0;
      for (let k = 0; k < diffs.length; k++) sum += diffs[Math.floor(random() * diffs.length)];
      total += w[j] * sum / diffs.length;
    }
    samples[i] = (total / W) * 100;
  }
  samples.sort();
  const low = samples[Math.floor(BOOTSTRAP * 0.025)], high = samples[Math.ceil(BOOTSTRAP * 0.975) - 1];
  return {
    n: strata.reduce((s, d) => s + d.length, 0), capabilities: strata.length,
    delta, low, high, significant: low > 0 || high < 0, diagnostic,
  };
}

export interface LeaderComparison { leader: string; vsLeader: Map<string, OverallPaired | null> }

/** Compare every configuration against the highest-scoring one. */
export function compareWithLeader(scope: ComparisonScope, models: DecisionModelSummary[]): LeaderComparison | null {
  const ranked = models.filter((m) => typeof m.overall_quality_score === 'number')
    .sort((x, y) => (y.overall_quality_score ?? 0) - (x.overall_quality_score ?? 0));
  const leader = ranked[0];
  if (!leader) return null;
  const vsLeader = new Map<string, OverallPaired | null>();
  for (const m of ranked) {
    if (m.model_signature !== leader.model_signature) vsLeader.set(m.model_signature, overallPaired(scope, leader.model_signature, m.model_signature));
  }
  return { leader: leader.model_signature, vsLeader };
}

/** A configuration is in the top group when it is the leader or not significantly worse than it. */
export function inTopGroup(cmp: LeaderComparison | null, signature: string): boolean {
  if (!cmp) return false;
  if (signature === cmp.leader) return true;
  const p = cmp.vsLeader.get(signature);
  return !!p && !p.significant;
}

export const signed = (n: number, digits = 1) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(digits);

export interface ScoreInterval {
  /** Observed score (0–100), exactly the published one. */
  score: number;
  low: number;
  high: number;
  /** Half-width in points before clamping to [0, 100]. */
  half: number;
  n: number;
}

/**
 * 95% interval for a published score, reflecting only which cases were sampled.
 *
 * Each capability contributes an Agresti–Coull-adjusted variance p̃(1−p̃)/(n+4), with
 * p̃ = (s·n + 2)/(n + 4); the overall score is the equal-weight mean of capability
 * scores, so its variance is the mean of those variances divided by the number of
 * capabilities. For a binary metric this matches a stratified Wilson/Agresti–Coull
 * interval; for bounded non-binary metrics s(1−s) is an upper bound on the variance,
 * so the interval is conservative. The adjustment keeps 0% and 100% scores from
 * collapsing to a zero-width interval. Run-to-run sampling variance is not included.
 */
export function scoreInterval(scope: ComparisonScope, signature: string, cap = 'all'): ScoreInterval | null {
  const model = scope.decision.model_summaries.find((m) => m.model_signature === signature);
  const caps = cap === 'all' ? Object.keys(scope.expected_cases) : [cap];
  if (!model || !caps.length) return null;
  let variance = 0, n = 0;
  for (const c of caps) {
    const s = scope.decision.capability_summaries.find((x) => x.model_signature === signature && x.capability_id === c);
    const score = s?.normalized_quality_score, count = s?.observed_case_count ?? 0;
    if (typeof score !== 'number' || !Number.isFinite(score) || count <= 0) return null;
    const p = Math.min(1, Math.max(0, score / 100));
    const adjusted = (p * count + 2) / (count + 4);
    variance += adjusted * (1 - adjusted) / (count + 4);
    n += count;
  }
  variance /= caps.length * caps.length;
  const score = cap === 'all' ? model.overall_quality_score : scope.decision.capability_summaries.find((x) => x.model_signature === signature && x.capability_id === cap)?.normalized_quality_score;
  if (typeof score !== 'number' || !Number.isFinite(score)) return null;
  const half = 1.96 * Math.sqrt(variance) * 100;
  return { score, low: Math.max(0, score - half), high: Math.min(100, score + half), half, n };
}
