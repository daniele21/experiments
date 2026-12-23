// Explicit editorial cohorts, selected from the local research inventory.
// The numeric results and available models are read at runtime, never embedded.
export const COHORTS=Object.freeze([
  ["healthcare","Healthcare","15dfd05fc111a08d1ec5"],
  ["ambiguous","Ambiguous PII","02beb795a19e78d70b62"],
  ["challenge","Hard Cases","8629af13ef99dc52424e"],
  ["realistic","Realistic documents","c65d614e43afcf9682ef"],
  ["e3c","E3C · Italian","62bed9bbb4caf314ecf3"],
  ["asq","ASQ-PHI","1cd105e7a2bf53f58fc9"],
  ["spaccc","SPACCC · Spanish","b81ae7086493620bc6ea"],
]);
export const MODEL_NAMES=Object.freeze({
  "qwen3.5-2b-q4km":"Qwen 2B Q4","qwen3.5-4b-q4km":"Qwen 4B Q4",
  "qwen3.5-9b-q4km":"Qwen 9B Q4","gemma-4-e4b-it-q4km":"Gemma E4B Q4",
  "nemotron-nano-4b":"Nemotron 4B Q4","nemotron-nano-4b-q8":"Nemotron 4B Q8",
});
export const CASE_PLAN=Object.freeze([
  {family:"healthcare",profile:"healthcare",kind:"private",title:"Clinical information"},
  {family:"ambiguous",profile:"healthcare",kind:"public",title:"Context matters"},
  {family:"challenge",profile:"financial",kind:"private",title:"Financial information"},
  {family:"challenge",profile:"legal",kind:"private",title:"Legal information"},
  {family:"challenge",profile:"general",kind:"private",title:"Personal information"},
]);
const check=(ok,message)=>{if(!ok)throw Error(message);};
const metricKeys=["cases","gold_count","evaluated_cases","inference_failures","system_pii_recall","precision","system_leakage_rate","system_zero_leak_document_rate","latency_p50_ms"];
export function selectResearchCohorts(inventory){
  check(inventory?.schema==="redactguard-research-inventory-v1"&&Array.isArray(inventory.runs),"Invalid research inventory");
  const groups=COHORTS.map(([family,label,key])=>{
    const candidates=inventory.runs.filter(r=>r.dataset_family===family&&r.kind==="quality"&&r.provider==="local"&&r.suite_status==="completed"&&r.evaluation_schema==="redactguard-evaluation-v3")
      .flatMap(r=>r.models.filter(m=>m.candidate_cohort===key&&m.full_accounting&&m.quality_available===true&&m.status==="ok"&&Object.hasOwn(MODEL_NAMES,m.model)).map(m=>({r,m})));
    const byModel=new Map();
    for(const {r,m} of candidates.sort((a,b)=>String(b.r.created_at).localeCompare(String(a.r.created_at))||a.r.evidence_id.localeCompare(b.r.evidence_id))){
      if(!byModel.has(m.model))byModel.set(m.model,{r,m});
    }
    const selected=[...byModel.values()];
    check(selected.length>=2,"Missing selected cohort: "+family);
    const first=selected[0],cases=first.m.metrics.cases,gold=first.m.metrics.gold_count;
    check(Number.isInteger(cases)&&cases>0&&Number.isInteger(gold)&&gold>0,"Invalid cohort denominator");
    check(selected.every(({r,m})=>r.dataset_version===first.r.dataset_version&&r.contract_sha256===first.r.contract_sha256&&m.input_fingerprint===first.m.input_fingerprint&&m.metrics.cases===cases&&m.metrics.gold_count===gold&&m.inference_settings_sha256===first.m.inference_settings_sha256),"Cohort mismatch: "+family);
    const rows=selected.map(({r,m})=>{
      const metrics=Object.fromEntries(metricKeys.map(k=>[k,m.metrics[k]??null]));
      check(["system_pii_recall","system_leakage_rate"].every(k=>Number.isFinite(metrics[k])&&metrics[k]>=0&&metrics[k]<=1),"Invalid system metrics");
      return {model:m.model,runId:r.run_id,commit:r.benchmark_commit,cohort:key,metrics,cacheDisabled:r.cache_disabled};
    });
    return {family,label,key,cases,gold,version:first.r.dataset_version,contract:first.r.contract_sha256,rows};
  });
  const models=Object.keys(MODEL_NAMES).filter(id=>groups.some(g=>g.rows.some(r=>r.model===id)));
  return {groups,models,inputs:groups.reduce((n,g)=>n+g.cases,0),annotations:groups.reduce((n,g)=>n+g.gold,0)};
}
export function verifyResearchRow(row,manifest,metrics){
  check(manifest?.run_id===row.runId&&manifest.benchmark_commit===row.commit&&manifest.evaluation_schema==="redactguard-evaluation-v3","Run provenance mismatch: "+row.runId);
  const x=metrics?.[row.model]?.micro??metrics?.[row.model];
  check(x?.status==="ok"&&x.quality_available===true,"Model quality unavailable: "+row.model);
  for(const k of metricKeys){
    const value=x[k]??null, expected=row.metrics[k];
    check(expected===null?value===null:Number.isFinite(value)&&Math.abs(value-expected)<1e-8,"Inventory metric changed: "+row.runId+" "+k);
  }
}
