import {parseArgs} from "node:util";
import {readFile,mkdir,writeFile,rename} from "node:fs/promises";
import {resolve,join} from "node:path";
import {chromium} from "playwright";
import {validateExploration,explore,inspectVisuals} from "./src/exploration.mjs";
import {archiveOutput} from "./src/archive.mjs";
import {validateEditorialPlan} from "./src/editorial-plan.mjs";
import {renderEditorial} from "./src/editorial-renderer.mjs";
import {adapterFor,compileBrief,verifyCompilation} from "./src/editorial-compiler.mjs";
import {checkEncoder} from "./src/encoder.mjs";
import {CAPABILITIES,validateStoryboard,localPage,localOrigin} from "./src/contract.ts";
import {createBrowserController,inspectPage,captureCamera} from "./src/browser.ts";

const {values:a,positionals}=parseArgs({allowPositionals:true,options:{
  experiment:{type:"string"},evidence:{type:"string"},brief:{type:"string"},compilation:{type:"string"},url:{type:"string"},storyboard:{type:"string"},exploration:{type:"string"},output:{type:"string"},record:{type:"boolean"},headed:{type:"boolean"},"samples-only":{type:"boolean"},crf:{type:"string",default:"16"},preset:{type:"string",default:"slow"},"ready-css":{type:"string"},"ready-timeout":{type:"string",default:"15000"}
}});
const [command]=positionals;
if(command==="capabilities"){console.log(JSON.stringify(CAPABILITIES,null,2));process.exit(0);}
const json=async path=>JSON.parse(await readFile(path,"utf8"));
if(command==="catalog"||command==="compile"){
  if(!a.evidence||!a.output)throw Error("Expected --evidence overview.json --output DIR");
  const source=await json(a.evidence);
  let files;
  if(command==="catalog"){
    const adapter=await adapterFor(a.experiment??"mcb");
    files={"catalog.json":adapter.catalog(source)};
  }else{
    if(!a.brief)throw Error("Expected --brief FILE");
    const result=await compileBrief(await json(a.brief),source);
    files={"compilation.json":result,"storyboard.json":result.storyboard,"editorial-decision.json":result.decision};
  }
  const output=resolve(a.output);
  await mkdir(resolve(output,".."),{recursive:true});await mkdir(output);
  for(const [name,value] of Object.entries(files))await writeFile(join(output,name),JSON.stringify(value,null,2)+"\n",{flag:"wx"});
  console.log("Editorial "+command+" output:",output);
  console.log("ZIP:",await archiveOutput(output));
  process.exit(0);
}
if(command==="validate"){
  if(a.compilation){await verifyCompilation(await json(a.compilation));console.log(JSON.stringify({valid:true,kind:"compilation"}));process.exit(0);}
  if(a.exploration){const p=validateExploration(JSON.parse(await readFile(a.exploration,"utf8")));console.log(JSON.stringify({valid:true,states:p.states.length},null,2));process.exit(0);}
  const input=JSON.parse(await readFile(a.storyboard,"utf8"));
  const plan=input.version===2?validateEditorialPlan(input):validateStoryboard(input);
  console.log(JSON.stringify({valid:true,frames:plan.scenes.reduce((n,s)=>n+s.frames,0)},null,2));process.exit(0);
}
if(!["inspect","preview","render","explore"].includes(command))throw Error("Use capabilities, validate --storyboard FILE, inspect --url URL --output DIR, preview --storyboard FILE --output DIR [--record], render --storyboard V2.json --output DIR [--samples-only], or explore --exploration FILE --output DIR, catalog --experiment mcb --evidence FILE --output DIR, compile --brief FILE --evidence FILE --output DIR, render --compilation FILE --output DIR, render --brief FILE --evidence FILE --output DIR");
if(command!=="render"&&a["samples-only"])throw Error("--samples-only requires render");
if(["render","explore"].includes(command)&&a.record)throw Error("Use render for editorial MP4 or preview --record for raw WebM");
if(!a.output)throw Error("--output requires a new directory");
const readyTimeout=Number(a["ready-timeout"]);
if(!Number.isInteger(readyTimeout)||readyTimeout<100||readyTimeout>60000)throw Error("--ready-timeout must be 100–60000 ms");
const exploration=command==="explore"?validateExploration(JSON.parse(await readFile(a.exploration,"utf8"))):null;
if(a.compilation&&(command!=="render"||a.storyboard||a.brief||a.evidence))throw Error("--compilation is exclusive to render, instead of --storyboard or --brief");
if(a.brief&&(command!=="render"||!a.evidence||a.storyboard))throw Error("Render --brief requires --evidence instead of --storyboard");
const compilation=a.compilation?await json(a.compilation):a.brief?await compileBrief(await json(a.brief),await json(a.evidence)):null;
const adapter=compilation?await verifyCompilation(compilation):null;
const input=compilation?compilation.storyboard:["inspect","explore"].includes(command)?null:await json(a.storyboard);
const plan=command==="render"?validateEditorialPlan(input):input?validateStoryboard(input):null;
const crf=Number(a.crf);
if(command==="render"&&(!Number.isInteger(crf)||crf<0||crf>51||!["fast","medium","slow","slower"].includes(a.preset)))throw Error("Invalid encoder settings");
if(command==="render"&&!a["samples-only"])await checkEncoder();
const application=exploration?.application??plan?.application;
const url=application?localPage(application.origin,application.path):new URL(a.url);
localOrigin(url.origin);
if(url.username||url.password)throw Error("Credentials not permitted");
const output=resolve(a.output);
await mkdir(resolve(output,".."),{recursive:true});await mkdir(output);
const save=(name,data)=>writeFile(join(output,name),JSON.stringify(data,null,2)+"\n",{flag:"wx"});
const browser=await chromium.launch({headless:!a.headed});
let context,video;
try{
  const viewport=exploration?{width:exploration.viewport.width,height:exploration.viewport.height}:command==="render"?{width:plan.viewport.width,height:plan.viewport.height}:plan?{width:plan.video.width,height:plan.video.height}:{width:1440,height:900};
  context=await browser.newContext({viewport,deviceScaleFactor:exploration?.viewport.deviceScaleFactor??(command==="render"?plan.viewport.deviceScaleFactor:1),serviceWorkers:"block",acceptDownloads:false,...(a.record?{recordVideo:{dir:output,size:viewport}}:{})});
  context.setDefaultTimeout(10000);
  // A fresh browser with no profile or cookies; block external HTTP resources.
  // This is a local, reviewed demo runner, not an isolation sandbox.
  await context.route("**/*",route=>{
    const target=new URL(route.request().url());
    return target.origin===url.origin?route.continue():route.abort();
  });
  const page=await context.newPage();video=page.video();
  context.on("page",p=>{if(p!==page)p.close().catch(()=>{});});
  if(!exploration)await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:15000});
  if(!exploration&&new URL(page.url()).origin!==url.origin)throw Error("Application navigation escaped origin");
  if(!exploration&&a["ready-css"]){
    console.log("Waiting for application readiness:",a["ready-css"]);
    await page.locator("css="+a["ready-css"]).waitFor({state:"visible",timeout:readyTimeout});
  }
  const controller=createBrowserController(page,{speed:["render","explore"].includes(command)?4:1,initial:{x:viewport.width/2,y:viewport.height/2}});
  if(command==="inspect"){
    await save("inspection.json",{...await inspectPage(page),...await inspectVisuals(page)});
    await writeFile(join(output,"page.png"),await captureCamera(page,{type:"viewport"}),{flag:"wx"});
  }else if(command==="explore"){
    await explore({page,controller,plan:exploration,output,readyCss:a["ready-css"],readyTimeout});
  }else if(command==="render"){
    const verifyEvidence=compilation?scene=>adapter.verifyLive(page,compilation.sourceDigest,compilation,scene):undefined;
    if(compilation){await verifyEvidence();await save("compilation.json",compilation);await save("editorial-decision.json",compilation.decision);}
    await renderEditorial({browser,page,controller,plan,output,samplesOnly:Boolean(a["samples-only"]),crf,preset:a.preset,verifyEvidence});
  }else{
    await save("storyboard.json",plan);
    for(const action of plan.setup)await controller.execute(action);
    const scenes=[];
    for(const scene of plan.scenes){
      for(const action of scene.actions)await controller.execute(action);
      if(new URL(page.url()).origin!==url.origin)throw Error("Application navigation escaped origin");
      await writeFile(join(output,scene.id+".png"),await captureCamera(page,scene.camera),{flag:"wx"});
      scenes.push({id:scene.id,title:scene.title,frames:scene.frames,camera:scene.camera,image:scene.id+".png",inspection:await inspectPage(page)});
      if(a.record)await controller.pause(scene.frames/plan.video.fps*1000);
      console.log("Captured",scene.id);
    }
    await save("preview.json",{status:"complete",mode:"scene-snapshots",editorialDurationSeconds:plan.scenes.reduce((n,s)=>n+s.frames,0)/plan.video.fps,scenes,rawRecording:Boolean(a.record)});
  }
}finally{
  try{if(context)await context.close();if(video)await rename(await video.path(),join(output,"raw-browser.webm"));}
  finally{await browser.close();}
}
console.log("Director output:",output);
const archive=await archiveOutput(output);
console.log("ZIP:",archive);
