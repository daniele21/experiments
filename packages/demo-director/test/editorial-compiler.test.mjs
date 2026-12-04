import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {adapterFor,compileBrief,verifyCompilation,digest} from "../src/editorial-compiler.mjs";
const fixture=JSON.parse(await readFile(new URL("../../../experiments/model-capability-benchmark/dashboard/src/data/overview.fixture.json",import.meta.url),"utf8"));
// Test-only synthetic source, never accepted as measured data in production UI.
const source=()=>({...structuredClone(fixture),fixture:false});
const brief=(extra={})=>({version:1,experiment:"mcb",models:["qwen3.5-9b-q4km","nemotron-nano-4b-q8"],editorial_angle:"deployment_tradeoff",duration_seconds:30,format:"4:5",...extra});
const frames=p=>p.storyboard.scenes.reduce((n,s)=>n+s.frames,0);

test("evidence catalog rejects fixtures and exposes observed model/task identities",async()=>{
  const adapter=await adapterFor("mcb");
  assert.throws(()=>adapter.catalog(fixture),/No real projected/);
  const c=adapter.catalog(source());
  assert.equal(c.models.length,fixture.decision.model_summaries.length);
  assert.ok(c.tasks.every(t=>t.key.includes("::")));
  assert.ok(c.visuals.frontier&&c.editorialAngles.reasoning_cost);
  assert.match(c.sourceDigest,/^[a-f0-9]{64}$/);
});
test("same brief and snapshot generate the same plan, exact duration and optional measured neighbor",async()=>{
  const p=await compileBrief(brief(),source());
  assert.deepEqual(p,await compileBrief(brief(),source()));
  assert.equal(frames(p),750);
  assert.equal(p.decision.selectedScenes[0].view,"frontier");
  assert.equal(p.decision.selectedScenes[0].evidence.neighbor.key,"nemotron-nano-4b");
  assert.ok(p.storyboard.scenes[0].recorded_actions.some(a=>a.target.css?.includes('data-context-neighbor')));
  assert.ok(!p.decision.selectedScenes.some(s=>s.view==="evidence"));
  assert.equal((await verifyCompilation(p)).id,"mcb");
  const changed=structuredClone(p);changed.storyboard.scenes[0].title="Edited";
  await assert.rejects(verifyCompilation(changed),/digest mismatch/);
});
test("another model set and editorial angle generate genuinely different scenes",async()=>{
  const p=await compileBrief(brief({models:["qwen3.5-2b-q4km","nemotron-nano-4b","qwen3.5-0.8b-q4km"],editorial_angle:"architecture_tradeoff",duration_seconds:25}),source());
  assert.equal(frames(p),625);
  assert.equal(p.decision.selectedScenes[0].view,"latency");
  assert.ok(p.storyboard.scenes[0].recorded_actions.some(a=>a.target.css?.includes('data-selected-slot="C"')));
  assert.ok(p.storyboard.scenes[0].setup_actions[0].path.includes("modelC=qwen3.5-0.8b-q4km"));
  assert.ok(p.decision.limitations.some(x=>x.includes("causal")));
});
test("custom semantic task selection resolves exact dataset and page",async()=>{
  const task="mathematical-reasoning::math-reasoning-controlled-v2";
  const p=await compileBrief(brief({editorial_angle:"custom",duration_seconds:12,scenes:[{view:"capabilities",tasks:[task]},{view:"resources"}]}),source());
  assert.equal(frames(p),300);
  assert.equal(p.decision.selectedScenes[0].evidence.task.key,task);
  assert.ok(p.storyboard.scenes[0].setup_actions.some(a=>a.target?.testId==="clean-task-"+task));
  assert.equal(new URL(p.storyboard.scenes[0].setup_actions[0].path,"http://localhost").searchParams.get("task"),task);
  await assert.rejects(compileBrief(brief({editorial_angle:"custom",scenes:[{view:"capabilities",tasks:["not-a-task"]}]}),source()),/Unsupported task/);
});
test("unavailable views and neighbors are handled explicitly, not invented",async()=>{
  const b=brief({models:["qwen3.5-9b-q4km","qwen3.5-0.8b-q4km"]});
  const p=await compileBrief(b,source());
  assert.equal(p.decision.selectedScenes[0].evidence.neighbor,null);
  assert.ok(p.decision.skipped.some(s=>s.view==="frontier-neighbor"));
  assert.ok(!p.storyboard.scenes[0].recorded_actions.some(a=>a.target.css?.includes("data-context-neighbor")));
  const api=brief({models:["qwen3.5-9b-q4km","gpt-5.6-luna"]});
  const q=await compileBrief(api,source());
  assert.equal(q.decision.selectedScenes[0].view,"latency");
  assert.ok(q.decision.skipped.some(s=>s.view==="frontier"));
  assert.ok(q.decision.skipped.some(s=>s.view==="resources"));
  await assert.rejects(compileBrief({...api,scenes:[{view:"frontier"}]},source()),/Insufficient evidence/);
  await assert.rejects(compileBrief({...b,scenes:[{view:"frontier",neighbor:true}]},source()),/adjacent/);
});
test("short preset trims low-priority scenes; explicit invalid input fails closed",async()=>{
  const p=await compileBrief(brief({editorial_angle:"capability_strengths",duration_seconds:12}),source());
  assert.equal(frames(p),300);
  assert.ok(p.decision.skipped.some(s=>s.reason.includes("duration")));
  for(const extra of [{models:["missing","nemotron-nano-4b"]},{origin:"https://example.com"},{scenes:[{view:"evaluate",code:"alert(1)"}]},{format:"9:16"},{scenes:[{view:"frontier",neighbor:true}],duration_seconds:12}]){
    await assert.rejects(compileBrief(brief(extra),source()));
  }
  await assert.rejects(compileBrief(brief(),fixture),/No real projected/);
});
test("live snapshot verifier detects changed values and rejects fallback data",async()=>{
  const adapter=await adapterFor("mcb"),s=source(),p=await compileBrief(brief(),s);
  await adapter.verifyLive({evaluate:async()=>s},p.sourceDigest);
  const changed=structuredClone(s);changed.decision.model_summaries[0].latency_p50_ms+=1;
  await assert.rejects(adapter.verifyLive({evaluate:async()=>changed},p.sourceDigest),/snapshot changed/);
  await assert.rejects(adapter.verifyLive({evaluate:async()=>fixture},p.sourceDigest),/No real projected/);
  assert.equal(digest({a:1,b:2}),digest({b:2,a:1}));
});


