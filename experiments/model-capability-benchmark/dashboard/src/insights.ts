import type { ComparisonScope, DecisionModelSummary, DiagnosticCell, DiagnosticCase, DiagnosticSummary } from './types';
export type ScopeId = 'core' | 'advanced' | 'advanced-v2' | 'advanced-v2-extended';
export type Axis = 'p50' | 'p95' | 'weights' | 'memory' | 'cost';
export const AXES: Record<Axis,{label:string;unit:string}> = {
  p50:{label:'Response time · P50',unit:'s'}, p95:{label:'Response time · P95',unit:'s'},
  weights:{label:'Model weights',unit:'GiB'}, memory:{label:'Peak process RSS',unit:'GiB'},
  cost:{label:'Provider cost / 1k cases',unit:'USD'},
};
export const SLA_SECONDS = [1,2,5,10,20,30,40,60,120,240,600];
export const CATEGORIES = [
  ['correct','Correct','#29947a'],['wrong_answer','Wrong answer','#d7a24a'],
  ['invalid_output','Invalid output','#dd746d'],['truncated','Truncated','#a65f90'],
  ['timeout','Timeout','#8173ba'],['technical','Technical','#64748b'],['unknown_failure','Unknown','#b4bdcb'],
] as const;
export const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
export const gb = (n: unknown) => finite(n) ? n / 1073741824 : null;
export const seconds = (n: unknown) => finite(n) ? n / 1000 : null;
export const format = (n: unknown,digits=1) => finite(n) ? n.toFixed(digits) : '—';
export const percent = (n: unknown) => finite(n) ? (n*100).toFixed(1)+'%' : '—';
export const hardware = (m:DecisionModelSummary) => {
  if(m.execution_environments_observed && m.execution_environments_observed.length>1)return 'Mixed recorded environments';
  const e=m.execution_environments_observed?.[0]??m.execution_environment;
  return e?.cpu_model ? e.cpu_model + (finite(e.total_memory_bytes)?' · '+Math.round(e.total_memory_bytes/1073741824)+' GiB':'') : 'Unknown environment';
};
export function capSummary(scope:ComparisonScope, model:string, cap:string) {
  return scope.decision.capability_summaries.find(c=>c.model_signature===model&&c.capability_id===cap);
}
export function measures(scope:ComparisonScope,m:DecisionModelSummary,cap:string){
  const c=cap==='all'?null:capSummary(scope,m.model_signature,cap);
  const overall=cap==='all';
  return {
    quality:overall?m.overall_quality_score:c?.normalized_quality_score??null,
    p50:seconds(overall?m.latency_p50_ms:c?.latency_p50_ms),
    p95:seconds(overall?m.latency_p95_ms:c?.latency_p95_ms),
    weights:gb(m.artifact_size_bytes),memory:gb(m.resource_summary?.process_rss_bytes_peak),
    cost:(overall?m.provider_cost_status:c?.provider_cost_status)==='complete'?
      (overall?m.provider_cost_per_1k_cases_usd:c?.provider_cost_per_1k_cases_usd)??null:null,
    n:overall?m.observed_case_count:c?.observed_case_count??0,
    invalid:overall?m.failure_count:c?.failure_count??null,
    // Legacy totals may be partial; never label a partial total as a true mean.
    recordedTokens:overall?m.output_tokens_total:c?.output_tokens_total??null,
  };
}
export type Point={model:DecisionModelSummary;quality:number;x:number;isFrontier:boolean};
export function frontier(points: Omit<Point,'isFrontier'>[]):Point[]{
  return points.map(p=>({...p,isFrontier:!points.some(q=>q.x<=p.x&&q.quality>=p.quality&&(q.x<p.x||q.quality>p.quality))}));
}
export function diagnosticCells(scope:ComparisonScope,model:string,cap:string):DiagnosticCell[]{
  if(scope.diagnostics?.schema_version!=='1') return [];
  return scope.diagnostics.cells.filter(c=>c.model_signature===model&&(cap==='all'||c.capability_id===cap));
}
export function diagnosticSummary(scope:ComparisonScope, model:string,cap:string):DiagnosticSummary|null{
  const cells=diagnosticCells(scope,model,cap);
  const expected=cap==='all'?Object.values(scope.expected_cases).reduce((a,b)=>a+b,0):scope.expected_cases[cap];
  if(!cells.length||cells.reduce((n,c)=>n+c.summary.n,0)!==expected)return null;
  return cap==='all'?scope.diagnostics?.models.find(s=>s.model_signature===model)??null:cells[0].summary;
}
export function pairedDiagnostics(a:DiagnosticCell,b:DiagnosticCell){
  if(a.capability_id!==b.capability_id||a.benchmark_signature!==b.benchmark_signature||a.metric!==b.metric)return null;
  const keys=Object.keys(a.cases);
  if(!keys.length||keys.length!==Object.keys(b.cases).length||keys.some(k=>!b.cases[k]))return null;
  let aOnly=0,bOnly=0,both=0,neither=0,extraTokensOnBoth=0,extraTokenN=0;
  for(const key of keys){
    const l=a.cases[key],r=b.cases[key];
    if(l.correct&&r.correct){
      both++;
      if(finite(l.output_tokens)&&finite(r.output_tokens)){extraTokensOnBoth+=r.output_tokens-l.output_tokens;extraTokenN++;}
    } else if(l.correct)aOnly++;
    else if(r.correct)bOnly++;
    else neither++;
  }
  return {n:keys.length,aOnly,bOnly,both,neither,oracle:(both+aOnly+bOnly)/keys.length,
    extraTokensOnBoth:extraTokenN?extraTokensOnBoth/extraTokenN:null,extraTokenN};
}
export function modelPair(scope:ComparisonScope,a:string,b:string,cap:string){
  if(a===b)return null;
  const cells=diagnosticCells(scope,a,cap), other=diagnosticCells(scope,b,cap);
  const pairs=cells.map(c=>{const r=other.find(o=>o.capability_id===c.capability_id);return r?pairedDiagnostics(c,r):null;});
  if(!pairs.length||pairs.some(p=>!p)||pairs.length!==other.length)return null;
  const valid=pairs.filter(p=>p!==null);
  const n=valid.reduce((sum,p)=>sum+p.n,0);
  const expected=cap==='all'?Object.values(scope.expected_cases).reduce((sum,c)=>sum+c,0):scope.expected_cases[cap];
  if(n!==expected)return null;
  const result={n,aOnly:0,bOnly:0,both:0,neither:0,extraTokenN:0,extraTokensOnBoth:0 as number|null,oracle:0};
  let tokens=0;
  for(const p of valid){result.aOnly+=p.aOnly;result.bOnly+=p.bOnly;result.both+=p.both;result.neither+=p.neither;result.extraTokenN+=p.extraTokenN;tokens+=(p.extraTokensOnBoth??0)*p.extraTokenN;}
  result.oracle=(result.both+result.aOnly+result.bOnly)/n;
  result.extraTokensOnBoth=result.extraTokenN?tokens/result.extraTokenN:null;
  return result;
}
export function health(scope:ComparisonScope,cap:string){
  if(scope.diagnostics?.schema_version!=='1')return null;
  const cells=scope.diagnostics.cells.filter(c=>c.capability_id===cap);
  if(!cells.length)return null;
  const models=new Map(scope.decision.model_summaries.map(m=>[m.model_signature,m]));
  const keys=Object.keys(cells[0].cases);
  if(keys.length!==scope.expected_cases[cap]||cells.some(c=>c.benchmark_signature!==cells[0].benchmark_signature||c.metric!==cells[0].metric||Object.keys(c.cases).length!==keys.length||keys.some(k=>!c.cases[k])))return null;
  const families=new Map<string,DiagnosticCell[]>();
  // Unknown family is one explicit bucket, not one fabricated independent family per config.
  for(const c of cells){const family=models.get(c.model_signature)?.family??'unknown';families.set(family,[...(families.get(family)??[]),c]);}
  const scores=Array.from(families.entries()).map(([family,items])=>{
    const values=Object.fromEntries(keys.map(key=>[key,items.reduce((s,c)=>s+c.cases[key].correct,0)/items.length]));
    return {family,values,total:Object.values(values).reduce((a,b)=>a+b,0)};
  });
  const items=keys.map(key=>{
    const avg=scores.reduce((s,f)=>s+f.values[key],0)/scores.length;
    const difficulty=cells.every(c=>c.cases[key].difficulty===cells[0].cases[key].difficulty)?cells[0].cases[key].difficulty:'unclassified';
    // Exploratory leave-one-item-out top-vs-bottom contrast, only with >=4 families and a real ability split.
    const ordered=scores.map(f=>({value:f.values[key],rest:f.total-f.values[key]})).sort((a,b)=>b.rest-a.rest);
    const k=Math.floor(ordered.length/2);
    const gap=ordered.length>=4&&keys.length>1&&ordered[k-1].rest>ordered[ordered.length-k].rest?
      (ordered.slice(0,k).reduce((s,r)=>s+r.value,0)-ordered.slice(-k).reduce((s,r)=>s+r.value,0))/k:null;
    return {sample:key,success:avg,difficulty,gap};
  });
  return {n:items.length,configs:cells.length,families:families.size,items,
    allCorrect:items.filter(i=>i.success===1).length,allWrong:items.filter(i=>i.success===0).length,
    mixed:items.filter(i=>i.success>0&&i.success<1).length,
    empirical:items.reduce((s,i)=>s+i.success,0)/items.length};
}
export function throughputFromActualCases(cases:DiagnosticCase[]) {
  // Useful for custom SLA thresholds; no imputation for missing latency.
  const complete=cases.length>0&&cases.every(c=>finite(c.latency_ms)&&c.latency_ms>0);
  return complete ? (limit:number)=>cases.filter(c=>c.correct&&c.latency_ms!<=limit*1000).length/cases.length : null;
}
