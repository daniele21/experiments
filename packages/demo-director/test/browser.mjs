import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,readFile,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
const exec=promisify(execFile);
const html='<!doctype html><title>Independent metrics dashboard</title><h1>Model performance</h1><h2 id="ready" hidden>Dashboard ready</h2><button id="show">Show results</button><section data-testid="results" hidden style="width:300px;height:200px;background:#d3d5da"><h2>Latency: 12 ms</h2><canvas id="chart" width="100" height="80" style="touch-action:none;cursor:grab"></canvas><select aria-label="Model"><option>Model A</option><option>Model B</option></select></section><script>setTimeout(()=>document.querySelector("#ready").hidden=false,500);document.querySelector("#show").onclick=()=>document.querySelector("section").hidden=false</script>';
const server=createServer((req,res)=>{res.setHeader("Content-Type","text/html");res.end(html);});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
const temp=await mkdtemp(join(tmpdir(),"director-browser-"));
try{
  const inspect=join(temp,"inspect");
  await exec(process.execPath,["cli.mjs","inspect","--url",origin,"--output",inspect,"--ready-css","#ready"],{timeout:30000});
  const data=JSON.parse(await readFile(join(inspect,"inspection.json"),"utf8"));
  const inspectionZip=await exec("unzip",["-Z1",inspect+".zip"]);
  assert.deepEqual(inspectionZip.stdout.trim().split("\n").sort(),["inspection.json","page.png"]);
  await exec("unzip",["-tq",inspect+".zip"]);
  assert.ok(data.elements.some(e=>e.name==="Show results"));
  // Readiness must wait for delayed hydration, not just DOMContentLoaded.
  assert.ok(data.elements.some(e=>e.name==="Dashboard ready"));
  const plan={version:1,application:{origin,path:"/"},video:{width:1080,height:1350,fps:25},setup:[],scenes:[{id:"metrics",title:"Measured latency",frames:25,actions:[{type:"click",target:{role:"button",name:"Show results"}},{type:"wait-visible",target:{testId:"results"}}],camera:{type:"element",target:{testId:"results"}}}]};
  const storyboard=join(temp,"storyboard.json");await writeFile(storyboard,JSON.stringify(plan));
  const output=join(temp,"preview");
  await exec(process.execPath,["cli.mjs","preview","--storyboard",storyboard,"--output",output,"--record"],{timeout:60000});
  const png=await readFile(join(output,"metrics.png"));
  // Fractional CSS positions can round outward by one physical pixel.
  assert.ok(Math.abs(png.readUInt32BE(16)-300)<=1);assert.ok(Math.abs(png.readUInt32BE(20)-200)<=1);
  const result=JSON.parse(await readFile(join(output,"preview.json"),"utf8"));
  assert.equal(result.editorialDurationSeconds,1);assert.ok(result.scenes[0].inspection.elements.some(e=>e.name==="Latency: 12 ms"));
  assert.ok((await readFile(join(output,"raw-browser.webm"))).length>1000);
  const previewZip=await exec("unzip",["-Z1",output+".zip"]);
  assert.deepEqual(previewZip.stdout.trim().split("\n").sort(),["metrics.png","preview.json","raw-browser.webm","storyboard.json"]);
  await exec("unzip",["-tq",output+".zip"]);
  // New editorial cut, same app and engine, no code changes.
  plan.scenes[0].frames=50;plan.scenes[0].camera={type:"region",x:0,y:0,width:.5,height:.5};await writeFile(storyboard,JSON.stringify(plan));
  const next=join(temp,"revision");
  await exec(process.execPath,["cli.mjs","preview","--storyboard",storyboard,"--output",next],{timeout:30000});
  const revised=JSON.parse(await readFile(join(next,"preview.json"),"utf8"));
  assert.equal(revised.editorialDurationSeconds,2);
  const crop=await readFile(join(next,"metrics.png"));assert.equal(crop.readUInt32BE(16),540);assert.equal(crop.readUInt32BE(20),675);
  const exploration={version:1,application:{origin,path:"/"},viewport:{width:1080,height:1350,deviceScaleFactor:1},states:[
    {id:"initial",actions:[{type:"wait-visible",target:{css:"#ready"}}],rejectVisible:[],candidates:[]},
    {id:"detail",actions:[{type:"click",target:{role:"button",name:"Show results"}},{type:"wait-visible",target:{testId:"results"}},{type:"select",target:{role:"combobox",name:"Model"},label:"Model B"}],rejectVisible:[],candidates:[{id:"chart",camera:{type:"element",target:{css:"#chart"}}}]}
  ]};
  const explorationFile=join(temp,"exploration.json");await writeFile(explorationFile,JSON.stringify(exploration));
  const explored=join(temp,"explored");
  await exec(process.execPath,["cli.mjs","explore","--exploration",explorationFile,"--output",explored],{timeout:60000});
  const manifest=JSON.parse(await readFile(join(explored,"manifest.json"),"utf8"));
  assert.equal(manifest.states.length,2);
  const initial=JSON.parse(await readFile(join(explored,"initial","inspection.json"),"utf8"));
  assert.ok(!initial.visuals.some(x=>x.target.css==="#chart"));
  const detail=JSON.parse(await readFile(join(explored,"detail","inspection.json"),"utf8"));
  assert.ok(detail.visuals.some(x=>x.target.css==="#chart"&&x.kind==="interaction-candidate"&&x.canvas.width===100));
  assert.ok(detail.elements.some(x=>x.name==="Model"&&x.options.some(o=>o.label==="Model B"&&o.selected)));
  assert.equal(manifest.states[1].candidates[0].width,100);
  await exec("unzip",["-tq",explored+".zip"]);
  // Reject a fixture/status selector before publishing evidence.
  exploration.states[0].rejectVisible=[{css:"#ready"}];await writeFile(explorationFile,JSON.stringify(exploration));
  await assert.rejects(exec(process.execPath,["cli.mjs","explore","--exploration",explorationFile,"--output",join(temp,"rejected")],{timeout:30000}),/rejected visible evidence/);
  console.log("Interactive discovery acceptance passed: explicit states, canvas, drag hints, options, candidate crop and evidence rejection.");
  console.log("Generic director browser acceptance passed: discovery, action, crop, raw recording and config-only revision.");
}finally{await new Promise(r=>server.close(r));await rm(temp,{recursive:true,force:true});}
