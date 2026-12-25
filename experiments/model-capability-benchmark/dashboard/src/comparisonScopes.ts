import type { BinaryEvidence, ComparisonCoverage, ComparisonScope, DecisionPayload, OverviewPayload } from './types';
import { configurationPresentation } from './modelPresentation.ts';
import { recalculateFrontier } from './components/frontierSelection.ts';

export const CORE_COUNTS: Record<string, number> = {
  'structured-output': 60, 'qa-abstention': 60, 'mathematical-reasoning': 40,
  'intent-classification': 154, 'oos-calibration': 154,
};
const CORE_SIGNATURES: Record<string, string> = {
  'intent-classification': 'sha256:benchmark:d6ab2ffb1f34c76d5dddef81996eb87dc7f2d20e82b7d6e34eff857d6c17bb72',
  'mathematical-reasoning': 'sha256:benchmark:a5db4a5d2c68fabba1fda0494f04219381d92bf682959ba51aed96f18f3605d2',
  'structured-output': 'sha256:benchmark:b8edb9ae85ac7482f2930cdbf8920bc573cea8dded0851e3351b0e05a8900d88',
  'qa-abstention': 'sha256:benchmark:5ef83b758c4b66715eca88f843e6e438a1f602661374de3eac156fc10ef9f203',
  'oos-calibration': 'sha256:benchmark:230c029eec827b8bb748e50afe4cc525fae176746626e1dc4cb43e9743332e65',
};

function emptyDecision(scope: string): DecisionPayload {
  return {
    schema_version: '2', quality_policy: {quality_policy_id: scope+'-aligned-quality-v1',
      label: scope+' aligned cohort', aggregation:'mean_normalized_primary_metric',
      coverage_requirement:'complete', normalization:'0–100'},
    cohort_policy:{policy_id:'fixed-profile-exact-lineage-v1',description:'Fixed signature and complete cases',benchmark_signatures:{}},
    model_summaries:[],capability_summaries:[],dataset_summaries:[],
  };
}
export function emptyAdvancedV2Scope(scope: 'advanced-v2' | 'advanced-v2-extended' = 'advanced-v2'): ComparisonScope {
  return {scope,profile:scope,
    expected_cases:Object.fromEntries([...Object.keys(CORE_COUNTS),'coding'].map(c=>['advanced-v2-'+c,scope==='advanced-v2'?16:32])),
    benchmark_signatures:{},coverage:[],decision:emptyDecision(scope),
    frontier:{schema_version:'1',points:[],families:[],compression_groups:[]},binary_evidence:[]};
}
export function legacyScopes(raw: OverviewPayload): Record<'core'|'advanced',ComparisonScope> {
  const d=raw.decision ?? emptyDecision('core');
  const coverage: ComparisonCoverage[]=raw.models.map(model=>{
    const issues:ComparisonCoverage['issues']=[];
    const summary=d.model_summaries.find(m=>m.model_signature===model.model_signature);
    const summaries=d.capability_summaries.filter(c=>c.model_signature===model.model_signature);
    let matched=0;
    for(const [cap,n] of Object.entries(CORE_COUNTS)){
      const c=summaries.find(x=>x.capability_id===cap);
      const cell=raw.cells.find(x=>x.model_signature===model.model_signature&&x.run_id===c?.run_id&&x.capability_id===cap);
      if(!c||!cell||c.benchmark_signature!==CORE_SIGNATURES[cap]||cell.profile!=='core'){
        issues.push({capability_id:cap,reason:'missing_or_different_lineage'});continue;
      }
      if(c.sample_count!==n||c.observed_case_count!==n||cell.primary_value==null){
        issues.push({capability_id:cap,reason:'incomplete_cases',observed:c.observed_case_count,expected:n});continue;
      }
      matched++;
    }
    // Old pooled latency/quality may contain extra legacy math or retries. Do not invent a corrected median.
    if(summary?.observed_case_count!==468||summaries.length!==5||summary.overall_quality_score==null||
       Math.abs(summary.overall_quality_score-summaries.reduce((sum,c)=>sum+(c.primary_value??0)*20,0))>1e-6)
      issues.push({capability_id:'overall',reason:'reproject_required'});
    if (raw.consolidations?.some(c=>c.model_key===model.model_key&&c.generation_policy.mixed_generation))
      issues.push({capability_id:'overall',reason:'mixed_generation'});
    return {model_signature:model.model_signature,model_key:model.model_key,eligible:issues.length===0,
      matched_capabilities:matched,expected_capabilities:5,issues};
  });
  const eligible=new Set(coverage.filter(c=>c.eligible).map(c=>c.model_signature));
  const points=recalculateFrontier((raw.frontier?.points??[]).filter(p=>eligible.has(p.model_signature)));
  const modelSummaries=d.model_summaries.filter(m=>eligible.has(m.model_signature)).map(m=>{
    const p=points.find(p=>p.model_signature===m.model_signature);
    return {...m,quality_coverage_complete:true,quality_total_capabilities:5,quality_coverage_capabilities:5,
      observed_quality_latency_pareto:p?.pareto_latency??false,observed_quality_parameters_pareto:p?.pareto_parameters??false,
      observed_quality_artifact_size_pareto:p?.pareto_artifact_size??false,known_provider_cost_quality_pareto:false};
  });
  return {core:{scope:'core',profile:'core',expected_cases:CORE_COUNTS,benchmark_signatures:CORE_SIGNATURES,
    coverage,decision:{...d,quality_policy:{...d.quality_policy,label:'Core · aligned published coverage'},
      model_summaries:modelSummaries,capability_summaries:d.capability_summaries.filter(c=>eligible.has(c.model_signature)),
      dataset_summaries:d.dataset_summaries.filter(c=>eligible.has(c.model_signature))},
    frontier:{schema_version:'1',points,families:[...new Set(points.map(p=>p.family).filter((f):f is string=>!!f))],
      compression_groups:[]},binary_evidence:[],legacy_snapshot:true},
    advanced:{scope:'advanced',profile:'advanced',expected_cases:Object.fromEntries(Object.keys(CORE_COUNTS).map(c=>['advanced-'+c,60])),
      benchmark_signatures:{},coverage:[],decision:emptyDecision('advanced'),
      frontier:{schema_version:'1',points:[],families:[],compression_groups:[]},binary_evidence:[]}};
}

