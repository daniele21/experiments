import test from "node:test";
import assert from "node:assert/strict";
import {FORMAT,SCENES,totalFrames,sceneStart,frameState,formatPercent} from "../src/presentation/model.js";
import {evidence} from "../src/presentation/evidence.js";
import {drawFrame} from "../src/presentation/renderer.js";

test("portrait timeline allocates all 775 frames exactly",()=>{
  assert.equal(totalFrames,775);
  assert.deepEqual(FORMAT,{width:1080,height:1350,fps:25});
  assert.deepEqual(SCENES.map((_,i)=>sceneStart(i)),[0,175,350,575]);
  for(let f=0;f<totalFrames;f++){
    const s=frameState(f);
    assert.ok(s.localFrame>=0&&s.localFrame<s.frames);
    assert.equal(f,sceneStart(s.index)+s.localFrame);
    assert.ok([s.focus,...s.reveal,s.compare,s.bars,s.conclusion].every(n=>n>=0&&n<=1));
  }
  assert.throws(()=>frameState(-1));assert.throws(()=>frameState(775));
});
test("progressive redaction holds exact final state",()=>{
  const a=frameState(175),b=frameState(349);
  assert.deepEqual(a.reveal,[0,0,0]);assert.deepEqual(b.reveal,[1,1,1]);
  assert.equal(frameState(574).compare,1);assert.equal(frameState(774).bars,1);
});
test("reviewed aggregate snapshot is scoped to one cohort",()=>{
  assert.equal(evidence.cases,46);assert.equal(evidence.rows.length,4);
  assert.match(evidence.sourceBlob,/^[a-f0-9]{40}$/);
  assert.match(evidence.runId,/^20261013T082146Z-suite-/);
  assert.equal(evidence.rows.find(r=>r.model==="qwen3.5-9b-q4km").leakage,0);
  assert.equal(formatPercent(.24548192771084337),"24.55%");
  assert.equal(formatPercent(0),"0%");assert.equal(formatPercent(1),"100%");
  assert.throws(()=>formatPercent(2));
});
test("all scene frames are deterministic and render through the same canvas contract",()=>{
  function fake(){
    const calls=[];
    const ctx=new Proxy({measureText:s=>({width:s.length*25})},{
      get(target,key){return key in target?target[key]:(...args)=>{calls.push([key,...args]);};},
      set(target,key,value){target[key]=value;calls.push([key,value]);return true;},
    });
    return {calls,canvas:{...FORMAT,getContext:()=>ctx}};
  }
  for(const n of [0,80,174,175,260,349,350,440,574,575,675,774]){
    const a=fake(),b=fake();assert.deepEqual(drawFrame(a.canvas,n),drawFrame(b.canvas,n));assert.deepEqual(a.calls,b.calls);
    assert.ok(a.calls.some(c=>c[0]==="fillText"));
  }
  assert.throws(()=>drawFrame({width:100,height:100},0));
});
