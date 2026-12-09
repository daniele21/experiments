import {buildLocalEvidence,timeLabel,editorialTiming} from "./src/local-evidence.js";
import test from "node:test";
import assert from "node:assert/strict";
import {collectTriplets,resolveSelections,makeDetailScenes} from "./src/detail-showcase.js";
import {cropRect,frameState,presentationFacts} from "./src/presentation-model.js";
const row=(id,model_key,provider_metadata={})=>({valid:true,artifact_id:id,artifact_sha256:"a".repeat(64),artifact_url:"/api/artifact",model_key,provider_metadata});
const c=(id,model="flux")=>({id,promptId:id,families:[{base:row(id,"hr-"+model+"-native-1024"),refined:row(id+"-sr","sr",{kandinsky_imagesr:{source_artifact_id:id}}),control:row(id+"-l","l",{interpolation:{source_artifact_id:id}})}]});
const get=(cases)=>collectTriplets(cases,{},f=>f.refined,f=>f.control);
function setup(){
  const pairs=get([c("one"),c("two","qwen")]);
  const catalog={candidates:pairs.map((pair,i)=>({id:"roi"+i,pairKey:pair.key,region:{x:.5,y:.6,zoom:i?8:4},artifacts:Object.fromEntries(["original","refined","control"].map(k=>[k,{id:pair[k].id,sha256:pair[k].sha256}]))}))};
  const selection={selections:[{id:"roi0",label:"Eye"},{id:"roi1",label:"Feather"}]};
  return {pairs,catalog,selection};
}
test("reject unmatched or absent same-source controls",()=>{
  const broken=c("one");broken.families[0].control.provider_metadata.interpolation.source_artifact_id="different";
  assert.equal(get([broken]).length,0);
  delete broken.families[0].control;
  assert.equal(get([broken]).length,0);
});
test("all zoom crops stay aligned and bounded",()=>{
  for(const zoom of [4,6,8,10,12])for(const x of [0,.5,1]){
    const a=cropRect({x,y:x,zoom},1024),b=cropRect({x,y:x,zoom},4096);
    for(const k of ["x","y","w","h"])assert.ok(Math.abs(a[k]*4-b[k])<1e-8);
    assert.ok(b.x>=0&&b.x+b.w<=4096+1e-8);
    assert.ok(Math.abs(b.w-4096/zoom)<1e-8);
  }
  assert.throws(()=>cropRect({x:.5,y:.5,zoom:3},1024));
});
test("multi-case cut is zoom-only and exactly 24 seconds; final holds the hook",()=>{
  const {pairs,catalog,selection}=setup();
  const scenes=makeDetailScenes(resolveSelections(catalog,selection,pairs),24);
  assert.equal(scenes.reduce((n,s)=>n+s.frames,0),600);
  assert.ok(scenes.every(s=>s.region&&s.kind!=="full"));
  assert.equal(scenes[1].model,"qwen");
  assert.equal(scenes.at(-1).pair.key,scenes[0].pair.key);
  for(const s of scenes.slice(0,-1))assert.ok(frameState(s,0).split>frameState(s,s.frames-1).split);
  assert.equal(frameState(scenes.at(-1),10).split,.5);
});
test("reject duplicate prompts, changed provenance, and arbitrary zoom",()=>{
  const {pairs,catalog,selection}=setup();
  assert.throws(()=>resolveSelections(catalog,{selections:[selection.selections[0],selection.selections[0]]},pairs));
  const changed=structuredClone(catalog);changed.candidates[0].artifacts.refined.sha256="b".repeat(64);
  assert.throws(()=>resolveSelections(changed,selection,pairs),/identity changed/);
  catalog.candidates[0].region.zoom=3;
  assert.throws(()=>resolveSelections(catalog,selection,pairs),/Invalid reviewed crop/);
});

test("deep zoom selections are accepted and push-in arrives exactly before reveal",()=>{
  const {pairs,catalog,selection}=setup();
  catalog.candidates[0].region={x:0,y:1,zoom:12};
  catalog.candidates[1].region={x:.8,y:.2,zoom:10};
  const scenes=makeDetailScenes(resolveSelections(catalog,selection,pairs),30,"push-in");
  assert.equal(scenes.reduce((n,s)=>n+s.frames,0),750);
  for(const s of scenes.slice(0,-1)){
    const first=frameState(s,0),target=cropRect(s.region,1);
    assert.deepEqual(first.viewport,{x:0,y:0,w:1,h:1});
    assert.equal(first.showSlider,false);
    let last=1;
    for(let i=0;i<s.frames;i++){
      const state=frameState(s,i),v=state.viewport;
      assert.ok(v.w<=last+1e-10);last=v.w;
      assert.ok(v.x>=0&&v.y>=0&&v.x+v.w<=1+1e-10&&v.y+v.h<=1+1e-10);
      if(!state.showSlider)assert.equal(state.split,1);
      else assert.deepEqual(v,target);
    }
    const arrived=frameState(s,Math.ceil((s.frames-1)*.43));
    assert.deepEqual(arrived.viewport,target);
    assert.equal(arrived.showSlider,false);
    assert.ok(Math.abs(frameState(s,s.frames-1).split-.08)<1e-8);
  }
  assert.equal(scenes.at(-1).motion,undefined);
  assert.equal(frameState(scenes.at(-1),0).split,.5);
});

