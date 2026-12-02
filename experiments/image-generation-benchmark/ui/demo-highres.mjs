// Repeatable local highres demo. Reads existing results; never generates images.
import { parseArgs } from "node:util";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { acquireDemoUi, localDemoUrl } from "./demo-server.mjs";

const {values:args}=parseArgs({options:{
  url:{type:"string",default:"http://127.0.0.1:5173"},
  run:{type:"string"}, model:{type:"string",default:"flux"},
  case:{type:"string"}, roi:{type:"string",default:"0.5,0.5;0.35,0.45"},
  speed:{type:"string",default:"1"}, record:{type:"string"},
  both:{type:"boolean",default:false}, headless:{type:"boolean",default:false}
}});
const url=localDemoUrl(args.url);
const speed=Number(args.speed);
if(!Number.isFinite(speed)||speed<=0)throw Error("--speed must be positive");
if(!["flux","qwen"].includes(args.model))throw Error("--model must be flux or qwen");
const rois=args.roi.split(";").map(s=>s.split(",").map(Number));
if(rois.some(p=>p.length!==2||p.some(x=>!Number.isFinite(x)||x<0||x>1)))throw Error("--roi expects normalized x,y pairs in [0,1]");
const pause=ms=>new Promise(r=>setTimeout(r,ms/speed));
const ui=await acquireDemoUi(url.href);
let browser, context, video, cleaning;
const cleanup=()=>cleaning??=(async()=>{
  try {
    try { if(context)await context.close(); }
    finally { if(browser)await browser.close(); }
    if(video)console.log("Video:",await video.path());
  } finally {
    await ui.close();
    if(ui.owned)console.log("Temporary benchmark UI stopped.");
  }
})();
const interrupt=code=>{cleanup().catch(error=>console.error(error.message)).finally(()=>process.exit(code));};
const onInt=()=>interrupt(130), onTerm=()=>interrupt(143);
process.once("SIGINT",onInt);
process.once("SIGTERM",onTerm);
try {
const runs=ui.runs;
const run=(runs.runs??[]).find(r=>args.run?r.runId===args.run:r.profile==="highres_pilot"&&r.valid===r.total&&r.total>0);
if(!run)throw Error("No matching complete highres run. Pass --run with a run ID.");
const data=await fetch(new URL("/api/run?run="+encodeURIComponent(run.runId),url)).then(r=>r.json());
if(!Object.values(data.manifest?.parameters?.benchmark_mapping??{}).some(m=>m.highres))throw Error("Selected run is not highres");
const {buildCases}=await import("./src/studio-model.js");
const {workspacePair}=await import("./src/workspace-model.js");
const cases=buildCases(data.rows,data.manifest);
const models=args.both?[args.model,args.model==="flux"?"qwen":"flux"]:[args.model];
const ready=p=>p.before?.valid&&p.refined?.valid&&p.before.artifact_url&&p.refined.artifact_url;
const current=cases.find(c=>(!args.case||c.promptId===args.case||c.id===args.case)&&models.every(m=>ready(workspacePair(c,data.manifest,m,1024,"original"))));
if(!current)throw Error("No complete matching image pair for requested model(s)/case");
if(args.record)await mkdir(args.record,{recursive:true});
browser=await chromium.launch({headless:args.headless});
context=await browser.newContext({viewport:{width:1440,height:900},...(args.record?{recordVideo:{dir:args.record,size:{width:1440,height:900}}}:{})});
const page=await context.newPage();
video=page.video();
let position={x:720,y:450};
  // A browser video does not reliably include the OS cursor. Render our own
  // cursor indicator and scene title, without intercepting any real input.
  await page.addInitScript(()=>{
    window.addEventListener("DOMContentLoaded",()=>{
      const cursor=document.createElement("div");
      cursor.id="demo-cursor";
      cursor.style.cssText="position:fixed;left:0;top:0;width:18px;height:18px;border:2px solid white;border-radius:50%;background:#60a5fa99;box-shadow:0 0 0 2px #1119;z-index:99999;pointer-events:none;transform:translate(-50%,-50%)";
      const title=document.createElement("div");
      title.id="demo-caption";
      title.style.cssText="position:fixed;bottom:128px;left:50%;transform:translateX(-50%);background:#101318ee;color:white;border:1px solid #ffffff25;border-radius:8px;padding:9px 16px;font:600 16px system-ui;z-index:99998;pointer-events:none;max-width:80%;text-align:center";
      title.hidden=true;
      document.body.append(cursor,title);
      addEventListener("pointermove",e=>{cursor.style.left=e.clientX+"px";cursor.style.top=e.clientY+"px";});
      addEventListener("pointerdown",()=>{cursor.style.background="#fff";});
      addEventListener("pointerup",()=>{cursor.style.background="#60a5fa99";});
    });
  });
  const caption=async text=>page.locator("#demo-caption").evaluate((el,t)=>{el.textContent=t;el.hidden=!t;},text);
  async function move(x,y,ms=650){
    const from={...position}, steps=Math.max(2,Math.round(ms/16/speed));
    for(let i=1;i<=steps;i++){
      const t=i/steps,u=t*t*(3-2*t);
      await page.mouse.move(from.x+(x-from.x)*u,from.y+(y-from.y)*u);
      await pause(ms/steps);
    }
    position={x,y};
  }
  async function click(locator){
    await locator.waitFor({state:"visible"});
    await locator.scrollIntoViewIfNeeded();
    const b=await locator.boundingBox();
    if(!b)throw Error("Missing control");
    await move(b.x+b.width/2,b.y+b.height/2);
    await page.mouse.click(position.x,position.y);
    await pause(250);
  }
  const button=name=>page.getByRole("button",{name,exact:true});
  const canvas=page.locator(".iw-canvas");
  async function loaded(){
    await canvas.waitFor();
    await canvas.locator("img").evaluateAll(async images=>{await Promise.all(images.map(i=>i.decode()));});
  }
  async function panMode(enabled){
    const b=button("Pan image");
    if((await b.getAttribute("aria-pressed"))!==String(enabled))await click(b);
  }
  async function sweep(from,to,ms=2000){
    const b=await canvas.boundingBox();
    const y=b.y+b.height*.53;
    await move(b.x+b.width*from,y);
    await page.mouse.down();
    await move(b.x+b.width*to,y,ms);
    await page.mouse.up();
    await pause(400);
  }
  async function region(x,y){
    await panMode(true);
    const b=await canvas.boundingBox();
    const state=await canvas.locator("img").first().evaluate(el=>{const m=new DOMMatrix(getComputedStyle(el).transform);return {z:m.a,x:m.e/el.clientWidth,y:m.f/el.clientHeight};});
    const edge=(state.z-1)/2;
    const clamp=n=>Math.max(-edge,Math.min(edge,n));
    let dx=clamp((.5-x)*state.z)-state.x,dy=clamp((.5-y)*state.z)-state.y;
    const steps=Math.max(1,Math.ceil(Math.max(Math.abs(dx),Math.abs(dy))/.65));
    for(let i=0;i<steps;i++){
      const mx=dx/steps,my=dy/steps;
      const startX=b.x+b.width*(.5-mx/2),startY=b.y+b.height*(.5-my/2);
      await move(startX,startY,350);
      await page.mouse.down();
      await move(startX+b.width*mx,startY+b.height*my,650);
      await page.mouse.up();
    }
    await panMode(false);
  }
  await page.goto(url.href);
  await page.locator(".run-sidebar-toggle").waitFor();
  // Exact run ID, not merely the newest run label.
  await click(page.locator(".run-sidebar-toggle"));
  const matching=page.locator(".run-list .run-card[data-run-id="+JSON.stringify(run.runId)+"]");
  await click(matching);
  await page.getByRole("heading",{name:"High-resolution detail"}).waitFor();
  await page.waitForFunction(id=>document.querySelector(".run-heading-text p")?.textContent.includes(id),run.runId);
  await click(page.getByRole("button",{name:current.promptId+" sample "+(current.sample+1),exact:true}));
  for(const model of models){
    await click(button(model==="flux"?"FLUX":"Qwen"));
    await click(button("Fit image"));
    await loaded();
    await caption("Original 1024² → Kandinsky 4096²");
    await sweep(.5,.94,800);
    await pause(1100);
    await sweep(.94,.06,1900);
    await pause(1100);
    await sweep(.06,.5,850);
    await click(button("Output 1:1"));
    for(let i=0;i<rois.length;i++){
      await caption("Detail "+(i+1)+" · same region, matched scale");
      await region(...rois[i]);
      await sweep(.5,.92,650);
      await pause(1100);
      await sweep(.92,.08,2300);
      await pause(1100);
      await sweep(.08,.5,850);
    }
    await click(button("Fit image"));
    await caption("4× per side · 16× output pixels");
    await pause(1600);
  }
  await caption("");
  await pause(500);
  console.log("Demo complete:",run.runId,current.promptId,models.join(", "));
}finally{
  process.removeListener("SIGINT",onInt);
  process.removeListener("SIGTERM",onTerm);
  await cleanup();
}
