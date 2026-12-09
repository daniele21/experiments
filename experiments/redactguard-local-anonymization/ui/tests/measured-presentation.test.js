import test from "node:test";
import assert from "node:assert/strict";
import {FORMAT} from "../src/presentation/model.js";
import {evidence} from "../src/presentation/evidence.js";
import {COMPARE,projectCase,projectMeasuredRun,selectCases} from "../src/presentation/measured-evidence.js";
import {measuredFrameState,measuredVisualFrame,drawMeasuredFrame,measuredTotalFrames} from "../src/presentation/measured-renderer.js";

// Test fixtures only. These invented masks never enter the studio's evidence API.
const fixture=(id,profile,text,value)=>({id,profile,text,gold_version:"challenge_v0.1",human_reviewed:false,entities:value?[{pii_type:"health_condition",value}]:[]});
const fixtures=[
  fixture("hc01-pos","healthcare","Diagnosis: diabetes","diabetes"),
  fixture("hc01-neg","healthcare","Public article: diabetes",null),
  fixture("fc03-pos","financial","Invoice reference: A123","A123"),
];
const span=(text,value)=>({start:text.indexOf(value),end:text.indexOf(value)+value.length,value,pii_type:"health_condition"});
function document(f,i){
  const value=f.entities[0]?.value;
  const gold=value?[span(f.text,value)]:[];
  const output=i===1?[span(f.text,"diabetes")]:gold;
  const model=redactions=>({valid:true,redactions,redactionsCount:redactions.length});
  return {text:f.text,textStatus:"verified",gold,models:{[COMPARE[0]]:model(i===1?[]:[]),[COMPARE[1]]:model(output)}};
}
function detail(){
  return {
    summary:{source:"suite",status:"complete"},
    manifest:{run_id:evidence.runId,benchmark_commit:evidence.benchmarkCommit,evaluation_schema:"redactguard-evaluation-v3",kind:"quality",cases:46,dataset:"data/challenge/cases.jsonl",models:evidence.rows.map(r=>r.model)},
    metrics:Object.fromEntries(evidence.rows.map(r=>[r.model,{status:"ok",quality_available:true,cases:46,evaluated_cases:46,inference_failures:0,system_leakage_rate:r.leakage,precision:r.precision,system_pii_recall:r.recall}])),
    docSpans:Object.fromEntries(fixtures.map((f,i)=>[f.id,document(f,i)])),
  };
}
test("actual character masks preserve partial coverage and distinguish missed from extra",()=>{
  const f=fixtures[0],d=document(f,0);
  d.models[COMPARE[1]].redactions=[span(f.text,"diab")];
  const p=projectCase(f,d);
  assert.equal(p.variants[1].protected,4);
  assert.equal(p.variants[1].missed,4);
  assert.equal(p.variants[0].missed,8);
  assert.equal(projectCase(fixtures[1],document(fixtures[1],1)).variants[1].extra,8);
});
test("reject private/unverified cases, invalid offsets and changed gold",()=>{
  const f=fixtures[0];
  assert.equal(projectCase({...f,id:"private-document"},document(f,0)),null);
  for(const mutate of [
    d=>d.textStatus="unverified",
    d=>d.text+="!",
    d=>d.gold=[],
    d=>d.models[COMPARE[0]].valid=false,
    d=>d.models[COMPARE[1]].redactions[0].start++,
    d=>d.models[COMPARE[1]].redactionsCount++,
  ]){
    const d=document(f,0);mutate(d);assert.equal(projectCase(f,d),null);
  }
});
test("select three distinct informative cases and require exact measured cohort",()=>{
  const bundle=projectMeasuredRun(detail(),fixtures);
  assert.deepEqual(bundle.selected,["hc01-pos","hc01-neg","fc03-pos"]);
  assert.equal(bundle.cases.length,3);
  assert.equal(selectCases(bundle.cases).length,3);
  for(const mutate of [
    d=>d.manifest.run_id="different",
    d=>d.manifest.benchmark_commit="different",
    d=>d.manifest.models.pop(),
    d=>d.metrics[COMPARE[0]].precision=.99,
    d=>delete d.docSpans["hc01-pos"],
  ]){
    const d=detail();mutate(d);assert.throws(()=>projectMeasuredRun(d,fixtures));
  }
});
test("20-second renderer holds final masks and reuses identical visual frames",()=>{
  assert.equal(measuredTotalFrames,500);
  assert.equal(measuredFrameState(499).index,3);
  assert.equal(measuredFrameState(124).reveal,1);
  assert.equal(measuredFrameState(125).reveal,0);
  assert.equal(measuredVisualFrame(124),40);
  assert.equal(measuredVisualFrame(499),398);
  assert.throws(()=>measuredFrameState(500));
  const bundle=projectMeasuredRun(detail(),fixtures);
  const fake=()=>{
    const calls=[];
    const ctx=new Proxy({measureText:s=>({width:s.length*20})},{
      get(t,k){return k in t?t[k]:(...a)=>calls.push([k,...a]);},
      set(t,k,v){t[k]=v;calls.push([k,v]);return true;}
    });
    return {calls,canvas:{...FORMAT,getContext:()=>ctx}};
  };
  for(let n=0;n<500;n++){
    const a=measuredFrameState(n),b=measuredFrameState(measuredVisualFrame(n));
    assert.equal(a.index,b.index);
    assert.equal(a.index===3?a.bars:a.reveal,b.index===3?b.bars:b.reveal);
  }
  for(const n of [0,20,124,125,249,250,374,375,499]){
    const a=fake();drawMeasuredFrame(a.canvas,n,bundle);
    assert.ok(a.calls.some(c=>c[0]==="fillText"));
  }
});
