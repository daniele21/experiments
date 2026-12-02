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
