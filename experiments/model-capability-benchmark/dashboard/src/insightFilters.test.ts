import assert from 'node:assert/strict';
import test from 'node:test';
import { caseOptions, emptyFilters, filterScope, summarize } from './insightFilters.ts';
import { diagnosticSummary, health, modelPair } from './insights.ts';
import type { ComparisonScope, DecisionModelSummary, DecisionCapabilitySummary, DiagnosticCase, DiagnosticCell } from './types';
const models=[['a','qwen'],['b','muse'],['c','qwen']].map(([model_signature,family])=>({model_signature,model_key:model_signature,family,overall_quality_score:80,observed_case_count:4,latency_p50_ms:900,latency_p95_ms:1000}) as DecisionModelSummary);
const caps=['qa','math'];
function sample(correct:0|1,difficulty:string,latency_ms:number,kind:string):DiagnosticCase{
  return {correct,difficulty,latency_ms,category:correct?'correct':'wrong_answer',output_tokens:10,reasoning_tokens:null,case_family:kind,challenge_type:'multi-hop',dataset_id:'d'};
}
const cells:DiagnosticCell[]=models.flatMap(m=>caps.map(cap=>{
  const cases={'d:easy':sample(1,'easy',100,'basic'),'d:hard':sample(m.model_signature==='a'?0:1,'hard',1000,'complex')};
  return {model_signature:m.model_signature,capability_id:cap,benchmark_signature:cap+'-v1',metric:'accuracy',cases,summary:summarize(Object.values(cases))};
}));
const scope={scope:'advanced',profile:'advanced',expected_cases:{qa:2,math:2},benchmark_signatures:{qa:'qa-v1',math:'math-v1'},coverage:[],
  decision:{model_summaries:models,capability_summaries:models.flatMap(m=>caps.map(capability_id=>({model_signature:m.model_signature,model_key:m.model_key,capability_id,normalized_quality_score:capability_id==='qa'?100:50,observed_case_count:2,sample_count:2,failure_count:0,latency_p50_ms:550,latency_p95_ms:955,latency_mean_ms:550}) as DecisionCapabilitySummary)),dataset_summaries:[]},
  diagnostics:{schema_version:'1',cells,models:[]},binary_evidence:[]} as unknown as ComparisonScope;
test('families OR within selection, AND with exact configurations; full score untouched',()=>{
  const f={...emptyFilters(),families:['qwen','muse'],models:['a','b']};
  const r=filterScope(scope,f);
  assert.deepEqual(r.scope.decision.model_summaries.map(m=>m.model_signature),['a','b']);
  assert.equal(r.scope.decision.model_summaries[0].overall_quality_score,80);
  assert.equal(health(r.scope,'qa')?.families,2);
  assert.deepEqual(filterScope(scope,{...f,families:['qwen']}).scope.decision.model_summaries.map(m=>m.model_signature),['a']);
});
test('capability selection uses official score and exact denominators',()=>{
  const r=filterScope(scope,{...emptyFilters(),capabilities:['math']});
  assert.deepEqual(r.scope.expected_cases,{math:2});
  assert.equal(r.scope.decision.model_summaries[0].overall_quality_score,50);
  assert.equal(r.scope.decision.model_summaries[0].latency_p50_ms,550);
  assert.equal(diagnosticSummary(r.scope,'a','all')?.n,2);
});
test('case slice matches difficulty, dataset and type, recomputes diagnostic score and latency',()=>{
  const f={...emptyFilters(),difficulties:['hard'],datasets:['d'],caseTypes:['family:complex'],models:['a','b']};
  const r=filterScope(scope,f);
  assert.equal(r.caseSlice,true);assert.equal(r.issue,null);
  assert.deepEqual(r.scope.expected_cases,{qa:1,math:1});
  assert.deepEqual(r.scope.decision.model_summaries.map(m=>m.overall_quality_score),[0,100]);
  assert.equal(r.scope.decision.model_summaries[1].latency_p50_ms,1000);
  assert.equal(modelPair(r.scope,'a','b','all')?.bOnly,2);
  assert.equal(diagnosticSummary(r.scope,'b','all')?.correct_per_hour,3600);
  assert.deepEqual(caseOptions(scope,f).datasets,['d']);
  assert.equal(scope.decision.model_summaries[0].overall_quality_score,80);
});
test('metadata conflicts, missing evidence and empty selections cannot create rankings',()=>{
  const modified={...scope,diagnostics:{...scope.diagnostics!,cells:cells.map(c=>c.model_signature==='b'?{...c,cases:{...c.cases,'d:hard':{...c.cases['d:hard'],difficulty:'easy'}}}:c)}};
  assert.ok(filterScope(modified,{...emptyFilters(),difficulties:['hard']}).issue);
  assert.equal(filterScope({...scope,diagnostics:undefined},{...emptyFilters(),difficulties:['hard']}).scope.decision.model_summaries.length,0);
  assert.equal(filterScope(scope,{...emptyFilters(),datasets:['missing']}).scope.decision.model_summaries.length,0);
});
test('missing timing is never imputed for SLA and efficiency',()=>{
  const s=summarize([sample(1,'hard',1000,'complex'),{...sample(1,'hard',1000,'complex'),latency_ms:null}]);
  assert.equal(s.correct_per_hour,null);assert.deepEqual(s.sla,{});
});
