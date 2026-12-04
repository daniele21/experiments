import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {validateExploration} from "../src/exploration.mjs";
import {validateEditorialPlan} from "../src/editorial-plan.mjs";
const read=async n=>JSON.parse(await readFile(new URL("../examples/"+n+".json",import.meta.url),"utf8"));
test("both real application exploration recipes validate, and editorial revision stays at 700 frames",async()=>{
  for(const name of ["image-benchmark-exploration","mcb-exploration"])assert.ok(validateExploration(await read(name)).states.length>=4);
  for(const name of ["image-benchmark-editorial-v3","mcb-editorial"]){const p=validateEditorialPlan(await read(name));assert.equal(p.scenes.reduce((n,s)=>n+s.frames,0),700);}
  const v=await read("image-benchmark-editorial-v3");assert.equal(v.scenes[0].overlays[1].text,"Eye detail");
});
test("rejects foreign navigation, unsupported actions, unbounded and duplicate states and camera IDs",async()=>{
  const base=await read("mcb-exploration");
  for(const mutate of [p=>p.states[0].path="//external.com",p=>p.states[0].actions.push({type:"navigate",path:"/\\external.com"}),p=>p.states[0].actions.push({type:"evaluate",code:"alert(1)"}),p=>p.states.push(p.states[0]),p=>p.states[0].candidates.push(p.states[0].candidates[0]),p=>p.viewport.deviceScaleFactor=3,p=>p.states[0].rejectVisible=[{}]]){
    const p=structuredClone(base);mutate(p);assert.throws(()=>validateExploration(p),undefined,String(mutate));
  }
});

test("clean MCB suite covers seven views, with a 700-frame cross-panel edit",async()=>{
  const exploration=validateExploration(await read("mcb-clean-suite-exploration"));
  assert.equal(exploration.states.length,7);
  assert.ok(exploration.states.every(s=>s.rejectVisible.some(t=>t.testId==="presentation-fixture")));
  const p=validateEditorialPlan(await read("mcb-clean-suite"));
  assert.equal(p.scenes.reduce((n,s)=>n+s.frames,0),700);
  assert.equal(p.scenes.length,6);
  assert.ok(p.scenes.some(s=>s.camera.target.testId==="mcb-frontier-presentation"));
});

test("context frontier reveal stays in one continuous scene and retains exact edit duration",async()=>{
  const p=validateEditorialPlan(await read("mcb-context-frontier"));
  assert.equal(p.scenes.reduce((n,s)=>n+s.frames,0),700);
  assert.equal(p.scenes[0].frames,350);
  assert.equal(p.scenes[0].recorded_actions.filter(a=>a.type==="click")[0].target.testId,"context-frontier-toggle");
  assert.ok(p.scenes.every(s=>s.camera.target.testId==="mcb-presentation"));
  assert.ok(p.setup.some(a=>a.target?.css?.includes('data-context-eligible="true"')));
});

test("revised context story records two-stage reveal, zoom and adjacent point",async()=>{
  const p=validateEditorialPlan(await read("mcb-context-frontier-v2"));
  assert.equal(p.scenes.reduce((n,s)=>n+s.frames,0),800);
  const a=p.scenes[0].recorded_actions;
  assert.deepEqual(a.filter(x=>x.type==="click").map(x=>x.target.testId),["context-frontier-points","context-frontier-toggle","context-zoom-toggle"]);
  assert.ok(a.some(x=>x.target.css?.includes('data-context-neighbor="lower"')));
});

test("MCB editorial cut retains evidence caveats in UI without standalone coverage scene",async()=>{
  const p=validateEditorialPlan(await read("mcb-context-frontier-v3"));
  assert.equal(p.scenes.reduce((n,s)=>n+s.frames,0),700);
  assert.deepEqual(p.scenes.map(s=>s.id),["context-frontier","tasks","resources"]);
  const v2=await read("mcb-context-frontier-v2");
  assert.deepEqual(p.scenes,v2.scenes.slice(0,3));
});
