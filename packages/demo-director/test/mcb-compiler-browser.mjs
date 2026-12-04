// Real dashboard + compiler integration, exclusively synthetic test evidence.
// The fixture flag is removed only inside this isolated test so that the
// normal evidence contract is exercised. Every captured frame is test-labeled.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {mkdtemp,readFile,writeFile,mkdir,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {compileBrief,verifyCompilation} from "../src/editorial-compiler.mjs";
import {renderEditorial} from "../src/editorial-renderer.mjs";
import {createBrowserController,assertCaptureLayout} from "../src/browser.ts";
const exec=promisify(execFile);
const temp=await mkdtemp(join(tmpdir(),"director-compiler-"));
const run=(command,args)=>exec(process.execPath,["cli.mjs",command,...args],{timeout:120000});
const fixture=JSON.parse(await readFile("../../experiments/model-capability-benchmark/dashboard/src/data/overview.fixture.json","utf8"));
const source={...fixture,fixture:false};
const brief={version:1,experiment:"mcb",models:["qwen3.5-9b-q4km","nemotron-nano-4b-q8"],editorial_angle:"custom",duration_seconds:20,scenes:[{view:"frontier"},{view:"capabilities",tasks:["mathematical-reasoning::math-reasoning-controlled-v2"]},{view:"resources"}]};
let browser;
try{
  const evidence=join(temp,"overview.json"),briefPath=join(temp,"brief.json");
  await writeFile(evidence,JSON.stringify(source));await writeFile(briefPath,JSON.stringify(brief));
  await run("catalog",["--experiment","mcb","--evidence",evidence,"--output",join(temp,"catalog")]);
  await access(join(temp,"catalog.zip"));
  const catalog=JSON.parse(await readFile(join(temp,"catalog/catalog.json"),"utf8"));
  await run("compile",["--brief",briefPath,"--evidence",evidence,"--output",join(temp,"compiled")]);
  const compiledPath=join(temp,"compiled/compilation.json");
  const compilation=JSON.parse(await readFile(compiledPath,"utf8"));
  assert.deepEqual(compilation,await compileBrief(brief,source));
  assert.equal(compilation.sourceDigest,catalog.sourceDigest);
  // CLI must refuse to render the real app's fixture fallback.
  await assert.rejects(run("render",["--compilation",compiledPath,"--output",join(temp,"rejected"),"--samples-only"]),/No real projected MCB decision snapshot|MCB snapshot changed/);
  await assert.rejects(access(join(temp,"rejected.zip")));
  await assert.rejects(run("render",["--brief",briefPath,"--evidence",evidence,"--output",join(temp,"direct-rejected"),"--samples-only"]),/No real projected MCB decision snapshot|MCB snapshot changed/);
  // Inject the synthetic snapshot in a private browser, not in the local
  // results directory or the production CLI. No user data is modified.
  browser=await chromium.launch();
  const context=await browser.newContext({viewport:{width:1280,height:1350},deviceScaleFactor:1});
  await context.addInitScript(data=>{window.__MCB_OVERVIEW__=data},source);
  const page=await context.newPage();
  const plan=structuredClone(compilation.storyboard);
  plan.layout.overlays.push({text:"SYNTHETIC TEST / NOT MEASURED DATA",x:20,y:10,width:1040,height:40,fontSize:26,weight:700,color:"#ffffff",align:"center",background:"#712626"});
  await page.goto(plan.application.origin+plan.application.path);
  const adapter=await verifyCompilation(compilation);
  let checks=0;
  const verifyEvidence=async()=>{checks++;await adapter.verifyLive(page,compilation.sourceDigest)};
  await verifyEvidence();
  const controller=createBrowserController(page,{speed:4,initial:{x:640,y:675}});
  const output=join(temp,"preview");await mkdir(output);
  await renderEditorial({browser,page,controller,plan,output,samplesOnly:true,verifyEvidence});
  const metadata=JSON.parse(await readFile(join(output,"metadata.json"),"utf8"));
  assert.equal(metadata.frames,500);
  assert.equal(metadata.scenes.length,3);
  assert.equal(metadata.encodedFrames,0);
  assert.equal(checks,plan.scenes.length+2);
  assert.ok(metadata.scenes.every(s=>s.previews.length===3&&s.previews.every(p=>p.capture.width/p.capture.height===.8)));
  await page.evaluate(()=>{window.__MCB_OVERVIEW__.decision.model_summaries[0].latency_p50_ms+=1});
  await assert.rejects(verifyEvidence(),/snapshot changed/);
  // A separate synthetic source reproduces the real report's ambiguous
  // capability name, distinct dataset versions and long configuration keys.
  const second=structuredClone(source);
  const a=second.decision.model_summaries.find(m=>m.model_key==="qwen3.5-9b-q4km");
  const b=second.decision.model_summaries.find(m=>m.model_key==="nemotron-nano-4b-q8");
  for(const [m,newKey,firstScore,secondScore] of [[a,"gemma-4-12b-it-q4km",65,80],[b,"lfm2.5-24b-a2b-ud-q4-k-xl",92.5,75]]){
    const old=m.model_key;m.model_key=newKey;
    for(const row of second.decision.dataset_summaries.filter(r=>r.model_key===old))row.model_key=newKey;
    const row=second.decision.dataset_summaries.find(r=>r.model_key===newKey&&r.dataset_id==="math-reasoning-controlled-v2");
    row.capability_id="mathematical-reasoning-v2";row.primary_metric="final_answer_accuracy";row.sample_count=40;row.normalized_quality_score=secondScore;
    second.decision.dataset_summaries.push({...row,dataset_id:"math-reasoning-controlled-v3",normalized_quality_score:firstScore});
  }
  const story=await compileBrief({version:1,experiment:"mcb",models:[a.model_key,b.model_key],editorial_angle:"custom",duration_seconds:"auto",scenes:[
    {view:"capabilities",tasks:["mathematical-reasoning-v2::math-reasoning-controlled-v3"]},
    {view:"capabilities",tasks:["mathematical-reasoning-v2::math-reasoning-controlled-v2"]},
    {view:"latency"},{view:"resources"}
  ]},second);
  assert.equal(story.decision.timing.durationSeconds,21);
  const isolated=await browser.newContext({viewport:{width:1280,height:1350}});
  await isolated.addInitScript(data=>{window.__MCB_OVERVIEW__=data},second);
  const review=await isolated.newPage(),surface=review.getByTestId("mcb-presentation");
  const camera={type:"element",target:{testId:"mcb-presentation"}};
  const go=async scene=>review.goto(story.storyboard.application.origin+story.storyboard.scenes[scene].setup_actions[0].path);
  for(const [index,version,expected] of [[0,"v3","LFM 2.5 24B +27.5 pts"],[1,"v2","Gemma 4 12B +5.0 pts"]]){
    await go(index);
    await surface.getByTestId("clean-capabilities").waitFor();
    assert.equal(await surface.getByTestId("clean-capabilities").getAttribute("data-spotlight"),"true");
    assert.equal(await surface.locator(".mp-clean-task-list").count(),0);
    assert.match(await surface.locator("h2").innerText(),new RegExp("Math benchmark "+version));
    assert.ok((await surface.locator("h2").innerText()).includes(expected));
    if(index===0){assert.match(await surface.innerText(),/37\/40 correct/);assert.match(await surface.innerText(),/26\/40 correct/);}
    assert.ok(await assertCaptureLayout(review,camera)>=10);
    await review.setViewportSize({width:360,height:800});
    await review.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    assert.ok(await assertCaptureLayout(review,camera)>=10);
    await review.setViewportSize({width:1280,height:1350});
  }
  // The actual text-fit audit rejects a deliberately clipped label.
  // A resize/font-ready callback can refit the heading after an inline
  // assignment. Force the failure with a stylesheet that outranks fitting.
  const overflowStyle=await review.addStyleTag({content:'.mp-clean [data-director-fit="headline"]{font-size:150px !important;line-height:1.2 !important;}'});
  try{await assert.rejects(assertCaptureLayout(review,camera),/Capture layout overflow/);}
  finally{await overflowStyle.evaluate(el=>el.remove());}
  await go(2);
  await surface.getByTestId("presentation-scatter-speed").waitFor();
  const background=surface.locator('[data-model-key]:not([data-selected-slot])');
  for(const point of await background.all()){
    if(await point.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el})){await point.hover();break;}
  }
  const ctrl=createBrowserController(review,{speed:4});
  await ctrl.execute({type:"navigate",path:story.storyboard.scenes[2].setup_actions[0].path});
  await surface.getByTestId("scatter-focus-details").waitFor();
  assert.equal(await surface.locator(".mp-clean-comparison-grid .mp-clean-model-column").count(),2);
  assert.match(await surface.getByTestId("scatter-focus-details").innerText(),/Gemma 4 12B/);
  assert.match(await surface.getByTestId("scatter-focus-details").innerText(),/LFM 2.5 24B/);
  assert.ok(await assertCaptureLayout(review,camera)>0);
  await go(3);assert.ok(await assertCaptureLayout(review,camera)>0);
  await isolated.close();
  assert.ok(metadata.scenes.every(s=>s.layoutChecks>0));
  console.log("MCB spotlight acceptance passed: actual dataset versions, readable names, mobile/video title fit, clipping rejection, auto timing and neutral scene cursor.");
  console.log("MCB editorial compiler acceptance passed: CLI catalog/compile, fixture rejection, real UI semantic plan, exact sample timeline and snapshot binding.");
}finally{if(browser)await browser.close();await rm(temp,{recursive:true,force:true});}
