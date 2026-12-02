// Browser acceptance check using deterministic, synthetic image evidence only.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const rows=[];
const mapping={};
const image=(label,color)=>"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="${color}"/><text x="100" y="500" font-size="90" fill="white">${label}</text></svg>`);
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
}finally{await browser.close();}
