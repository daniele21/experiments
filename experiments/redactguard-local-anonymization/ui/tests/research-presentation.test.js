import test from "node:test";
import assert from "node:assert/strict";
import {COHORTS,MODEL_NAMES,CASE_PLAN,selectResearchCohorts,verifyResearchRow} from "../src/presentation/research-evidence.js";
import {projectResearchCase} from "../src/presentation/measured-evidence.js";
import {RESEARCH_SCENES,researchSceneStart,researchTotalFrames,researchFrameState,researchVisualFrame,drawResearchFrame} from "../src/presentation/research-renderer.js";

const ids=Object.keys(MODEL_NAMES);
function inventory(){
  return {schema:"redactguard-research-inventory-v1",runs:COHORTS.flatMap(([family,label,key],i)=>[
    {dataset_family:family,kind:"quality",provider:"local",suite_status:"completed",evaluation_schema:"redactguard-evaluation-v3",created_at:"2026-11-12",evidence_id:"new-"+i,run_id:"run-"+i,benchmark_commit:"commit",dataset_version:"test-"+family,contract_sha256:"contract",cache_disabled:true,
     models:ids.map((model,j)=>({model,candidate_cohort:key,full_accounting:true,quality_available:true,status:"ok",input_fingerprint:"fp-"+i,inference_settings_sha256:"settings",metrics:{cases:10,gold_count:30,evaluated_cases:10,inference_failures:0,system_pii_recall:.5+j*.08,precision:.9,system_leakage_rate:.4-j*.06,system_zero_leak_document_rate:0,latency_p50_ms:1000+j*100}}))},
  ])};
}
test("research cohorts require matched provenance and choose latest not highest score",()=>{
  const data=inventory(),old=structuredClone(data.runs[0]);old.created_at="2026-10-12";old.evidence_id="older";old.run_id="older";old.models[0].metrics.system_pii_recall=1;data.runs.push(old);
  const r=selectResearchCohorts(data);
  assert.equal(r.groups.length,7);assert.equal(r.models.length,6);assert.equal(r.inputs,70);assert.equal(r.annotations,210);
  assert.equal(r.groups[0].rows.find(r=>r.model===ids[0]).runId,"run-0");
  data.runs[0].models[1].input_fingerprint="different";
  assert.throws(()=>selectResearchCohorts(data));
});
test("stored metric changes and wrong run are rejected",()=>{
  const r=selectResearchCohorts(inventory()).groups[0].rows[0];
  const manifest={run_id:r.runId,benchmark_commit:r.commit,evaluation_schema:"redactguard-evaluation-v3"};
  const metrics={[r.model]:{...r.metrics,status:"ok",quality_available:true}};
  verifyResearchRow(r,manifest,metrics);
  metrics[r.model].system_pii_recall=.99;assert.throws(()=>verifyResearchRow(r,manifest,metrics));
});
test("case evidence requires original verified text and actual typed spans from each run",()=>{
  const fixture={id:"test",profile:"healthcare",text:"Diagnosis: diabetes",entities:[{pii_type:"health_condition",value:"diabetes"}],human_reviewed:false,gold_version:"test"};
  const gold=[{pii_type:"health_condition",value:"diabetes",start:11,end:19}];
  const records=ids.map((model,i)=>({model,runId:"run-"+i,doc:{text:fixture.text,textStatus:"verified",gold,models:{[model]:{valid:true,redactions:i===0?[]:gold,redactionsCount:i===0?0:1}}}}));
  const result=projectResearchCase(fixture,records,"test");
  assert.equal(result.variants.length,6);assert.equal(result.variants[0].missed,0);assert.equal(result.variants.at(-1).missed,8);
  assert.equal(projectResearchCase(fixture,records,"wrong"),null);
  records[1].doc.textStatus="unverified";assert.equal(projectResearchCase(fixture,records,"test"),null);
});
test("39-second film uses same cached mask state for every frame",()=>{
  assert.equal(researchTotalFrames,975);assert.equal(RESEARCH_SCENES.length,9);
  for(let n=0;n<researchTotalFrames;n++){
    const a=researchFrameState(n),b=researchFrameState(researchVisualFrame(n));assert.equal(a.index,b.index);
    if(a.id.startsWith("case-"))assert.equal(a.reveal,b.reveal);
  }
  const b={version:1,...selectResearchCohorts(inventory()),cases:CASE_PLAN.map(s=>({...s,text:"Synthetic test",expectedTypes:[],variants:ids.map((model,i)=>({model,parts:[{start:0,end:14,kind:"plain"}],detectedTypes:[],missed:0,extra:i,unmatchedTypes:0}))}))};
  const ctx=new Proxy({measureText(s){return {width:[...s].length*Number(this.font?.match(/(\d+)px/)?.[1]??40)*.48};}},{get(t,k){return k in t?t[k]:(...a)=>{};},set(t,k,v){t[k]=v;return true;}});
  for(let i=0;i<RESEARCH_SCENES.length;i++){
    drawResearchFrame({width:1080,height:1350,getContext:()=>ctx},researchSceneStart(i),b);
    drawResearchFrame({width:1080,height:1350,getContext:()=>ctx},researchSceneStart(i+1)-1,b);
  }
});