test("mobile header separates 4× upscale from actual live view zoom and model roles",()=>{
  for(const [model,zoom,generator] of [["flux",12,"FLUX.3 Klein"],["qwen",10,"Qwen Image 2.1 Turbo"]]){
    const s={model,region:{x:.5,y:.5,zoom},frames:125,kind:"detail",direction:"reveal",motion:"push-in"};
    const start=presentationFacts(s,frameState(s,0));
    const middle=presentationFacts(s,frameState(s,35));
    const end=presentationFacts(s,frameState(s,124));
    for(const f of [start,middle,end]){
      assert.equal(f.generator,generator);
      assert.equal(f.enhancer,"Kandinsky ImageSR 2.0");
      assert.equal(f.upscaleLabel,"4× upscale");
      assert.equal(f.sourceSize,"1024 × 1024");
      assert.equal(f.outputSize,"4096 × 4096");
    }
    assert.equal(start.zoomLabel,"1×");
    assert.ok(parseFloat(middle.zoomLabel)>1&&parseFloat(middle.zoomLabel)<zoom);
    assert.equal(end.zoomLabel,zoom+"×");
    assert.equal(end.phase,"Same region · Matched scale");
    const final={...s,kind:"final",motion:undefined,direction:undefined};
    assert.equal(presentationFacts(final,frameState(final,0)).zoomLabel,zoom+"×");
    const legacy={...final,region:{x:.5,y:.5}};
    assert.equal(presentationFacts(legacy,frameState(legacy,0)).zoomLabel,"4.3×");
  }
});

test("last-reveal ends on the last distinct subject with exactly five seconds per scene",()=>{
  const {pairs,catalog,selection}=setup();
  const base=resolveSelections(catalog,selection,pairs);
  const selected=Array.from({length:5},(_,i)=>({...base[i%2],pair:{...base[i%2].pair,key:"case"+i},candidateId:"roi"+i}));
  const scenes=makeDetailScenes(selected,25,"push-in","last-reveal");
  assert.equal(scenes.length,5);
  assert.equal(scenes.reduce((n,s)=>n+s.frames,0),625);
  assert.ok(scenes.every(s=>s.frames===125&&s.motion==="push-in"&&s.direction==="reveal"));
  assert.deepEqual(scenes.map(s=>s.candidateId),selected.map(s=>s.candidateId));
  const last=scenes.at(-1);
  assert.equal(last.kind,"detail");
  assert.equal(frameState(last,0).showSlider,false);
  assert.ok(Math.abs(frameState(last,last.frames-1).split-.08)<1e-8);
  assert.equal(makeDetailScenes(selected,30,"push-in").length,6);
  assert.throws(()=>makeDetailScenes(selected,14,"push-in","last-reveal"),/three seconds/);
  assert.throws(()=>makeDetailScenes(selected,25,"push-in","unknown"),/ending/);
});

test("local evidence uses all matched samples and median of per-case stage sums",()=>{
  const runId="run-1",prompts=Array.from({length:10},(_,i)=>"prompt"+i),pairs=[],rows=[];
  for(const model of ["flux","qwen"])for(const [i,promptId] of prompts.entries()){
    const pair={model,promptId};
    for(const [role,suffix,ms] of [["original","",(i<5?100:300)*1000],["refined","-sr4",(i<5?300:100)*1000],["control","-lanczos4",800]]){
      const model_key="hr-"+model+"-native-1024"+suffix,id=model_key+"-"+promptId;
      pair[role]={id,sha256:"a".repeat(64)};
      rows.push({run_id:runId,artifact_id:id,artifact_sha256:pair[role].sha256,model_key,prompt_id:promptId,sample_index:0,valid:true,latency_ms:ms});
    }
    pairs.push(pair);
  }
  const input={runId,pairs,rows,manifest:{parameters:{profile:"highres_showcase",prompt_ids:prompts,outputs_per_prompt:1}},hardware:{runId,computer:"Mac mini M6",memoryGiB:32}};
  const e=buildLocalEvidence(input);
  assert.equal(e.samples,20);assert.equal(e.frames,125);
  assert.equal(e.generationSeconds,200);assert.equal(e.srSeconds,200);assert.equal(e.combinedSeconds,400);
  assert.equal(timeLabel(345.359),"5m 45s");
  assert.throws(()=>buildLocalEvidence({...input,hardware:{...input.hardware,runId:"other"}}),/run-bound/);
  assert.throws(()=>buildLocalEvidence({...input,rows:rows.slice(1)}),/Incomplete/);
  rows[0].latency_ms=0;
  assert.throws(()=>buildLocalEvidence(input),/invalid matched stage/);
});

test("optional one-second thumbnail opener preserves all five scene durations and the evidence card",()=>{
  const scenes=Array.from({length:5},()=>({frames:125}));
  const card={frames:125};
  assert.deepEqual(editorialTiming(scenes,card,false,25),{openingFrames:0,frames:750});
  assert.deepEqual(editorialTiming(scenes,card,true,25),{openingFrames:25,frames:775});
  assert.deepEqual(editorialTiming(scenes,null,true,25),{openingFrames:25,frames:650});
  assert.ok(scenes.every(s=>s.frames===125));
  assert.throws(()=>editorialTiming([],card,true,25),/Invalid editorial timing/);
});
