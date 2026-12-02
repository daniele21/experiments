// Real MCB React application, synthetic repository fixture only.
// Never publish this video as measured results.
import assert from "node:assert/strict";
import {mkdtemp,readFile,writeFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
const exec=promisify(execFile);
const temp=await mkdtemp(join(tmpdir(),"director-mcb-"));
const run=(command,args)=>exec(process.execPath,["cli.mjs",command,...args],{timeout:120000});
try{
  const plan=JSON.parse(await readFile("examples/mcb-exploration.json","utf8"));
  plan.states=plan.states.slice(0,1);
  const exploration=join(temp,"exploration.json");await writeFile(exploration,JSON.stringify(plan));
  const rejected=join(temp,"rejected");
  await assert.rejects(run("explore",["--exploration",exploration,"--output",rejected]),/rejected visible evidence/);
  await assert.rejects(access(rejected+".zip"));
  // Explicit test-only relaxation, NOT a change to the checked-in real-data recipe.
  const testPlan=JSON.parse(await readFile("examples/mcb-exploration.json","utf8"));
  testPlan.states=testPlan.states.filter(s=>["overview","compare","compare-dataset-detail"].includes(s.id));
  for(const s of testPlan.states)s.rejectVisible=[];
  await writeFile(exploration,JSON.stringify(testPlan));
  const out=join(temp,"explored");
  await run("explore",["--exploration",exploration,"--output",out]);
  const m=JSON.parse(await readFile(join(out,"manifest.json"),"utf8"));
  assert.equal(m.states.length,3);
  assert.ok(m.states.some(s=>s.id==="compare-dataset-detail"&&s.candidates[0].width>100));
  const storyboard=JSON.parse(await readFile("examples/mcb-editorial.json","utf8"));
  storyboard.setup=storyboard.setup.filter(a=>a.type!=="reject-visible");
  storyboard.layout.overlays[0].text="TEST FIXTURE / NOT MEASURED DATA";
  storyboard.scenes=storyboard.scenes.slice(0,3).map(s=>({...s,frames:3,setup_actions:s.setup_actions.filter(a=>a.type!=="reject-visible")}));
  const file=join(temp,"storyboard.json");await writeFile(file,JSON.stringify(storyboard));
  const video=join(temp,"render");
  await run("render",["--storyboard",file,"--output",video,"--preset","fast"]);
  const metadata=JSON.parse(await readFile(join(video,"metadata.json"),"utf8"));
  assert.equal(metadata.encodedFrames,9);
  assert.equal(metadata.media.codec_name,"h264");
  assert.equal(metadata.scenes.length,3);
  console.log("MCB Director acceptance passed: real React UI, fixture guard, compare dialog, same compositor, 9 exact frames (fixture only).");
}finally{await rm(temp,{recursive:true,force:true});}
