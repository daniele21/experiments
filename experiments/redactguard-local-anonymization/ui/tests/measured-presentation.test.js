import test from "node:test";
import assert from "node:assert/strict";
import {FORMAT} from "../src/presentation/model.js";
import {evidence} from "../src/presentation/evidence.js";
import {COMPARE,CASE_SLOTS,validSelection,projectCase,projectMeasuredRun,selectCases,summarizeDomains} from "../src/presentation/measured-evidence.js";
import {measuredFrameState,measuredVisualFrame,drawMeasuredFrame,measuredTotalFrames,measuredSceneStart,casePresentation,outcome} from "../src/presentation/measured-renderer.js";

// Test fixtures only. These invented masks never enter the studio's evidence API.
const fixture=(id,profile,text,value)=>({id,profile,text,gold_version:"challenge_v0.1",human_reviewed:false,entities:value?[{pii_type:"health_condition",value}]:[]});
const fixtures=[
  fixture("hc01-pos","healthcare","Diagnosis: diabetes","diabetes"),
  fixture("hc01-neg","healthcare","Public article: diabetes",null),
  fixture("fc03-pos","financial","Invoice reference: A123","A123"),
  fixture("lc04-pos","legal","Hearing: 21/11/2026","21/11/2026"),
  fixture("gc03-pos","general","Appointment: 03/10/2026","03/10/2026"),
];
const span=(text,value)=>({start:text.indexOf(value),end:text.indexOf(value)+value.length,value,pii_type:"health_condition"});
function document(f,i){
  const value=f.entities[0]?.value;
  const gold=value?[span(f.text,value)]:[];
  const output=i===1?[span(f.text,"diabetes")]:gold;
  const model=redactions=>({valid:true,redactions,redactionsCount:redactions.length});
  return {text:f.text,textStatus:"verified",gold,models:Object.fromEntries(COMPARE.map((id,j)=>[id,model(j===1?output:[])]))};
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
test("select five sector-specific cases and require exact measured cohort",()=>{
  const bundle=projectMeasuredRun(detail(),fixtures);
  assert.deepEqual(bundle.selected,["hc01-pos","hc01-neg","fc03-pos","lc04-pos","gc03-pos"]);
  assert.equal(bundle.cases.length,5);
  assert.equal(CASE_SLOTS.length,5);
  assert.ok(validSelection(bundle.cases,bundle.selected));
  assert.equal(validSelection(bundle.cases,[...bundle.selected].reverse()),false);
  assert.equal(bundle.cases[0].bestModels[0],COMPARE[1]);
  assert.equal(bundle.cases[1].bestModels.length,3);
  assert.equal(selectCases(bundle.cases).length,5);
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
test("30-second sector renderer holds masks and reuses identical visual frames",()=>{
  assert.equal(measuredTotalFrames,750);
  assert.equal(measuredSceneStart(5),500);
  assert.equal(measuredFrameState(749).index,6);
  assert.equal(measuredFrameState(99).reveal,1);
  assert.equal(measuredFrameState(100).reveal,0);
  assert.equal(measuredVisualFrame(99),27);
  assert.equal(measuredVisualFrame(624),500);
  assert.equal(measuredVisualFrame(749),625);
  assert.throws(()=>measuredFrameState(750));
  const bundle=projectMeasuredRun(detail(),fixtures);
  const fake=()=>{
    const calls=[];
    const ctx=new Proxy({measureText(s){return {width:[...s].length*Number(this.font?.match(/(\d+)px/)?.[1]??40)*.50};}},{
      get(t,k){return k in t?t[k]:(...a)=>calls.push([k,...a]);},
      set(t,k,v){t[k]=v;calls.push([k,v]);return true;}
    });
    return {calls,canvas:{...FORMAT,getContext:()=>ctx}};
  };
  for(let n=0;n<750;n++){
    const a=measuredFrameState(n),b=measuredFrameState(measuredVisualFrame(n));
    assert.equal(a.index,b.index);
    if(a.id.startsWith("case-"))assert.equal(a.reveal,b.reveal);
  }
  for(const n of [0,20,99,100,199,200,299,300,399,400,499,500,624,625,749]){
    const a=fake();drawMeasuredFrame(a.canvas,n,bundle);
    assert.ok(a.calls.some(c=>c[0]==="fillText"));
    if(n===0){assert.ok(a.calls.some(c=>c[1]==="Revealing recorded detections…"));assert.ok(!a.calls.some(c=>c[1]==="All sensitive text selected"));}
    if(n===99){assert.ok(a.calls.some(c=>c[1]==="All sensitive text selected"));assert.ok(a.calls.some(c=>c[1]==="No unnecessary selection"));assert.ok(a.calls.some(c=>c[1]==="OTHER TESTED MODELS"));}
    if(n===500){assert.ok(a.calls.some(c=>c[1]==="Performance by domain"));assert.ok(a.calls.some(c=>c[1]==="5 of 5 cases verified across all four models"));}
    if(n===749){assert.ok(a.calls.some(c=>c[1]==="Two priorities."));assert.ok(a.calls.some(c=>c[1]==="Two choices."));assert.ok(a.calls.some(c=>c[1]==="Trade-off: 11.9% observed leakage"));assert.ok(!a.calls.some(c=>c[1]==="SUPPORTING EVIDENCE"));}
  }
});

test("one hero and three compact competitor rows preserve joint leaders",()=>{
  const bundle=projectMeasuredRun(detail(),fixtures);
  const a=casePresentation(bundle.cases[0]);
  assert.equal(a.hero.model,COMPARE[1]);
  assert.equal(a.others.length,3);
  assert.deepEqual(a.ties,[COMPARE[1]]);
  const b=casePresentation(bundle.cases[1]);
  assert.equal(b.ties.length,3);
  assert.equal(b.others.filter(v=>b.ties.includes(v.model)).length,2);
  assert.equal(new Set([b.hero.model,...b.others.map(v=>v.model)]).size,4);
});

test("domain summary includes non-showcase fixtures and common verified coverage only",()=>{
  const extra=fixture("hc06-pos","healthcare","Record: A42","A42");
  const data=detail();const all=[...fixtures,extra];data.docSpans[extra.id]=document(extra,0);
  const summary=summarizeDomains(all,data.docSpans);
  assert.equal(summary[0].expected,3);assert.equal(summary[0].verified,3);
  assert.equal(projectCase(extra,data.docSpans[extra.id]),null);
  data.docSpans[extra.id].models[COMPARE[0]].valid=false;
  const incomplete=summarizeDomains(all,data.docSpans)[0];
  assert.equal(incomplete.expected,3);assert.equal(incomplete.verified,2);
  assert.deepEqual(incomplete.rows,summarizeDomains(fixtures,data.docSpans)[0].rows);
  assert.equal(outcome({missed:0,extra:0}).label,"Exact mask coverage");
  assert.equal(outcome({missed:3,extra:0}).label,"3 sensitive chars exposed");
});

test("readable detection labels come from recorded model types, not gold labels",()=>{
  const f=fixtures[0],d=document(f,0);
  d.models[COMPARE[1]].redactions=d.models[COMPARE[1]].redactions.map(s=>({...s,pii_type:"lifestyle_info"}));
  const c=projectCase(f,d),v=c.variants[1];
  assert.deepEqual(c.expectedTypes,["Health condition"]);
  assert.deepEqual(v.detectedTypes,["Lifestyle information"]);
  assert.equal(v.missed,0);
  assert.equal(v.extra,0);
  assert.equal(v.unmatchedTypes,2);
  d.models[COMPARE[1]].redactions[0].pii_type="arbitrary raw model text";
  assert.deepEqual(projectCase(f,d).variants[1].detectedTypes,["Unclassified"]);
});