export function paired(a: BinaryEvidence,b: BinaryEvidence){
  if(a.benchmark_signature!==b.benchmark_signature||a.metric!==b.metric||a.capability_id!==b.capability_id)return null;
  const ids=Object.keys(a.outcomes).sort();
  if(!ids.length||ids.length!==Object.keys(b.outcomes).length||
     ids.some(id=>!(id in b.outcomes)||![0,1].includes(a.outcomes[id])||![0,1].includes(b.outcomes[id])))return null;
  const diff=ids.map(id=>b.outcomes[id]-a.outcomes[id]);
  const aOnly=diff.filter(v=>v===-1).length,bOnly=diff.filter(v=>v===1).length;
  const ties=ids.length-aOnly-bOnly;
  const n=ids.length, discordant=aOnly+bOnly;
  // Exact two-sided McNemar (binomial tail); finite for these cohort sizes.
  let term=2**(-discordant),tail=term;
  for(let k=1;k<=Math.min(aOnly,bOnly);k++){term*= (discordant-k+1)/k;tail+=term;}
  const p=Math.min(1,2*tail);
  let seed=42;
  function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
  const boot=Array.from({length:2000},()=>{let sum=0;for(let i=0;i<n;i++)sum+=diff[Math.floor(random()*n)];return sum/n;}).sort((x,y)=>x-y);
  return {n,aOnly,bOnly,ties,delta:(bOnly-aOnly)/n,low:boot[49],high:boot[1949],p};
}

/** Flag, rather than infer, whether two requested thinking levels actually differ. */
export function reasoningAudit(scope:ComparisonScope) {
  const warnings:Array<{a:string;b:string;aLabel:string;bLabel:string;cases:number}>=[];
  const models=scope.decision.model_summaries;
  for(let i=0;i<models.length;i++)for(let j=i+1;j<models.length;j++){
    const a=models[i],b=models[j];
    if(a.model_id!==b.model_id||a.runtime_key!==b.runtime_key||!a.requested_thinking||!b.requested_thinking||
       a.requested_thinking===b.requested_thinking)continue;
    const ac=scope.decision.capability_summaries.filter(c=>c.model_signature===a.model_signature);
    const bc=scope.decision.capability_summaries.filter(c=>c.model_signature===b.model_signature);
    if(ac.length!==Object.keys(scope.expected_cases).length||bc.length!==ac.length)continue;
    if(ac.every(x=>bc.some(y=>x.capability_id===y.capability_id&&x.primary_value===y.primary_value&&
        x.output_tokens_total!=null&&x.output_tokens_total===y.output_tokens_total))){
      warnings.push({a:a.model_key,b:b.model_key,aLabel:configurationPresentation(a).label,bLabel:configurationPresentation(b).label,cases:a.observed_case_count});
    }
  }
  return warnings;
}
