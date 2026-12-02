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
    console.log("MCB clean acceptance passed: persistent hover, crosshairs, fixed 4:5 geometry, mobile and invariant encoded camera.");
    console.log("MCB presentation acceptance passed: six views, mobile fit, real hover, pin/multiselect/reset and recorded hover MP4.");
  }finally{await browser.close();}
  console.log("MCB Director acceptance passed: real React UI, fixture guard, compare dialog, same compositor, 9 exact frames (fixture only).");
}finally{await rm(temp,{recursive:true,force:true});}
