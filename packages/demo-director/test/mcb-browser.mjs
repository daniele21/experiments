// Real MCB React application, synthetic repository fixture only.
// Never publish this video as measured results.
import assert from "node:assert/strict";
import {chromium} from "playwright";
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
  // Exercise the new presentation surface at video and mobile dimensions.
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:1080,height:1350}});
    await page.goto("http://127.0.0.1:5175/compare?presentation=latency");
    const panel=page.getByTestId("mcb-presentation");
    await panel.waitFor();await page.getByTestId("presentation-fixture").waitFor();
    const points=panel.locator('[data-testid^="scatter-point-"]');
    assert.ok(await points.count()>=2);
    // Find two separately hittable points rather than assuming fixture order.
    const distinct=[];
    for(const point of await points.all()){
      const id=await point.getAttribute("data-testid");
      const hit=await point.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el});
      if(hit)distinct.push(id);
    }
    assert.ok(distinct.length>=2);
    const [a,b]=distinct;
    const details=panel.getByTestId("scatter-focus-details");
    await page.getByTestId(a).hover();
    await details.getByTestId(a.replace("scatter-point-","scatter-focus-")).waitFor();
    await page.getByTestId(a).click();
    await page.getByTestId(b).hover();
    await details.getByTestId(b.replace("scatter-point-","scatter-focus-")).waitFor();
    assert.equal(await details.locator(".mp-focus-model").count(),2);
    await page.getByTestId(b).click({modifiers:["Control"]});
    await page.mouse.move(10,10);
    assert.equal(await details.locator(".mp-focus-model").count(),2);
    await panel.getByRole("button",{name:"Reset focus"}).click();
    assert.equal(await panel.locator('[aria-pressed=true][role=button]').count(),0);
    for(const view of ["capabilities","metrics","resources","evidence","memory","latency"]){
      await page.goto("http://127.0.0.1:5175/compare?presentation="+view);
      await panel.waitFor();assert.equal(await panel.getAttribute("data-view"),view);
      await page.setViewportSize({width:360,height:800});
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2),"Presentation overflow: "+view);
      await page.setViewportSize({width:1080,height:1350});
    }
    const hoverPlan={version:2,application:{origin:"http://127.0.0.1:5175",path:"/compare?presentation=latency"},video:{width:640,height:800,fps:8},viewport:{width:1080,height:1350,deviceScaleFactor:1},setup:[{type:"wait-visible",target:{testId:"mcb-presentation"}}],layout:{background:"#111820",content:{x:0,y:0,width:640,height:800,fit:"contain"},showCursor:true,overlays:[{text:"FIXTURE TEST",x:10,y:770,width:620,height:28,fontSize:18,weight:600,color:"#ffffff",align:"center"}]},scenes:[{id:"hover",title:"Point focus",frames:12,setup_actions:[],recorded_actions:[{type:"hover",target:{testId:a},startFrame:1},{type:"hover",from:{testId:a},target:{testId:b},startFrame:5,endFrame:9}],camera:{type:"element",target:{testId:"mcb-presentation"}},overlays:[]}]};
    await writeFile(file,JSON.stringify(hoverPlan));const hoverOutput=join(temp,"hover");
    await run("render",["--storyboard",file,"--output",hoverOutput,"--preset","fast"]);
    const hm=JSON.parse(await readFile(join(hoverOutput,"metadata.json"),"utf8"));
    assert.equal(hm.encodedFrames,12);assert.ok(hm.scenes[0].capturedFrames>=7);
    assert.notDeepEqual(await readFile(join(hoverOutput,"scene-previews/hover-0000.png")),await readFile(join(hoverOutput,"scene-previews/hover-0011.png")));
    // Clean mode is a fixed 4:5 capture, even when the data panel changes.
    await page.setViewportSize({width:1280,height:1350});
    await page.goto("http://127.0.0.1:5175/compare?presentation=latency&clean=1");
    await panel.waitFor();assert.equal(await panel.getAttribute("data-clean"),"true");
    assert.equal(await panel.locator("button").count(),0);
    const geometry=async()=>({panel:await panel.boundingBox(),plot:await panel.locator(".mp-scatter").boundingBox(),detail:await panel.getByTestId("scatter-focus-details").boundingBox()});
    const initial=await geometry();
    assert.ok(Math.abs(initial.panel.height/initial.panel.width-1.25)<.003,JSON.stringify(initial));
    const same=async()=>{const current=await geometry();for(const key of ["panel","plot","detail"])for(const dimension of ["x","y","width","height"])assert.ok(Math.abs(current[key][dimension]-initial[key][dimension])<1.1,key+" "+dimension+" changed: "+JSON.stringify(current));};
    const cleanPoints=[];
    for(const point of await panel.locator('[data-testid^="scatter-point-"]').all()){
      const id=await point.getAttribute("data-testid");
      if(await point.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el}))cleanPoints.push(id);
    }
    assert.ok(cleanPoints.length>=2);
    const [ca,cb]=cleanPoints;
    await page.getByTestId(ca).hover();await panel.getByTestId(ca.replace("scatter-point-","scatter-focus-")).waitFor();await same();
    await page.mouse.move(10,10);
    assert.equal(await panel.getByTestId(ca.replace("scatter-point-","scatter-focus-")).count(),1,"clean hover must persist");
    await same();
    await page.getByTestId(cb).hover();await panel.getByTestId(cb.replace("scatter-point-","scatter-focus-")).waitFor();await same();
    assert.equal(await panel.locator(".mp-axis-badge").count(),2);
    await page.setViewportSize({width:360,height:800});
    const mobile=await panel.boundingBox();assert.ok(Math.abs(mobile.height/mobile.width-1.25)<.01,JSON.stringify(mobile));
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2&&el.scrollHeight<=el.clientHeight+2),"Clean panel overflows");
    await page.setViewportSize({width:1280,height:1350});
    hoverPlan.application.path="/compare?presentation=latency&clean=1";
    hoverPlan.viewport={width:1280,height:1350,deviceScaleFactor:1};
    hoverPlan.layout.overlays=[];
    hoverPlan.scenes[0].recorded_actions=[{type:"hover",target:{testId:ca},startFrame:1},{type:"hover",from:{testId:ca},target:{testId:cb},startFrame:5,endFrame:9}];
    await writeFile(file,JSON.stringify(hoverPlan));const cleanOutput=join(temp,"clean");
    await run("render",["--storyboard",file,"--output",cleanOutput,"--preset","fast"]);
    const cm=JSON.parse(await readFile(join(cleanOutput,"metadata.json"),"utf8"));
    assert.equal(cm.encodedFrames,12);
    const crops=cm.scenes[0].previews.map(p=>p.capture);
    assert.ok(crops.every(p=>p.width===crops[0].width&&p.height===crops[0].height&&p.scale===crops[0].scale),"Camera resized during clean hover");
    assert.notDeepEqual(await readFile(join(cleanOutput,"scene-previews/hover-0000.png")),await readFile(join(cleanOutput,"scene-previews/hover-0011.png")));
    // New clean views share the same 4:5 capture, with operator controls outside.
    for(const view of ["capabilities","metrics","resources","evidence"]){
      await page.goto("http://127.0.0.1:5175/compare?presentation="+view+"&clean=1&headline=Measured%20results");
      await panel.waitFor();assert.equal(await panel.getAttribute("data-clean"),"true");
      assert.equal(await panel.locator("h2").innerText(),"Measured results");
      assert.equal(await panel.locator("button,input,select").count(),0);
      const full=await panel.boundingBox();
      assert.ok(Math.abs(full.height/full.width-1.25)<.003);
      if(view==="capabilities"){
        const rows=panel.locator("[data-dataset-key]");
        const count=await rows.count();assert.ok(count>0&&count<=4);
        const first=rows.first(),second=rows.last(),detail=panel.getByTestId("clean-task-detail");
        const before=await detail.boundingBox();
        await first.hover();assert.equal(await first.getAttribute("aria-pressed"),"true");
        await second.hover();assert.equal(await second.getAttribute("aria-pressed"),"true");
        const after=await detail.boundingBox();
        assert.equal(before.width,after.width);assert.equal(before.height,after.height);
        await page.mouse.move(10,10);assert.equal(await second.getAttribute("aria-pressed"),"true");
        const pages=page.getByRole("combobox",{name:"Dataset page"});
        if(await pages.locator("option").count()>1){await pages.selectOption("1");assert.match(page.url(),/page=1/);}
      }
      await page.setViewportSize({width:360,height:800});
      const box=await panel.boundingBox();
      assert.ok(Math.abs(box.height/box.width-1.25)<.01,view);
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2&&el.scrollHeight<=el.clientHeight+2),view+" clean overflow");
      await page.setViewportSize({width:1280,height:1350});
    }
    // The ordinary dashboard fixture lacks frontier data. Supply a clearly
    // labeled synthetic cohort to exercise real filtered Pareto computation.
    const frontierPage=await browser.newPage({viewport:{width:1280,height:1350}});
    const fixture=JSON.parse(await readFile("../../experiments/model-capability-benchmark/dashboard/src/data/overview.fixture.json","utf8"));
    fixture.frontier={schema_version:"1",families:["test"],compression_groups:[],points:[
      {model_key:"Test A",model_signature:"frontier-a",family:"test",parameters_b:1,quantization:"Q4",artifact_size_bytes:1e9,peak_rss_bytes:2e9,latency_p50_ms:100,quality:70,deployment:"local",compression_group:null},
      {model_key:"Test B",model_signature:"frontier-b",family:"test",parameters_b:2,quantization:"Q4",artifact_size_bytes:2e9,peak_rss_bytes:3e9,latency_p50_ms:200,quality:80,deployment:"local",compression_group:null},
      {model_key:"Test C",model_signature:"frontier-c",family:"test",parameters_b:3,quantization:"Q4",artifact_size_bytes:3e9,peak_rss_bytes:4e9,latency_p50_ms:300,quality:75,deployment:"local",compression_group:null}
    ]};
    await frontierPage.addInitScript(data=>{window.__MCB_OVERVIEW__=data},fixture);
    await frontierPage.goto("http://127.0.0.1:5175/frontier?clean=1&metric=latency_p50_ms");
    const frontier=frontierPage.getByTestId("mcb-frontier-presentation");await frontier.waitFor();
    assert.match(await frontier.innerText(),/2\/3 efficient/);
    const frontierBox=await frontier.boundingBox();
    await frontier.getByTestId("frontier-clean-point-frontier-c").hover();
    assert.match(await frontier.getByTestId("frontier-clean-details").innerText(),/Dominated/);
    await frontierPage.mouse.move(10,10);
    assert.equal(await frontier.getByTestId("frontier-clean-focus-frontier-c").count(),1);
    const frontierAfter=await frontier.boundingBox();assert.equal(frontierAfter.height,frontierBox.height);
    await frontierPage.setViewportSize({width:360,height:800});
    assert.ok(await frontier.evaluate(el=>el.scrollWidth<=el.clientWidth+2&&el.scrollHeight<=el.clientHeight+2));
    await frontierPage.close();
    const contextPath="/compare?presentation=latency&clean=1&context=1&modelA=qwen3.5-2b-q4km&modelB=decisio-qwen3.5-2b-q4km";
    await page.goto("http://127.0.0.1:5175"+contextPath);
    await panel.waitFor();
    const contextPlot=panel.getByTestId("presentation-scatter-speed");
    assert.equal(await contextPlot.getAttribute("data-context-eligible"),"true");
    assert.equal(await contextPlot.getAttribute("data-cohort-size"),"8");
    const coords=()=>contextPlot.locator("[data-model-key]").evaluateAll(els=>els.map(el=>[el.getAttribute("data-model-key"),el.getAttribute("cx"),el.getAttribute("cy")]));
    const beforeReveal=await coords(),contextBox=await panel.boundingBox();
    assert.equal(await contextPlot.getByTestId("context-frontier-line").count(),0);
    await page.getByTestId("context-frontier-toggle").click();
    await contextPlot.getByTestId("context-frontier-line").waitFor();
    assert.deepEqual(await coords(),beforeReveal,"point coordinates changed on frontier reveal");
    assert.equal((await panel.boundingBox()).height,contextBox.height);
    const dominated=contextPlot.locator('[data-selected-slot="B"]');
    assert.equal(await dominated.getAttribute("data-context-status"),"dominated");
    // Focus via keyboard for potentially coincident points.
    await dominated.locator("..").focus();
    assert.match(await panel.getByTestId("scatter-focus-details").innerText(),/Dominated/);
    assert.match(await panel.getByTestId("scatter-focus-details").innerText(),/Dominating config/);
    await page.getByTestId("context-frontier-toggle").click();
    assert.equal(await contextPlot.getByTestId("context-frontier-line").count(),0);
    // Real timed hover and external toggle, with the same capture camera.
    const contextVideo=structuredClone(hoverPlan);
    contextVideo.application.path=contextPath;
    contextVideo.scenes[0].recorded_actions=[{type:"click",target:{testId:"context-frontier-toggle"},startFrame:5}];
    await writeFile(file,JSON.stringify(contextVideo));const contextOutput=join(temp,"context-frontier");
    await run("render",["--storyboard",file,"--output",contextOutput,"--preset","fast"]);
    const contextMeta=JSON.parse(await readFile(join(contextOutput,"metadata.json"),"utf8"));
    assert.equal(contextMeta.encodedFrames,12);
    const contextCrops=contextMeta.scenes[0].previews.map(p=>p.capture);
    assert.ok(contextCrops.every(p=>p.width===contextCrops[0].width&&p.height===contextCrops[0].height&&p.scale===contextCrops[0].scale));
    assert.notDeepEqual(await readFile(join(contextOutput,"scene-previews/hover-0000.png")),await readFile(join(contextOutput,"scene-previews/hover-0011.png")));
    // Distinct non-dominated protagonists with a real lower-resource neighbor.
    const narrativePath="/compare?presentation=latency&clean=1&context=1&modelA=qwen3.5-9b-q4km&modelB=nemotron-nano-4b-q8";
    await page.goto("http://127.0.0.1:5175"+narrativePath);
    await panel.waitFor();
    assert.equal(await contextPlot.getAttribute("data-context-eligible"),"true");
    const fullCoords=await coords();
    const fullBox=await panel.boundingBox();
    const shape=()=>contextPlot.locator("[data-selected-slot]").evaluateAll(els=>els.map(el=>[el.getAttribute("data-model-key"),el.getAttribute("data-context-status")]));
    assert.equal(await contextPlot.locator('[data-testid^="scatter-label-"]').count(),2);
    await page.getByTestId("context-frontier-points").click();
    assert.equal(await contextPlot.getAttribute("data-frontier-visible"),"true");
    assert.equal(await contextPlot.getAttribute("data-frontier-line-visible"),"false");
    assert.deepEqual(await coords(),fullCoords);
    assert.ok((await shape()).every(p=>p[1]==="efficient"));
    await page.getByTestId("context-frontier-toggle").click();
    await contextPlot.getByTestId("context-frontier-line").waitFor();
    assert.deepEqual(await coords(),fullCoords);
    assert.match(await panel.locator("h2").innerText(),/Both models/);
    const adjacent=contextPlot.locator('[data-context-neighbor="lower"]');
    assert.equal(await adjacent.getAttribute("data-model-key"),"nemotron-nano-4b");
    const expectedMembership=await shape();
    await page.getByTestId("context-zoom-toggle").click();
    assert.equal(await contextPlot.getAttribute("data-zoom-region"),"true");
    assert.equal(await contextPlot.getAttribute("data-cohort-size"),"8");
    assert.ok(Number(await contextPlot.getAttribute("data-visible-points"))<8);
    assert.deepEqual(await shape(),expectedMembership);
    assert.equal((await panel.boundingBox()).height,fullBox.height);
    await adjacent.locator("..").focus();
    assert.match(await panel.getByTestId("scatter-focus-details").innerText(),/Adjacent/);
    assert.match(await panel.getByTestId("scatter-focus-details").innerText(),/Non-dominated/);
    await page.getByTestId("context-zoom-toggle").click();
    assert.deepEqual(await coords(),fullCoords);
    // Exercise the new coverage screen with its per-model shared denominator.
    await page.goto("http://127.0.0.1:5175/compare?presentation=evidence&clean=1");
    await panel.waitFor();
    assert.match(await panel.innerText(),/Shared scored task pairs/);
    assert.match(await panel.innerText(),/observed dataset IDs/);
    const totals=await panel.locator('[data-testid^="scored-task-count-"]').allTextContents();
    assert.equal(totals.length,2);
    assert.equal(totals[0].split("/")[1],totals[1].split("/")[1]);
    console.log("MCB narrative acceptance passed: two-stage reveal, adjacent measured config, zoom invariant membership and shared denominator.");
    console.log("MCB contextual frontier acceptance passed: consistent cohort and point geometry, domination evidence and recorded reveal.");
    console.log("MCB extended clean acceptance passed: four additional panels, task focus, pagination, fixed geometry, and synthetic filtered Pareto cohort.");
    console.log("MCB clean acceptance passed: persistent hover, crosshairs, fixed 4:5 geometry, mobile and invariant encoded camera.");
    console.log("MCB presentation acceptance passed: six views, mobile fit, real hover, pin/multiselect/reset and recorded hover MP4.");
  }finally{await browser.close();}
  console.log("MCB Director acceptance passed: real React UI, fixture guard, compare dialog, same compositor, 9 exact frames (fixture only).");
}finally{await rm(temp,{recursive:true,force:true});}
