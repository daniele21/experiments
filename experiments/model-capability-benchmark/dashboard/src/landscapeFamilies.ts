import { convexHull, nearbyClusters } from './components/frontierFamilyLayout.ts';

/** A plotted configuration in screen coordinates. */
export interface FamilyPoint { id: string; x: number; y: number; family: string; seriesKey: string; budget: number | null }
export interface FamilyCloud { id: string; family: string; members: FamilyPoint[]; hull: Array<{ x: number; y: number }> }
export interface BudgetLine { id: string; family: string; points: FamilyPoint[] }

/**
 * Envelopes around configurations of the same family. Families with one plotted
 * configuration get none; members far apart on the chart (complete linkage beyond
 * `limit` px) get separate envelopes instead of one cloud spanning the plot.
 */
export function familyClouds(points: FamilyPoint[], limit: number): FamilyCloud[] {
  const byFamily = new Map<string, FamilyPoint[]>();
  for (const p of points) byFamily.set(p.family, [...(byFamily.get(p.family) ?? []), p]);
  return [...byFamily.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([family, members]) =>
    members.length < 2 ? [] : nearbyClusters(members, limit).map((cluster, i) => ({
      id: `cloud:${family}:${i}`, family, members: cluster, hull: convexHull(cluster),
    })));
}

/** One line per base model with two or more requested reasoning budgets, ordered by budget. */
export function budgetLines(points: FamilyPoint[]): BudgetLine[] {
  const bySeries = new Map<string, FamilyPoint[]>();
  for (const p of points) if (p.budget != null && Number.isFinite(p.budget)) bySeries.set(p.seriesKey, [...(bySeries.get(p.seriesKey) ?? []), p]);
  return [...bySeries.entries()].filter(([, ps]) => ps.length >= 2).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, ps]) => ({ id: 'budget:' + key, family: ps[0].family, points: [...ps].sort((a, b) => a.budget! - b.budget!) }));
}
