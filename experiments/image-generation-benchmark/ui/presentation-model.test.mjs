import assert from "node:assert/strict";
import test from "node:test";
import {makeStoryboard,validateStoryboard,frameState,cropRect,withRevealOnly} from "./src/presentation-model.js";

const region=(x,y,score)=>({x,y,score,kind:"ranked"});
const pair=(model,score)=>({model,original:{id:model+"-native",sha256:"a".repeat(64)},refined:{id:model+"-sr",sha256:"b".repeat(64)},regions:[region(.3,.4,score),region(.7,.6,score/2)]});
const input={runId:"run",caseId:'["p",0]',promptId:"p",sample:0,pairs:[pair("flux",1),pair("qwen",2)]};
test("28 second preset uses independent editorial hook and has exactly 700 frames",()=>{
  const plan=makeStoryboard(input);
  assert.deepEqual(plan.scenes.map(s=>s.frames),[50,75,100,125,75,125,100,50]);
  assert.equal(plan.scenes[0].model,"qwen");
  assert.equal(plan.scenes.at(-1).kind,"final");
  assert.equal(plan.scenes.reduce((n,s)=>n+s.frames,0),700);
  assert.deepEqual(validateStoryboard(JSON.parse(JSON.stringify(plan))),plan);
});
test("matched normalized crop and exact output scale at center and edge",()=>{
  for(const p of [region(0,0,1),region(.5,.4,1),region(1,1,1)]){
    const a=cropRect(p,1024),b=cropRect(p,4096);
    for(const k of ["x","y","w","h"])assert.equal(a[k]*4,b[k]);
    assert.equal(b.w,960);
    assert.ok(b.x>=0&&b.x+b.w<=4096&&b.y>=0&&b.y+b.h<=4096);
  }
  assert.deepEqual(cropRect(null,1024),{x:0,y:0,w:1024,h:1024});
});
test("all animated scenes monotonically reveal Kandinsky; final stays centered",()=>{
  const p=makeStoryboard(input);
  assert.equal(p.editorial.motion,"reveal-only");
  const hook=p.scenes[0];
  assert.equal(frameState(hook,0).split,.78);
  assert.ok(frameState(hook,8).split<.78);
  for(const scene of p.scenes){
    const splits=Array.from({length:scene.frames},(_,i)=>frameState(scene,i).split);
    if(scene.kind==="final"){
      assert.equal(scene.direction,undefined);
      assert.ok(splits.every(x=>x===.5));
    }else{
      assert.equal(scene.direction,"reveal");
      assert.ok(splits.every((x,i)=>i===0||x<=splits[i-1]+1e-12));
      assert.ok(Math.abs(splits[0]-(scene.kind==="hook"?.78:.92))<1e-8);
      assert.ok(Math.abs(splits.at(-1)-(scene.kind==="hook"?.22:.08))<1e-8);
    }
  }
  assert.equal(frameState(p.scenes[1],0).region,null);
  assert.deepEqual(p.scenes.at(-1).region,p.scenes.at(-2).region);
});
test("explicit reveal-only revision preserves the cut and legacy alternating replay",()=>{
  const old=makeStoryboard(input);
  delete old.editorial.motion;
  old.scenes[3].direction="compare";
  old.scenes[3].title="Reviewed hair";
  old.scenes[3].region={...old.scenes[3].region,x:.61};
  assert.equal(validateStoryboard(old),old);
  assert.equal(frameState(old.scenes[3],0).split,.08);
  const updated=withRevealOnly(old);
  assert.equal(updated.editorial.motion,"reveal-only");
  assert.deepEqual(updated.pairs,old.pairs);
  assert.deepEqual(updated.scenes.map(({direction,...s})=>s),old.scenes.map(({direction,...s})=>s));
  assert.equal(old.scenes[3].direction,"compare");
  assert.equal(updated.scenes[3].direction,"reveal");
  assert.equal(frameState(updated.scenes[3],0).split,.92);
  assert.deepEqual(withRevealOnly(updated),updated);
  const bad=structuredClone(updated);bad.scenes[3].direction="compare";
  assert.throws(()=>validateStoryboard(bad),/Reveal-only/);
});
test("mobile visibility can outrank the technical score; manual hook and labels override it",()=>{
  const args=structuredClone(input);
  args.pairs[0].regions[0].editorial={mobileDifference:8};
  args.pairs[1].regions[0].editorial={mobileDifference:1};
  assert.equal(makeStoryboard(args).editorial.hook,"flux:1");
  const p=makeStoryboard({...args,hook:"qwen:1",labels:{"qwen:1":"Eye and hair","flux:2":"Curly hair"}});
  assert.equal(p.editorial.hookSelection,"manual");
  assert.equal(p.scenes[0].title,"Eye and hair");
  assert.equal(p.scenes[3].title,"Curly hair");
  assert.equal(p.scenes[5].title,"Eye and hair");
  assert.throws(()=>makeStoryboard({...args,hook:"qwen:3"}),/Hook region not found/);
  assert.throws(()=>makeStoryboard({...args,labels:{"flux:3":"Hair"}}),/Invalid label/);
});
test("V1 storyboard replay retains the static hook and legacy sweep",()=>{
  const plan=makeStoryboard({...input,duration:33});
  plan.version=1;
  delete plan.editorial.motion;
  for(const scene of plan.scenes)delete scene.direction;
  assert.equal(validateStoryboard(plan).version,1);
  assert.equal(frameState(plan.scenes[0],10).split,.5);
  assert.equal(frameState(plan.scenes[1],0).split,.92);
});
test("one model and fallback regions do not invent extra details",()=>{
  const p=makeStoryboard({...input,pairs:[{...pair("flux",1),regions:[{x:.5,y:.5,score:0,kind:"fallback"}]}],duration:2});
  assert.equal(p.scenes.length,4);
  assert.equal(p.scenes.reduce((n,s)=>n+s.frames,0),50);
});
test("rejects altered format, invalid crop, and missing hash",()=>{
  for(const mutate of [p=>p.width=999,p=>p.scenes[0].region.x=2,p=>p.pairs[0].original.sha256="",p=>p.scenes[0].frames=0]){
    const p=structuredClone(makeStoryboard(input));mutate(p);
    assert.throws(()=>validateStoryboard(p));
  }
});
