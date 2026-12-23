import type { BinaryEvidence, ComparisonScope, DecisionCapabilitySummary, DiagnosticCase, DiagnosticCell, DiagnosticSummary } from './types';
import { SLA_SECONDS, finite } from './insights.ts';

export type InsightFilters = {
  families: string[]; models: string[]; capabilities: string[];
  difficulties: string[]; datasets: string[]; caseTypes: string[];
};
export const emptyFilters = (): InsightFilters => ({families:[],models:[],capabilities:[],difficulties:[],datasets:[],caseTypes:[]});
export const matches = (selection:string[], value:string) => !selection.length || selection.includes(value);
export const hasCaseFilters = (f:InsightFilters) => !!(f.difficulties.length || f.datasets.length || f.caseTypes.length);
export const matchesModel = (f:InsightFilters,m:{family?:string|null;model_signature:string}) =>
  matches(f.families,m.family??'unknown') && matches(f.models,m.model_signature);
const sum = (ns:number[]) => ns.reduce((a,b)=>a+b,0);
const sorted = (values:Iterable<string>) => [...new Set(values)].sort();
const dataset = (id:string,c:DiagnosticCase) => c.dataset_id ?? id.split(':')[0];
const types = (c:DiagnosticCase) => [c.case_family&&'family:'+c.case_family,c.challenge_type&&'challenge:'+c.challenge_type].filter((v):v is string=>!!v);
export function caseOptions(scope:ComparisonScope, f:InsightFilters) {
  const cases=(scope.diagnostics?.cells??[]).filter(c=>matches(f.capabilities,c.capability_id)).flatMap(c=>Object.entries(c.cases));
  return {difficulties:sorted(cases.map(([,c])=>c.difficulty)),datasets:sorted(cases.map(([id,c])=>dataset(id,c))),caseTypes:sorted(cases.flatMap(([,c])=>types(c)))};
}
export function quantile(values:number[],p:number) {
  if(!values.length)return null;
  const v=[...values].sort((a,b)=>a-b),i=(v.length-1)*p,lo=Math.floor(i);
  return v[lo]+(v[Math.min(lo+1,v.length-1)]-v[lo])*(i-lo);
}
function timings(cases:DiagnosticCase[]) {
  const v=cases.map(c=>c.latency_ms).filter((n):n is number=>finite(n)&&n>0);
  return {latency_p50_ms:quantile(v,.5),latency_p95_ms:quantile(v,.95),latency_mean_ms:v.length?sum(v)/v.length:null};
}
export function summarize(cases:DiagnosticCase[]):DiagnosticSummary {
  const n=cases.length,correct=sum(cases.map(c=>c.correct));
  const l=cases.map(c=>c.latency_ms).filter((v):v is number=>finite(v)&&v>0);
  const o=cases.map(c=>c.output_tokens).filter(finite),r=cases.map(c=>c.reasoning_tokens).filter(finite);
  const total=n&&l.length===n?sum(l):null,tokens=n&&o.length===n?sum(o):null;
  const error_counts:Record<string,number>={},secondary_metrics:NonNullable<DiagnosticSummary['secondary_metrics']>={};
  for(const c of cases){error_counts[c.category]=(error_counts[c.category]??0)+1;
    for(const [k,v] of Object.entries(c.secondary??{})){if(k==='confidence'||!finite(v))continue;const s=secondary_metrics[k]??={n:0,mean:0};s.mean+=v;s.n++;}}
  for(const s of Object.values(secondary_metrics))s.mean/=s.n;
  const scored=cases.filter(c=>['correct','wrong_answer'].includes(c.category)&&finite(c.secondary?.confidence)&&finite(c.secondary?.accuracy));
  return {n,correct,error_counts,latency_observed:l.length,output_tokens_observed:o.length,reasoning_tokens_observed:r.length,
    reasoning_tokens_mean_observed:r.length?sum(r)/r.length:null,latency_total_ms:total,output_tokens_total:tokens,
    correct_per_hour:total?correct*3600000/total:null,seconds_per_correct:total!==null&&correct?total/(1000*correct):null,
    output_tokens_per_correct:tokens!==null&&correct?tokens/correct:null,
    sla:total!==null?Object.fromEntries(SLA_SECONDS.map(s=>[s,cases.filter(c=>c.correct&&c.latency_ms!<=s*1000).length/n])):{},
    latency_p90_ms_observed:quantile(l,.9),latency_p99_ms_observed:quantile(l,.99),secondary_metrics,confidence_observed:scored.length,
    risk_coverage:scored.length?[0,.5,.7,.8,.9,.95,1].map(threshold=>{const accepted=scored.filter(c=>c.secondary!.confidence>=threshold);return {threshold,accepted:accepted.length,coverage:accepted.length/n,risk:accepted.length?1-sum(accepted.map(c=>c.secondary!.accuracy))/accepted.length:null};}):[]};
}
const unavailableCost = {provider_cost_status:'unavailable' as const,provider_cost_known:false,provider_cost_priced_cases:0,provider_cost_coverage_rate:null,provider_cost_pricing:null,provider_cost_observed_total_usd:null,provider_cost_total_usd:null,provider_cost_per_case_usd:null,provider_cost_per_1k_cases_usd:null};
const unavailableTiming = {latency_p50_ms:null,latency_p95_ms:null,latency_mean_ms:null};
function wilson(n:number,k:number):[number,number]|null {
  if(!n)return null;
  const p=k/n,z=1.959963984540054,d=1+z*z/n,center=(p+z*z/(2*n))/d,half=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;
  return [Math.max(0,center-half),Math.min(1,center+half)];
}
function binary(c:DiagnosticCell, model_key:string):BinaryEvidence {
  const entries=Object.entries(c.cases),n=entries.length;
  return {model_signature:c.model_signature,model_key,capability_id:c.capability_id,benchmark_signature:c.benchmark_signature,
    metric:'diagnostic_correctness',metric_matches_primary:true,outcomes:Object.fromEntries(entries.map(([id,v])=>[id,v.correct])),ci95:wilson(n,c.summary.correct),
    difficulty:sorted(entries.map(([,v])=>v.difficulty)).map(difficulty=>{const rows=entries.filter(([,v])=>v.difficulty===difficulty),k=sum(rows.map(([,v])=>v.correct));return {difficulty,n:rows.length,score:k/rows.length,ci95:wilson(rows.length,k)};})};
}
export type FilterResult = {scope:ComparisonScope; caseSlice:boolean; excluded:number; issue:string|null};
export function filterScope(base:ComparisonScope,f:InsightFilters):FilterResult {
  const caseSlice=hasCaseFilters(f),caps=Object.keys(base.expected_cases).filter(c=>matches(f.capabilities,c));
  const capSet=new Set(caps),models=base.decision.model_summaries.filter(m=>matchesModel(f,m));
  const subset=caps.length!==Object.keys(base.expected_cases).length;
  let expected=Object.fromEntries(caps.map(c=>[c,base.expected_cases[c]]));
  let cells=(base.diagnostics?.cells??[]).filter(c=>capSet.has(c.capability_id)&&models.some(m=>m.model_signature===c.model_signature));
  let eligible=new Set(models.map(m=>m.model_signature)),issue:string|null=null;
  if(caseSlice){
    // Use identical sample IDs and metadata across all measured configurations. Never compare different subsets.
    const complete=(id:string)=>caps.every(cap=>{
      const c=cells.find(x=>x.model_signature===id&&x.capability_id===cap);
      return c&&c.benchmark_signature===base.benchmark_signatures[cap]&&Object.keys(c.cases).length===base.expected_cases[cap];
    });
    eligible=new Set(models.filter(m=>complete(m.model_signature)).map(m=>m.model_signature));
    const selectedCells:DiagnosticCell[]=[]; expected={};
    for(const cap of caps){
      const group=cells.filter(c=>c.capability_id===cap&&eligible.has(c.model_signature));
      const first=group[0];if(!first)continue;
      const keys=Object.keys(first.cases);
      const signature=(id:string,c:DiagnosticCase)=>JSON.stringify([f.difficulties.length?c.difficulty:null,f.datasets.length?dataset(id,c):null,f.caseTypes.length?types(c):null]);
      if(group.some(c=>c.metric!==first.metric||c.benchmark_signature!==first.benchmark_signature||Object.keys(c.cases).length!==keys.length||keys.some(id=>!c.cases[id]||signature(id,c.cases[id])!==signature(id,first.cases[id])))){
        issue='Case identities or selected metadata disagree across configurations. No diagnostic ranking is shown.';break;
      }
      const ids=keys.filter(id=>{const c=first.cases[id];return matches(f.difficulties,c.difficulty)&&matches(f.datasets,dataset(id,c))&&(!f.caseTypes.length||types(c).some(t=>f.caseTypes.includes(t)));});
      if(!ids.length)continue;
      expected[cap]=ids.length;
      for(const c of group){const cases=Object.fromEntries(ids.map(id=>[id,c.cases[id]]));selectedCells.push({...c,cases,summary:summarize(Object.values(cases))});}
    }
    if(issue||!Object.keys(expected).length){eligible.clear();expected={};cells=[];issue??='No aligned cases match these filters. Case-level evidence may need reprojection.';}
    else cells=selectedCells;
  }
  const eligibleModels=models.filter(m=>eligible.has(m.model_signature));
  const included=(c:{model_signature:string;capability_id:string})=>eligible.has(c.model_signature)&&Object.hasOwn(expected,c.capability_id);
  const capability_summaries=base.decision.capability_summaries.filter(included).flatMap(c=>{
    if(!caseSlice)return [c];
    const d=cells.find(d=>d.model_signature===c.model_signature&&d.capability_id===c.capability_id);
    if(!d)return [];
    const s=d.summary, failures=s.n-s.correct-(s.error_counts.wrong_answer??0);
    return [{...c,...unavailableCost,...timings(Object.values(d.cases)),provider_cost_total_cases:s.n,primary_metric:'diagnostic_correctness',primary_value:s.correct/s.n,
      normalized_quality_score:100*s.correct/s.n,sample_count:s.n,observed_case_count:s.n,failure_count:failures,failure_rate:failures/s.n,input_tokens_total:null,output_tokens_total:s.output_tokens_total}];
  });
  const expectedTotal=sum(Object.values(expected));
  const diagnosticModels=eligibleModels.flatMap(m=>{
    const rows=cells.filter(c=>c.model_signature===m.model_signature).flatMap(c=>Object.values(c.cases));
    return expectedTotal&&rows.length===expectedTotal?[{model_signature:m.model_signature,...summarize(rows)}]:[];
  });
  const model_summaries=eligibleModels.flatMap(m=>{
    if(!caseSlice&&!subset)return [m];
    const rows=capability_summaries.filter(c=>c.model_signature===m.model_signature);
    if(!rows.length||rows.length!==Object.keys(expected).length||rows.some(c=>!finite(c.normalized_quality_score)||c.observed_case_count!==expected[c.capability_id]))return [];
    const d=diagnosticModels.find(d=>d.model_signature===m.model_signature);
    const allCases=cells.filter(c=>c.model_signature===m.model_signature).flatMap(c=>Object.values(c.cases));
    const single:DecisionCapabilitySummary|undefined=rows.length===1?rows[0]:undefined;
    const timing=single?{latency_p50_ms:single.latency_p50_ms,latency_p95_ms:single.latency_p95_ms,latency_mean_ms:single.latency_mean_ms}:d?timings(allCases):unavailableTiming;
    const cost=single&&!caseSlice?Object.fromEntries(Object.keys(unavailableCost).map(k=>[k,single[k as keyof DecisionCapabilitySummary]])):unavailableCost;
    return [{...m,...cost,...timing,provider_cost_total_cases:expectedTotal,overall_quality_score:caseSlice&&d?100*d.correct/d.n:sum(rows.map(c=>c.normalized_quality_score!))/rows.length,
      quality_policy_id:caseSlice?'diagnostic-case-accuracy-v1':'selected-capability-macro-v1',
      quality_total_capabilities:rows.length,quality_coverage_capabilities:rows.length,observed_case_count:expectedTotal,
      failure_count:sum(rows.map(c=>c.failure_count)),failure_rate:sum(rows.map(c=>c.failure_count))/expectedTotal,
      input_tokens_total:caseSlice?null:rows.every(c=>finite(c.input_tokens_total))?sum(rows.map(c=>c.input_tokens_total!)):null,
      output_tokens_total:d?d.output_tokens_total:single?.output_tokens_total??null}];
  });
  const ids=new Set(model_summaries.map(m=>m.model_signature));
  const valid=(c:{model_signature:string;capability_id:string})=>ids.has(c.model_signature)&&Object.hasOwn(expected,c.capability_id);
  return {caseSlice,issue,excluded:models.length-model_summaries.length,scope:{...base,expected_cases:expected,
    benchmark_signatures:Object.fromEntries(Object.keys(expected).map(c=>[c,base.benchmark_signatures[c]])),
    coverage:base.coverage.filter(c=>!c.eligible||ids.has(c.model_signature)),
    decision:{...base.decision,model_summaries,capability_summaries:capability_summaries.filter(valid),dataset_summaries:caseSlice?[]:base.decision.dataset_summaries.filter(valid)},
    binary_evidence:caseSlice?cells.filter(valid).map(c=>binary(c,model_summaries.find(m=>m.model_signature===c.model_signature)!.model_key)):base.binary_evidence.filter(valid),
    diagnostics:base.diagnostics?{...base.diagnostics,cells:cells.filter(valid),models:diagnosticModels.filter(d=>ids.has(d.model_signature))}:undefined}};
}
