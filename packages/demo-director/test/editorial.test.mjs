import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {validateEditorialPlan,dragProgress,fitContent,sampleFrames} from "../src/editorial-plan.mjs";
const plan=JSON.parse(await readFile(new URL("../examples/image-benchmark-editorial.json",import.meta.url),"utf8"));
test("golden-reference recipe validates, 700 frames, separate setup and captured drags",()=>{
  assert.equal(validateEditorialPlan(plan),plan);
  assert.equal(plan.video.width,1080);assert.equal(plan.video.height,1350);assert.equal(plan.video.fps,25);
  assert.equal(plan.scenes.reduce((n,s)=>n+s.frames,0),700);
  assert.equal(plan.viewport.deviceScaleFactor,2);
  assert.ok(plan.scenes.every(s=>s.setup_actions.length>0&&s.camera.type==="element"));
  for(const s of plan.scenes)for(const a of s.recorded_actions){
    assert.equal(a.type,"drag");assert.ok(a.from[0]>a.to[0]);
    assert.equal(dragProgress(a,a.startFrame),0);assert.equal(dragProgress(a,a.endFrame),1);
  }
  assert.equal(plan.scenes.at(-1).recorded_actions.length,0);
});
test("rejects ambiguous timing, script actions, invalid geometry and overlay overflow bounds",()=>{
  for(const mutate of [
    p=>p.scenes[0].recorded_actions[0].endFrame=p.scenes[0].frames,
    p=>p.scenes[0].recorded_actions.push(structuredClone(p.scenes[0].recorded_actions[0])),
    p=>p.scenes[0].recorded_actions[0].type="evaluate",
    p=>p.scenes[0].recorded_actions[0].from=[0,1],
    p=>p.layout.content.width=2000,
    p=>p.scenes[0].overlays[0].y=1320,
    p=>p.layout.overlays[2].background="red",
    p=>p.layout.overlays[2].padding=100,
    p=>p.viewport.deviceScaleFactor=3,
    p=>p.scenes[0].unknown="ignored",
    p=>p.scenes[0].recorded_actions[0].easing="random"
  ]){const p=structuredClone(plan);mutate(p);assert.throws(()=>validateEditorialPlan(p),undefined,String(mutate));}
});
test("contain preserves aspect ratio, cover crops and sampling includes first/mid/last",()=>{
  const r={x:60,y:222,width:960,height:960,fit:"contain"};
  assert.deepEqual(fitContent(1920,1080,r),{x:60,y:432,width:960,height:540,scale:.5});
  assert.equal(fitContent(1920,1080,{...r,fit:"cover"}).height,960);
  assert.deepEqual([...sampleFrames({frames:50})],[0,24,49]);
  assert.deepEqual([...sampleFrames({frames:1})],[0]);
});

test("recorded hover supports exact trigger or smooth bounded path",()=>{
  const p=structuredClone(plan),s=p.scenes[0];
  s.recorded_actions=[{type:"hover",target:{testId:"point-a"},startFrame:0},{type:"hover",from:{testId:"point-a"},target:{testId:"point-b"},startFrame:5,endFrame:12}];
  p.layout.showCursor=true;
  assert.equal(validateEditorialPlan(p),p);
  for(const mutate of [x=>x.scenes[0].recorded_actions[1].endFrame=5,x=>delete x.scenes[0].recorded_actions[1].from,x=>x.layout.showCursor="yes"]){
    const q=structuredClone(p);mutate(q);assert.throws(()=>validateEditorialPlan(q));
  }
});
