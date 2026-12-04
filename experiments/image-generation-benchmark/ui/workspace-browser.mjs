// Browser acceptance check using deterministic, synthetic image evidence only.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const rows=[];
const mapping={};
const image=(label,color,size=1024)=>"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${color}"/><text x="100" y="500" font-size="90" fill="white">${label}</text></svg>`);
for(let sample=0;sample<2;sample++){
  for(const gen of ["flux","qwen"]){
    for(const size of [256,512,1024]){
      const key=`eff-${gen}-native-${size}`;
      const base={model_key:key,artifact_id:key+"-"+sample,prompt_id:"p",sample_index:sample,category:"portraits",prompt:"Synthetic fixture",valid:true,latency_ms:2000,artifact_url:image(gen+" "+size,"#456579"),provider_metadata:{image_dimensions:{width:size,height:size}}};
      rows.push(base);
      mapping[key]={efficiency:true,treatment:"native",native_size:size};
      const scale=1024/size;
      for(const treatment of ["kandinsky","lanczos"]){
        if(treatment==="lanczos"&&scale===1)continue;
        const child=key+(treatment==="lanczos"?"-lanczos":"-sr"+scale);
        mapping[child]={efficiency:true,treatment,native_size:size,base_model:key,upscale_factor:scale};
        rows.push({...base,model_key:child,artifact_id:child+"-"+sample,latency_ms:3000,artifact_url:image(treatment+" "+size,treatment==="lanczos"?"#365c59":"#497668"),
          provider_metadata:treatment==="lanczos"?{interpolation:{source_artifact_id:base.artifact_id},image_dimensions:{width:1024,height:1024}}:{kandinsky_imagesr:{source_artifact_id:base.artifact_id},image_dimensions:{width:1024,height:1024}}});
      }
    }
  }
}
const runId="fixture";
const manifest={parameters:{profile:"efficiency_pilot",benchmark_mapping:mapping},requested_models:{model_keys:Object.keys(mapping)}};
const browser=await chromium.launch({headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const failures=[];
  page.on("pageerror",error=>failures.push(error.message));
  await page.route("**/api/runs",r=>r.fulfill({json:{runs:[{runId,profile:"efficiency_pilot",createdAt:"2026-01-01",models:Object.keys(mapping),prompts:1,valid:rows.length,total:rows.length}]}}));
  await page.route("**/api/run?*",r=>r.fulfill({json:{runId,manifest,rows}}));
  await page.goto(process.env.IMAGEGEN_TEST_URL||"http://127.0.0.1:5173");
  const canvas=page.locator(".iw-canvas");
  await canvas.waitFor();
  await page.locator(".iw-film-scroll button").first().waitFor();
  const box=await canvas.boundingBox();
  const film=await page.locator(".iw-filmstrip").boundingBox();
  const inspector=await page.locator(".iw-inspector").boundingBox();
  assert.ok(box.width>=400 && Math.abs(box.width-box.height)<2,JSON.stringify(box));
  assert.ok(box.y>=0&&box.y+box.height<film.y+1&&film.y+film.height<=901,JSON.stringify({box,film}));
  assert.ok(box.x+box.width<=inspector.x,JSON.stringify({box,inspector}));
  await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.7,box.y+box.height*.5);
  await page.mouse.up();
  const slider=page.getByRole("slider",{name:/image reveal/});
  assert.ok(Number(await slider.inputValue())>=69);
  assert.equal(await canvas.locator(".iw-before").innerText(),"Original");
  await page.getByRole("button",{name:/Standard resize Same size/}).click();
  assert.equal(await canvas.locator(".iw-before").innerText(),"Standard resize");
  await page.getByRole("button",{name:"Original Before enhancement"}).click();
  assert.equal(await canvas.locator(".iw-before").innerText(),"Original");
  await page.getByRole("button",{name:"Zoom in",exact:true}).click();
  await page.getByRole("button",{name:"Pan image"}).click();
  await page.getByRole("button",{name:"Fit image"}).click();
  await page.getByRole("button",{name:"Next image"}).click();
  assert.equal(await page.locator(".iw-film-scroll button[aria-current=true] span").innerText(),"2");
  await page.getByRole("button",{name:"Compare pipelines"}).click();
  assert.equal(await page.locator(".iw-pipeline-cell img").count(),6);
  await page.getByRole("button",{name:"Before / after",exact:true}).click();
  await page.getByRole("button",{name:"Focus mode",exact:true}).click();
  assert.equal(await page.locator(".iw-focus").count(),1);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".iw-focus").count(),0);
  await page.setViewportSize({width:390,height:844});
  await canvas.waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2),"mobile horizontal overflow");
  assert.deepEqual(failures,[]);
  console.log("Workspace browser acceptance passed: desktop fit, drag, reference, zoom/pan, navigation, grid, focus and mobile width.");
  const highRows=[];
  const highMapping={};
  for(const gen of ["flux","qwen"]){
    const key=`hr-${gen}-native-1024`;
    const native={...rows.find(r=>r.model_key===`eff-${gen}-native-1024`),model_key:key,artifact_id:key};
    const sr={...native,model_key:key+"-sr4",artifact_id:key+"-sr4",artifact_url:image(gen+" 4096","#497668",4096),provider_metadata:{kandinsky_imagesr:{source_artifact_id:key,output_width:4096,output_height:4096,upscale_factor:4}}};
    highRows.push(native,sr);
    highMapping[key]={highres:true,treatment:"native",native_size:1024,target_size:1024};
    highMapping[sr.model_key]={highres:true,treatment:"kandinsky",native_size:1024,target_size:4096,base_model:key,upscale_factor:4};
  }
  const highManifest={parameters:{profile:"highres_pilot",benchmark_mapping:highMapping},requested_models:{model_keys:Object.keys(highMapping)}};
  await page.setViewportSize({width:1440,height:900});
  await page.unroute("**/api/runs");
  await page.unroute("**/api/run?*");
  await page.route("**/api/runs",r=>r.fulfill({json:{runs:[{runId:"highres",profile:"highres_pilot",createdAt:"2026-01-01",models:Object.keys(highMapping),prompts:1,valid:highRows.length,total:highRows.length}]}}));
  await page.route("**/api/run?*",r=>r.fulfill({json:{runId:"highres",manifest:highManifest,rows:highRows}}));
  await page.reload();
  await page.getByRole("heading",{name:"High-resolution detail"}).waitFor();
  assert.equal(await canvas.locator(".iw-before").innerText(),"Original · 1024²");
  assert.equal(await canvas.locator(".iw-after").innerText(),"Kandinsky · 4096²");
  assert.equal(await page.getByRole("button",{name:/Standard resize/}).count(),0);
  assert.equal(await page.getByRole("button",{name:"Compare pipelines"}).count(),0);
  await page.getByRole("button",{name:"Detail 4×",exact:true}).click();
  assert.equal(await page.locator(".iw-zoom-value").innerText(),"4.0×");
  await page.getByRole("button",{name:"Output 1:1",exact:true}).click();
  const measured=await canvas.evaluate(el=>({width:el.getBoundingClientRect().width,scale:new DOMMatrix(getComputedStyle(el.querySelector("img")).transform).a}));
  assert.ok(Math.abs(measured.width*measured.scale-4096)<2,JSON.stringify(measured));
  await page.getByRole("button",{name:"Qwen",exact:true}).click();
  assert.ok((await canvas.locator("img").first().getAttribute("src")).includes("qwen"));
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2),"highres mobile horizontal overflow");
  assert.deepEqual(failures,[]);
  console.log("Highres browser acceptance passed: exact pair, no resize control, matched detail zoom, output 1:1 and mobile width.");
  // Run the real demo CLI against a read-only synthetic API, proxying Vite modules.
  const upstream=new URL(process.env.IMAGEGEN_TEST_URL||"http://127.0.0.1:5173");
  const artifactBytes=new Map();
  for(const row of highRows){
    const encoded=row.artifact_url.split(",")[1];
    // Synthetic images are actual SVG bytes served at a local artifact route.
    const bytes=Buffer.from(decodeURIComponent(encoded));
    artifactBytes.set(row.artifact_id,bytes);
    row.artifact_sha256=createHash("sha256").update(bytes).digest("hex");
    row.artifact_url="/api/artifact?run=highres&path="+encodeURIComponent(row.artifact_id);
  }

  const fixture=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,"http://127.0.0.1").pathname;
      if(path==="/api/artifact"){
        const bytes=artifactBytes.get(new URL(req.url,"http://127.0.0.1").searchParams.get("path"));
        if(!bytes){res.statusCode=404;res.end();return;}
        res.setHeader("Content-Type","image/svg+xml");res.end(bytes);return;
      }
      if(path==="/api/runs"||path==="/api/run"){
        res.setHeader("Content-Type","application/json");
        res.end(JSON.stringify(path==="/api/runs"?{runs:[{runId:"highres",profile:"highres_pilot",createdAt:"2026-01-01",models:Object.keys(highMapping),prompts:1,valid:highRows.length,total:highRows.length}]}:{runId:"highres",manifest:highManifest,rows:highRows}));
        return;
      }
      const result=await fetch(new URL(req.url,upstream));
      res.statusCode=result.status;
      if(result.headers.has("content-type"))res.setHeader("Content-Type",result.headers.get("content-type"));
      res.end(Buffer.from(await result.arrayBuffer()));
    }catch(error){res.statusCode=500;res.end(String(error));}
  });
  await new Promise(resolve=>fixture.listen(0,"127.0.0.1",resolve));
  try{
    const {stdout}=await promisify(execFile)(process.execPath,["demo-highres.mjs","--url","http://127.0.0.1:"+fixture.address().port,"--run","highres","--roi","0.5,0.5","--speed","40","--headless"],{timeout:60000});
    assert.match(stdout,/Demo complete: highres p flux/);
    console.log("Automated highres demo CLI acceptance passed.");
    const automatic=await promisify(execFile)(process.execPath,["demo-highres.mjs","--url","http://127.0.0.1:"+fixture.address().port,"--run","highres","--regions","1","--speed","40","--headless"],{timeout:60000});
    assert.match(automatic.stdout,/Detail regions: flux p/);
    assert.match(automatic.stdout,/Demo complete: highres p flux/);
    console.log("Automatic detail selection CLI acceptance passed.");
    const tmp=await mkdtemp(join(tmpdir(),"imagegen-presentation-"));
    try{
      const out=join(tmp,"plan");
      const args=["render-presentation.mjs","--url","http://127.0.0.1:"+fixture.address().port,"--run","highres","--duration","1","--regions","1"];
      const planned=await promisify(execFile)(process.execPath,[...args,"--plan-only","--output",out],{timeout:60000});
      assert.match(planned.stdout,/Presentation plan complete:/);
      const storyboard=JSON.parse(await readFile(join(out,"storyboard.json"),"utf8"));
      assert.equal(storyboard.scenes.reduce((n,s)=>n+s.frames,0),25);
      const cover=await readFile(join(out,"thumbnail.png"));
      assert.equal(cover.readUInt32BE(16),1080);assert.equal(cover.readUInt32BE(20),1350);
      // Re-render the edited/saved plan, without reranking any regions.
      const videoDir=join(tmp,"video");
      const rendered=await promisify(execFile)(process.execPath,[...args,"--storyboard",join(out,"storyboard.json"),"--output",videoDir],{timeout:120000});
      assert.match(rendered.stdout,/Presentation complete:/);
      const metadata=JSON.parse(await readFile(join(videoDir,"metadata.json"),"utf8"));
      assert.equal(metadata.status,"complete");assert.equal(metadata.frames,25);
      assert.equal(metadata.media.codec_name,"h264");
      assert.equal(Number(metadata.media.nb_read_frames),25);
      assert.ok((await readFile(join(videoDir,"video.mp4"))).length>1000);
      assert.deepEqual(JSON.parse(await readFile(join(videoDir,"storyboard.json"),"utf8")),storyboard);
      const revisedDir=join(tmp,"revised");
      await promisify(execFile)(process.execPath,[...args,"--storyboard",join(out,"storyboard.json"),"--revise","--hook","qwen:1","--label","qwen:1=Reviewed detail","--plan-only","--output",revisedDir],{timeout:60000});
      const revised=JSON.parse(await readFile(join(revisedDir,"storyboard.json"),"utf8"));
      assert.equal(revised.version,2);
      assert.equal(revised.editorial.hook,"qwen:1");
      assert.equal(revised.editorial.hookSelection,"manual");
      assert.equal(revised.scenes[0].title,"Reviewed detail");
      assert.equal(revised.scenes[0].direction,"reveal");
      assert.ok(revised.scenes.filter(s=>s.kind!=="final").every(s=>s.direction==="reveal"));
      const legacy=structuredClone(storyboard);
      delete legacy.editorial.motion;
      legacy.scenes.find(s=>s.kind==="detail").direction="compare";
      await writeFile(join(tmp,"legacy-motion.json"),JSON.stringify(legacy));
      const forwardDir=join(tmp,"forward");
      await promisify(execFile)(process.execPath,[...args,"--storyboard",join(tmp,"legacy-motion.json"),"--reveal-only","--plan-only","--output",forwardDir],{timeout:60000});
      const forward=JSON.parse(await readFile(join(forwardDir,"storyboard.json"),"utf8"));
      assert.equal(forward.editorial.motion,"reveal-only");
      assert.deepEqual(forward.pairs,legacy.pairs);
      assert.deepEqual(forward.scenes.map(({direction,...s})=>s),legacy.scenes.map(({direction,...s})=>s));
      assert.ok(forward.scenes.filter(s=>s.kind!=="final").every(s=>s.direction==="reveal"));
      assert.deepEqual(revised.pairs,storyboard.pairs);
      assert.equal(metadata.encoder.crf,16);
      assert.equal(metadata.encoder.preset,"slow");

      const bad=structuredClone(storyboard);bad.pairs[0].original.sha256="0".repeat(64);
      await writeFile(join(tmp,"bad.json"),JSON.stringify(bad));
      await assert.rejects(promisify(execFile)(process.execPath,[...args,"--storyboard",join(tmp,"bad.json"),"--plan-only","--output",join(tmp,"bad")],{timeout:60000}),/Storyboard artifact identity changed/);
      console.log("Presentation CLI acceptance passed: decoded artifacts, plan, cover, verified MP4 and replay identity.");
      // The generic director must also work against this real Image Benchmark
      // UI, not only an independent chart fixture. Keep the 700-frame recipe's
      // layout and setup, shorten the timeline for CI, use synthetic artifacts.
      const directorRoot=new URL("../../../packages/demo-director/",import.meta.url);
      const editorial=JSON.parse(await readFile(new URL("examples/image-benchmark-editorial.json",directorRoot),"utf8"));
      editorial.application.origin="http://127.0.0.1:"+fixture.address().port;
      editorial.setup=editorial.setup.map(a=>a.target?.name==="hr-curly-hair sample 1"?{...a,target:{...a.target,name:"p sample 1"}}:a);
      editorial.scenes=[editorial.scenes[0],editorial.scenes[4],editorial.scenes[7]].map(s=>({...s,frames:8,recorded_actions:s.recorded_actions.map(a=>({...a,startFrame:1,endFrame:6}))}));
      const editorialOutput=join(tmp,"editorial");
      await (await import("node:fs/promises")).mkdir(editorialOutput);
      const sourceContext=await browser.newContext({viewport:{width:editorial.viewport.width,height:editorial.viewport.height},deviceScaleFactor:editorial.viewport.deviceScaleFactor});
      try{
        const source=await sourceContext.newPage();
        await source.goto(editorial.application.origin,{waitUntil:"domcontentloaded"});
        const {createBrowserController}=await import(new URL("src/browser.ts",directorRoot).href);
        const {renderEditorial}=await import(new URL("src/editorial-renderer.mjs",directorRoot).href);
        const controller=createBrowserController(source,{speed:4,initial:{x:800,y:600}});
        await renderEditorial({browser,page:source,controller,plan:editorial,output:editorialOutput,preset:"fast"});
        const result=JSON.parse(await readFile(join(editorialOutput,"metadata.json"),"utf8"));
        assert.equal(result.encodedFrames,24);
        assert.equal(result.media.width,1080);assert.equal(result.media.height,1350);
        assert.equal(Number(result.media.nb_read_frames),24);
        assert.equal(result.scenes.length,3);
        assert.ok(result.scenes.every(s=>s.previews.every(p=>p.capture.width>=960)));
        assert.equal(result.scenes.at(-1).capturedFrames,1);
        console.log("Image Benchmark generic editorial acceptance passed: real UI actions, DPR2 capture, exact composed MP4.");
        // Compile a completely different cut using the new generic adapter.
        const {compileBrief,verifyCompilation}=await import(new URL("src/editorial-compiler.mjs",directorRoot).href);
        const snapshot={runId:"highres",manifest:highManifest,rows:highRows};
        const compiled=await compileBrief({version:1,experiment:"imagegen",origin:editorial.application.origin,run_id:"highres",case_id:'["p",0]',models:["flux","qwen"],editorial_angle:"custom",duration_seconds:12,scenes:[{view:"detail",model:"qwen",region:[.45,.46],role:"hook"},{view:"full",model:"flux",message:{claim:"pixel_gain",expected:16}},{view:"hold",model:"qwen",region:[.5,.68]}]},snapshot);
        const adapter=await verifyCompilation(compiled);
        const compiledOutput=join(tmp,"compiled-image");
        await (await import("node:fs/promises")).mkdir(compiledOutput);
        await source.goto(compiled.storyboard.application.origin+compiled.storyboard.application.path);
        const verifyEvidence=scene=>adapter.verifyLive(source,compiled.sourceDigest,compiled,scene);
        await verifyEvidence();
        await renderEditorial({browser,page:source,controller,plan:compiled.storyboard,output:compiledOutput,samplesOnly:true,verifyEvidence});
        const cm=JSON.parse(await readFile(join(compiledOutput,"metadata.json"),"utf8"));
        assert.equal(cm.frames,300);assert.equal(cm.scenes.length,3);
        assert.equal(cm.scenes[2].capturedFrames,1);
        assert.ok(cm.scenes.every(s=>s.previews.every(p=>p.capture.width>=960)));
        const finalScene=compiled.storyboard.scenes[2];
        const ref=compiled.decision.selectedScenes[2].evidence.pair.refined;
        const originalBytes=artifactBytes.get(ref.id);
        try{
          artifactBytes.set(ref.id,Buffer.from("tampered"));
          await assert.rejects(verifyEvidence(finalScene),/Artifact SHA-256 mismatch/);
        }finally{artifactBytes.set(ref.id,originalBytes);}
        console.log("Image Benchmark semantic compiler acceptance passed: exact run/case/model, matched crop, SHA-256 check, sample rendering and tamper rejection.");

      }finally{await sourceContext.close();}

    }finally{await rm(tmp,{recursive:true,force:true});}


  }finally{await new Promise(resolve=>fixture.close(resolve));}

}finally{await browser.close();}
