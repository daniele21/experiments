// Artifact-first, multi-case Kandinsky editorial review and render.
import {parseArgs} from "node:util";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {chromium} from "playwright";
import {acquireDemoUi} from "./demo-server.mjs";
import {buildCases,selectVariant,selectBaseline} from "./src/studio-model.js";
import {buildLocalEvidence,editorialTiming} from "./src/local-evidence.js";
import {FORMAT} from "./src/presentation-model.js";
import {makeDetailScenes,collectTriplets,resolveSelections} from "./src/detail-showcase.js";
import {checkEncoder,createFrameEncoder} from "../../../packages/demo-director/src/encoder.mjs";

const {values:a}=parseArgs({options:{
  url:{type:"string",default:"http://127.0.0.1:5173"},run:{type:"string"},
  review:{type:"string"},selection:{type:"string"},output:{type:"string"},
  regions:{type:"string",default:"2"},duration:{type:"string",default:"24"},motion:{type:"string",default:"reveal-only"},ending:{type:"string",default:"hook-split"},
  "local-evidence":{type:"string"}, "cold-open":{type:"boolean"}, "plan-only":{type:"boolean"},crf:{type:"string",default:"16"},preset:{type:"string",default:"slow"},
}});
if(!a.output||Boolean(a.review)!==Boolean(a.selection))throw Error("Review: [--run ID] --output NEW_DIR; render: --review REVIEW_DIR --selection FILE --output NEW_DIR");
const count=Number(a.regions),duration=Number(a.duration),crf=Number(a.crf);
if(!Number.isInteger(count)||count<1||count>3||!Number.isInteger(crf)||crf<0||crf>51||!["fast","medium","slow","slower"].includes(a.preset))throw Error("Invalid regions or encoding settings");
const catalog=a.review?JSON.parse(await readFile(join(a.review,"candidates.json"),"utf8")):null;
const selection=a.selection?JSON.parse(await readFile(a.selection,"utf8")):null;
if((a["local-evidence"]||a["cold-open"])&&!catalog)throw Error("Evidence and cold open require render mode");
const hardware=a["local-evidence"]?JSON.parse(await readFile(a["local-evidence"],"utf8")):null;
if(catalog&&a.run&&a.run!==catalog.runId)throw Error("Run mismatch");
if(catalog&&catalog.version!==1)throw Error("Unsupported catalog");
let runId=catalog?.runId??a.run;
const output=resolve(a.output);
if(catalog&&!a["plan-only"])await checkEncoder();
const ui=await acquireDemoUi(a.url);
let browser,encoder;
try{
  if(!runId)runId=ui.runs.runs.find(r=>r.profile==="highres_showcase"&&r.prompts===10&&r.total===60&&r.valid===60)?.runId;
  if(!runId)throw Error("No complete 60-artifact showcase run; use --run ID for explicit partial review");
  const run=ui.runs.runs.find(r=>r.runId===runId);
  if(!run||!["highres_showcase","highres_pilot"].includes(run.profile))throw Error("Select an existing highres run");
  const response=await fetch(new URL("/api/run?run="+encodeURIComponent(runId),ui.url),{redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error("Cannot load benchmark run");
  const data=await response.json();
  const pairs=collectTriplets(buildCases(data.rows,data.manifest),data.manifest,selectVariant,selectBaseline);
  if(!pairs.length)throw Error("No verified original/Lanczos/Kandinsky triplets. Use highres_showcase.");
  await mkdir(resolve(output,".."),{recursive:true});await mkdir(output);
  const save=(name,value)=>writeFile(join(output,name),JSON.stringify(value,null,2)+"\n",{flag:"wx"});
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:FORMAT.width,height:FORMAT.height},deviceScaleFactor:1});
  await page.goto(new URL("/presentation.html",ui.url).href);
  await page.waitForFunction(()=>Boolean(window.presentation));
  if(!catalog){
    const candidates=[];
    for(const [index,pair] of pairs.entries()){
      const {regions,png}=await page.evaluate(({pair,count})=>window.presentation.review(pair,count),{pair,count});
      const sheet="pair-"+String(index+1).padStart(2,"0")+".png";
      await writeFile(join(output,sheet),Buffer.from(png,"base64"),{flag:"wx"});
      for(const [i,region] of regions.entries())candidates.push({id:sheet.slice(0,-4)+":roi"+(i+1),pairKey:pair.key,promptId:pair.promptId,model:pair.model,region,sheet,artifacts:Object.fromEntries(["original","refined","control"].map(k=>[k,{id:pair[k].id,sha256:pair[k].sha256}]))});
      console.log("Reviewed",index+1,"/",pairs.length,pair.promptId,pair.model);
    }
    await save("candidates.json",{version:1,runId,candidates,notes:"Visibility proxy is not a quality score; review Lanczos and fidelity manually."});
    await save("selection.json",{selections:[]});
    const sheets=[...new Set(candidates.map(c=>c.sheet))];
    // All values are repository prompt identifiers or generated file names, escaped for HTML.
    const esc=s=>String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
    const table=candidates.map(c=>"<tr><td>"+esc(c.id)+"</td><td>"+esc(c.promptId+" · "+c.model)+"</td><td>"+c.region.zoom+"×</td><td>"+c.region.editorial.mobileDifference.toFixed(2)+"</td></tr>").join("");
    await writeFile(join(output,"index.html"),'<!doctype html><meta charset="utf-8"><title>Detail showcase review</title><style>body{background:#15171b;color:white;font:16px system-ui;max-width:1100px;margin:auto;padding:20px}img{max-width:100%;height:auto}td{padding:5px 15px}</style><h1>Review same-source crops</h1><p>Choose distinct prompts and compare against Lanczos; proxy is not quality.</p><table><tr><th>ID</th><th>Case</th><th>Zoom</th><th>Visibility proxy</th></tr>'+table+'</table>'+sheets.map(s=>'<h2>'+esc(s)+'</h2><img loading="lazy" src="'+esc(s)+'">').join(""),{flag:"wx"});
    console.log("Review:",join(output,"index.html"),"candidate count:",candidates.length);
  }else{
    const selected=resolveSelections(catalog,selection,pairs);
    const evidence=hardware?buildLocalEvidence({runId,pairs,rows:data.rows,manifest:data.manifest,hardware}):null;
    const scenes=makeDetailScenes(selected,duration,a.motion,a.ending).map(s=>evidence?{...s,localHardware:evidence.computer}:s);
    const timing=editorialTiming(scenes,evidence,Boolean(a["cold-open"]),FORMAT.fps);
    await save("storyboard.json",{version:1,profile:"detail-showcase",motion:a.motion,ending:a.ending,runId,...FORMAT,...(timing.openingFrames?{coldOpen:{frames:timing.openingFrames,source:"first-scene-thumbnail"}}:{}),...(evidence?{resultsCard:evidence}:{}),scenes:scenes.map(({pair,...scene})=>({...scene,pairKey:pair.key,artifacts:Object.fromEntries(["original","refined","control"].map(k=>[k,{id:pair[k].id,sha256:pair[k].sha256}]))}))});
    const frames=timing.frames;
    const draw=async(scene,frame,cover=false)=>Buffer.from(await page.evaluate(({scene,frame,cover})=>window.presentation.draw(scene,frame,cover),{scene,frame,cover}),"base64");
    let loaded=null;
    if(!a["plan-only"])encoder=createFrameEncoder({output,width:FORMAT.width,height:FORMAT.height,fps:FORMAT.fps,frames,preset:a.preset,crf});
    for(const [i,scene] of scenes.entries()){
      if(loaded!==scene.pair.key){await page.evaluate(pair=>window.presentation.prepare([pair]),scene.pair);loaded=scene.pair.key;}
      const {pair,...visual}=scene;
      const preview=await draw(visual,Math.floor(scene.frames/2),true);
      await writeFile(join(output,"scene-"+(i+1)+".png"),preview,{flag:"wx"});
      if(i===0){
        await writeFile(join(output,"thumbnail.png"),preview,{flag:"wx"});
        if(timing.openingFrames){
          await writeFile(join(output,"cold-open.png"),preview,{flag:"wx"});
          if(encoder)for(let f=0;f<timing.openingFrames;f++)await encoder.write(preview);
        }
      }
      if(scene.motion==="push-in")for(const [phase,fraction] of [["original",0],["zoom",.28],["arrive",.46],["reveal",.69],["end",1]]){
        await writeFile(join(output,`scene-${i+1}-${phase}.png`),await draw(visual,Math.round((scene.frames-1)*fraction)),{flag:"wx"});
      }
      if(encoder)for(let f=0;f<scene.frames;f++)await encoder.write(await draw(visual,f));
      console.log("Scene",i+1,"/",scenes.length,scene.title);
    }
    if(evidence){
      const frame=Buffer.from(await page.evaluate(e=>window.presentation.drawEvidence(e),evidence),"base64");
      await writeFile(join(output,"results-card.png"),frame,{flag:"wx"});
      await save("results-card.json",evidence);
      if(encoder)for(let i=0;i<evidence.frames;i++)await encoder.write(frame);
    }
    const media=encoder?await encoder.finish():null;
    await save("metadata.json",{status:encoder?"complete":"plan-only",runId,frames,durationSeconds:frames/FORMAT.fps,media,...(timing.openingFrames?{coldOpenFrames:timing.openingFrames}:{}),...(evidence?{resultsCard:evidence}:{}),notes:["Editorially selected examples, not aggregate benchmark evidence","Same crop and display resampling; synthesized detail is not verified recovery"]});
  }
}finally{try{if(encoder)await encoder.close();}finally{try{if(browser)await browser.close();}finally{await ui.close();}}}
