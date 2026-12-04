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
import {createBrowserController} from "../src/browser.ts";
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
  console.log("MCB editorial compiler acceptance passed: CLI catalog/compile, fixture rejection, real UI semantic plan, exact sample timeline and snapshot binding.");
}finally{if(browser)await browser.close();await rm(temp,{recursive:true,force:true});}