test("task spotlight is the default, with list mode available and evidence-derived headline",async()=>{
  const task="mathematical-reasoning::math-reasoning-controlled-v2";
  const config=brief({editorial_angle:"custom",duration_seconds:"auto",scenes:[{view:"capabilities",tasks:[task]},{view:"latency"},{view:"resources"}]});
  const p=await compileBrief(config,source());
  assert.equal(p.decision.timing.mode,"auto");
  assert.equal(frames(p),p.decision.timing.durationSeconds*25);
  assert.equal(p.decision.selectedScenes[0].evidence.detail,"spotlight");
  const url=new URL(p.storyboard.scenes[0].setup_actions[0].path,"http://localhost");
  assert.equal(url.searchParams.get("spotlight"),"1");
  assert.match(url.searchParams.get("headline"),/Math benchmark v2/);
  assert.ok(!p.storyboard.scenes[0].setup_actions.some(a=>a.type==="hover"));
  const list=await compileBrief({...config,scenes:[{view:"capabilities",tasks:[task],detail:"list"},{view:"resources"}]},source());
  assert.equal(list.decision.selectedScenes[0].evidence.detail,"list");
  assert.ok(list.storyboard.scenes[0].setup_actions.some(a=>a.type==="hover"));
  assert.equal(new URL(list.storyboard.scenes[0].setup_actions[0].path,"http://localhost").searchParams.get("spotlight"),null);
  await assert.rejects(compileBrief({...config,scenes:[{view:"latency",detail:"spotlight"}]},source()),/Invalid task detail/);
});


test("narrative uses signed evidence and rejects unsupported claims or mismatched expected values",async()=>{
  const config=brief({editorial_angle:"custom",duration_seconds:"auto",scenes:[{view:"latency",role:"tradeoff",message:{claim:"latency_ratio"},emphasis:"latency_ratio"},{view:"resources",role:"takeaway",message:{claim:"memory_difference"},emphasis:"memory_difference"}]});
  const p=await compileBrief(config,source());
  const a=p.decision.models[0],b=p.decision.models[1];
  assert.equal(p.decision.selectedScenes[0].narrative.claim.value,b.latencyP50Ms/a.latencyP50Ms);
  assert.equal(p.decision.selectedScenes[1].narrative.claim.value,(b.peakRssBytes/a.peakRssBytes-1)*100);
  assert.ok(p.storyboard.scenes[0].setup_actions[0].path.includes("emphasis=latency_ratio"));
  await assert.rejects(compileBrief({...config,scenes:[{view:"latency",message:{claim:"latency_ratio",expected:999}}]},source()),/Expected value disagrees/);
  await assert.rejects(compileBrief({...config,scenes:[{view:"latency",message:{claim:"memory_difference"}}]},source()),/Claim not supported/);
  await assert.rejects(compileBrief({...config,scenes:[{view:"latency",headline:"100x faster"}]},source()),/Unknown or invalid/);
  await assert.rejects(compileBrief({...config,scenes:[{view:"latency",emphasis:"latency_ratio"}]},source()),/Emphasis requires/);
});
