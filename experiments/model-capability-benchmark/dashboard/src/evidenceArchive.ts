import type { CapabilityCell, ComparisonScope, DashboardModel, DecisionModelSummary, ModelPayload, OverviewPayload, RunPayload } from './types';

export type ArchiveModel = {
  model: DashboardModel;
  summary: DecisionModelSummary | null;
  cells: Array<CapabilityCell & { result_state?: string }>;
};
export type ArchiveFilter = 'all' | 'comparable' | 'historical' | 'partial';

// The archive is a union of published identities, not a projection of the ranking.
export function archiveModels(overview: OverviewPayload, models: Record<string, ModelPayload>, runs: Record<string, RunPayload>): ArchiveModel[] {
  const rows = new Map<string, ArchiveModel>();
  const add = (model: DashboardModel | null | undefined) => {
    if (model && !rows.has(model.model_signature))
      rows.set(model.model_signature, { model, summary: null, cells: [] });
  };
  overview.models.forEach(add);
  Object.values(models).forEach(p => add(p.model));
  Object.values(runs).forEach(p => p.models.forEach(add));
  const addCell = (cell: CapabilityCell & { result_state?: string }) => {
    const row = rows.get(cell.model_signature);
    if (!row) return;
    const key = (c: CapabilityCell) => JSON.stringify([c.run_id,c.capability_id,c.benchmark_signature,c.execution_signature,c.task_id]);
    const old = row.cells.findIndex(c => key(c) === key(cell));
    if (old < 0) row.cells.push(cell);
    else row.cells[old] = {...row.cells[old], ...cell};
  };
  overview.cells.forEach(addCell);
  Object.values(runs).forEach(p => p.cells.forEach(addCell));
  Object.values(models).forEach(p => {
    p.current_cells.forEach(addCell);
    p.history.forEach(addCell);
    const row = rows.get(p.model_signature);
    if (row && p.decision_summary) row.summary = p.decision_summary;
  });
  for (const summary of overview.decision?.model_summaries ?? []) {
    add(summary);
    const row = rows.get(summary.model_signature)!;
    row.summary ??= summary;
  }
  for (const row of rows.values()) row.cells.sort((a,b) => b.completed_at_utc.localeCompare(a.completed_at_utc));
  return [...rows.values()].sort((a,b) => a.model.model_key.localeCompare(b.model.model_key) || a.model.model_signature.localeCompare(b.model.model_signature));
}
export function archiveRuns(overview: OverviewPayload, runs: Record<string, RunPayload>): Array<Record<string, unknown>> {
  const byId = new Map<string, Record<string, unknown>>();
  for (const run of [...overview.runs, ...Object.values(runs).map(p=>p.run)]) {
    if (typeof run.run_id === 'string' && run.run_id) byId.set(run.run_id, {...byId.get(run.run_id),...run});
  }
  return [...byId.values()].sort((a,b) => String(b.completed_at_utc??b.created_at_utc??'').localeCompare(String(a.completed_at_utc??a.created_at_utc??'')) || String(a.run_id).localeCompare(String(b.run_id)));
}
export function archiveStatus(row: ArchiveModel, scope: ComparisonScope) {
  const coverage = scope.coverage.find(c => c.model_signature === row.model.model_signature);
  const comparable = scope.decision.model_summaries.some(m => (m.source_model_signature??m.model_signature) === row.model.model_signature);
  const hasScope = row.cells.some(c => c.profile === scope.profile);
  const partial = !comparable && hasScope && (!!coverage?.issues.some(i=>i.reason==='incomplete_cases') || row.cells.some(c=>c.profile===scope.profile && (c.status==='PARTIAL'||c.status==='FAILED')) || Object.keys(scope.expected_cases).some(cap=>!row.cells.some(c=>c.profile===scope.profile&&c.capability_id===cap)));
  return { comparable, hasScope, partial, coverage };
}
export function matchesArchive(row: ArchiveModel, scope: ComparisonScope, filter: ArchiveFilter) {
  const s = archiveStatus(row,scope);
  return filter==='all' || (filter==='comparable' && s.comparable) || (filter==='historical' && !s.comparable && !s.partial) || (filter==='partial' && s.partial);
}
export function sameRecordedCohort(a: CapabilityCell, b: CapabilityCell) {
  // Signature and count are necessary, not proof of identical observed sample IDs.
  return a.capability_id===b.capability_id && !!a.benchmark_signature && a.benchmark_signature===b.benchmark_signature &&
    a.profile===b.profile && a.primary_metric===b.primary_metric && a.sample_count===b.sample_count;
}

// Capability-level eligibility is independent of complete five-task eligibility.
// Legacy aggregate evidence still needs exact profile, benchmark signature and case counts.
export function capabilityScope(scope: ComparisonScope, raw: OverviewPayload, cap: string): ComparisonScope {
  if (cap==='all' || !scope.legacy_snapshot || !raw.decision) return scope;
  const signature=scope.benchmark_signatures[cap], expected=scope.expected_cases[cap];
  if (!signature || !expected) return scope;
  const summaries=raw.decision.capability_summaries.filter(c=> {
    if(c.capability_id!==cap||c.benchmark_signature!==signature||c.sample_count!==expected||
      c.observed_case_count!==expected||c.normalized_quality_score==null) return false;
    const cell=raw.cells.find(x=>x.model_signature===c.model_signature&&x.run_id===c.run_id&&x.capability_id===cap&&
      x.benchmark_signature===signature&&x.profile===scope.profile&&x.sample_count===expected&&x.primary_value!=null);
    return !!cell && !raw.consolidations?.some(x=>x.model_key===c.model_key&&x.capability_id===cap&&x.generation_policy.mixed_generation);
  });
  const eligible=new Set(summaries.map(c=>c.model_signature));
  return {...scope,decision:{...scope.decision,
    model_summaries:raw.decision.model_summaries.filter(m=>eligible.has(m.model_signature)).map(m=>{ 
      const summary=summaries.find(c=>c.model_signature===m.model_signature)!;
      const cell=raw.cells.find(c=>c.run_id===summary.run_id&&c.model_signature===m.model_signature&&c.capability_id===cap&&c.benchmark_signature===signature);
      const env=m.execution_environments_observed?.find(e=>e.execution_signature===summary.execution_signature)??(m.execution_environment?.execution_signature===summary.execution_signature?m.execution_environment:null);
      return {...m,execution_environment:env,execution_environments_observed:env?[env]:[],resource_summary:{process_cpu_percent_avg:cell?.resource_summary?.process_cpu_percent_avg??null,process_rss_bytes_peak:cell?.resource_summary?.process_rss_bytes_peak??null}};
    }),
    capability_summaries:summaries,
    dataset_summaries:raw.decision.dataset_summaries.filter(d=>d.capability_id===cap&&eligible.has(d.model_signature)),
  }};
}
