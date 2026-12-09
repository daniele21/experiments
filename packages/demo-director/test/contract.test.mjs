import test from "node:test";
import assert from "node:assert/strict";
import {validateStoryboard,allocateFrames,localPage,localOrigin} from "../src/contract.ts";
import {acquireApplication} from "../src/runtime.ts";
const plan=()=>({version:1,application:{origin:"http://127.0.0.1:8080",path:"/"},video:{width:1080,height:1350,fps:25},setup:[],scenes:[{id:"one",title:"Example",frames:50,actions:[{type:"click",target:{role:"button",name:"Show results"}}],camera:{type:"element",target:{testId:"results"}}}]});
test("app-independent storyboard validates and allocation preserves exact duration",()=>{
  assert.deepEqual(validateStoryboard(plan()),plan());
  assert.deepEqual(allocateFrames([2,3,4,5,3,5,4,2],700),[50,75,100,125,75,125,100,50]);
  assert.throws(()=>allocateFrames([1,1,1],1));
});
test("rejects foreign origins, path escapes, raw scripts and invalid crops",()=>{
  for(const mutate of [p=>p.application.origin="https://example.com",p=>p.application.path="/\\example.com",p=>p.scenes[0].actions=[{type:"evaluate",code:"alert(1)"}],p=>p.scenes[0].camera={type:"region",x:.9,y:0,width:.5,height:1},p=>p.scenes.push(p.scenes[0]),p=>p.video.width=999,p=>p.scenes[0].actions[0].target={role:"button",name:"a",css:"b"}]){
    const p=plan();mutate(p);assert.throws(()=>validateStoryboard(p));
  }
  assert.throws(()=>localPage("http://localhost","//other"));
  assert.equal(localOrigin("http://[::1]:5173").hostname,"[::1]");
});
test("existing application is reused; owned server closes once",async()=>{
  let probes=0,closes=0;
  const ui=await acquireApplication("http://localhost:5173",{probe:async()=>++probes===1?null:{ok:true},start:async()=>({listen:async()=>{},close:async()=>{closes++;}})});
  assert.equal(ui.owned,true);assert.deepEqual(ui.data,{ok:true});await Promise.all([ui.close(),ui.close()]);assert.equal(closes,1);
  const existing=await acquireApplication("http://localhost:5173",{probe:async()=>({ok:true}),start:async()=>assert.fail("should reuse")});
  assert.equal(existing.owned,false);await existing.close();
});
test("owned server closes on failed readiness",async()=>{
  let closes=0;
  await assert.rejects(acquireApplication("http://localhost:5173",{probe:async()=>null,start:async()=>({listen:async()=>{},close:async()=>{closes++;}})}),/did not become reachable/);
  assert.equal(closes,1);
});
