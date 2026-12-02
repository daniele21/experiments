// Render a finished visual-quality video from existing highres evidence only.
import {parseArgs} from "node:util";
import {mkdir,readFile,writeFile,rename,rm} from "node:fs/promises";
import {resolve,join} from "node:path";
import {spawn,execFile} from "node:child_process";
import {promisify} from "node:util";
import {chromium} from "playwright";
import {acquireDemoUi} from "./demo-server.mjs";
import {buildCases} from "./src/studio-model.js";
import {workspacePair} from "./src/workspace-model.js";
import {makeStoryboard,validateStoryboard,withRevealOnly,FORMAT} from "./src/presentation-model.js";

const {values:a}=parseArgs({options:{
  url:{type:"string",default:"http://127.0.0.1:5173"},
  profile:{type:"string",default:"visual-quality"},format:{type:"string",default:"4:5"},
  duration:{type:"string",default:"28"},run:{type:"string"},case:{type:"string"},
  model:{type:"string"},both:{type:"boolean"},regions:{type:"string",default:"2"},
  "auto-roi":{type:"boolean",default:true},storyboard:{type:"string"},
  revise:{type:"boolean",default:false},"reveal-only":{type:"boolean",default:false},hook:{type:"string"},label:{type:"string",multiple:true},
  crf:{type:"string",default:"16"},preset:{type:"string",default:"slow"},
  output:{type:"string"},"plan-only":{type:"boolean",default:false},
}});
if(a.profile!=="visual-quality"||a.format!=="4:5")throw Error("Supported preset: visual-quality, format 4:5");
if(a.model&&!["flux","qwen"].includes(a.model))throw Error("--model must be flux or qwen");
if(a.model&&a.both)throw Error("Use either --model or --both");
const duration=Number(a.duration),count=Number(a.regions);
if(!Number.isFinite(duration)||duration<1||duration>120||!Number.isInteger(count)||count<1||count>5)throw Error("Invalid duration or region count");
const saved=a.storyboard?validateStoryboard(JSON.parse(await readFile(a.storyboard,"utf8"))):null;
if(saved&&a.run&&saved.runId!==a.run)throw Error("Storyboard and requested run differ");
if(a.revise&&!saved)throw Error("--revise requires --storyboard");
if(a["reveal-only"]&&(!saved||a.revise))throw Error("--reveal-only requires --storyboard and cannot be combined with --revise");
if(saved&&!a.revise&&(a.hook||a.label?.length))throw Error("Use --revise to change a saved storyboard's editorial choices");
const crf=Number(a.crf);
if(!Number.isInteger(crf)||crf<0||crf>51||!["fast","medium","slow","slower"].includes(a.preset))throw Error("Invalid encoder CRF or preset");
const labels=Object.create(null);
for(const entry of a.label??[]){
  const pos=entry.indexOf("=");
  const key=entry.slice(0,pos);
  if(pos<0||!/^(flux|qwen):[1-5]$/.test(key)||Object.hasOwn(labels,key))throw Error("Use --label model:region=Title");
  labels[key]=entry.slice(pos+1);
}
const exec=promisify(execFile);
if(!a["plan-only"]){
  try{await exec("ffmpeg",["-version"]);await exec("ffprobe",["-version"]);}
  catch{throw Error("Install FFmpeg first (macOS: brew install ffmpeg), or use --plan-only");}
}
const ui=await acquireDemoUi(a.url);
let browser,encoder,partial,output,closing;
let encoderDone;
const cleanup=()=>closing??=(async()=>{
  if(encoder&&encoder.exitCode===null&&encoder.signalCode===null)encoder.kill("SIGTERM");
  if(encoderDone)await encoderDone.catch(()=>{});
  if(partial)await rm(partial,{force:true});
  try{if(browser)await browser.close();}finally{await ui.close();}
})();
const interrupt=code=>cleanup().catch(e=>console.error(e.message)).finally(()=>process.exit(code));
const onInt=()=>interrupt(130),onTerm=()=>interrupt(143);
process.once("SIGINT",onInt);process.once("SIGTERM",onTerm);
const json=async path=>{
  const r=await fetch(new URL(path,ui.url),{redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error("Benchmark API returned "+r.status);
  return r.json();
};
const pairRecord=(model,p)=>{
  const ref=r=>({id:r.artifact_id,sha256:r.artifact_sha256,url:r.artifact_url});
  return {model,original:ref(p.original),refined:ref(p.refined)};
};
const bare=p=>({model:p.model,original:{id:p.original.id,sha256:p.original.sha256},refined:{id:p.refined.id,sha256:p.refined.sha256},regions:p.regions});
const ready=p=>p.highres&&p.original?.valid&&p.refined?.valid&&p.original.artifact_url&&p.refined.artifact_url&&p.original.artifact_sha256&&p.refined.artifact_sha256&&p.refined.provider_metadata?.kandinsky_imagesr?.source_artifact_id===p.original.artifact_id;
try{
  const requested=saved?.runId??a.run;
  const run=ui.runs.runs.find(r=>requested?r.runId===requested:r.profile==="highres_pilot"&&r.valid===r.total&&r.total>0);
  if(!run)throw Error("No matching complete highres run; use --run ID");
  const data=await json("/api/run?run="+encodeURIComponent(run.runId));
  const models=saved?saved.pairs.map(p=>p.model):a.model?[a.model]:["flux","qwen"];
  const cases=buildCases(data.rows,data.manifest).filter(c=>(saved?c.id===saved.caseId:!a.case||c.promptId===a.case||c.id===a.case)&&models.every(m=>ready(workspacePair(c,data.manifest,m,1024,"original"))));
  if(!cases.length)throw Error("No verified matching highres pairs for the selected case/model(s)");
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:FORMAT.width,height:FORMAT.height},deviceScaleFactor:1});
  await page.goto(new URL("/presentation.html",ui.url).href);
  await page.waitForFunction(()=>Boolean(window.presentation),{},{timeout:15000});
  let chosen,items,plan;
  if(saved){
    chosen=cases[0];
    items=models.map(m=>pairRecord(m,workspacePair(chosen,data.manifest,m,1024,"original")));
    for(const p of items){
      const recorded=saved.pairs.find(x=>x.model===p.model);
      for(const field of ["original","refined"]){
        if(p[field].id!==recorded[field].id||p[field].sha256!==recorded[field].sha256)throw Error("Storyboard artifact identity changed");
      }
      p.regions=recorded.regions;
    }
    plan=a.revise?makeStoryboard({runId:saved.runId,caseId:saved.caseId,promptId:saved.promptId,sample:saved.sample,pairs:items.map(bare),duration,hook:a.hook,labels:{...saved.editorial?.labels,...labels}}):a["reveal-only"]?withRevealOnly(saved):saved;
  }else{
    let best=-Infinity;
    for(const c of cases){
      const candidates=models.map(m=>pairRecord(m,workspacePair(c,data.manifest,m,1024,"original")));
      for(const p of candidates){
        p.regions=a["auto-roi"]?await page.evaluate(({p,count})=>window.presentation.analyze(p,count),{p,count}):[{x:.5,y:.5,score:0,kind:"manual"}];
      }
      const score=candidates.reduce((n,p)=>n+p.regions[0].score,0)/candidates.length;
      console.log("Analyzed",c.promptId,"sample",c.sample+1,"detail candidate score",score.toFixed(3));
      if(score>best){best=score;chosen=c;items=candidates;}
    }
    plan=makeStoryboard({runId:run.runId,caseId:chosen.id,promptId:chosen.promptId,sample:chosen.sample,pairs:items.map(bare),duration,hook:a.hook,labels});
  }
  await page.evaluate(items=>window.presentation.prepare(items),items);
  const frames=plan.scenes.reduce((n,s)=>n+s.frames,0);
  output=resolve(a.output??join("..","results","presentation-videos",new Date().toISOString().replace(/[:.]/g,"-")));
  // New directory only: never overwrite existing editorial outputs.
  await mkdir(resolve(output,".."),{recursive:true});
  await mkdir(output);
  const saveJson=(name,value)=>writeFile(join(output,name),JSON.stringify(value,null,2)+"\n",{flag:"wx"});
  await saveJson("storyboard.json",plan);
  await saveJson("selected-regions.json",{runId:plan.runId,caseId:plan.caseId,ranking:"heuristic, not a quality score",pairs:plan.pairs.map(p=>({model:p.model,regions:p.regions}))});
  const cover=plan.scenes.find(s=>s.kind==="hook")??plan.scenes[0];
  const draw=async(scene,frame,cover=false)=>Buffer.from(await page.evaluate(({scene,frame,cover})=>window.presentation.draw(scene,frame,cover),{scene,frame,cover}),"base64");
  await writeFile(join(output,"thumbnail.png"),await draw(cover,Math.floor(cover.frames/2),true),{flag:"wx"});
  // Reviewable candidates: each is a real matched-scale comparison, not a
  // semantic label inferred from the image. IDs correspond to --hook/--label.
  const previewDir=join(output,"region-previews");
  await mkdir(previewDir);
  for(const p of plan.pairs)for(const [i,region] of p.regions.entries()){
    const key=p.model+":"+(i+1);
    const title=plan.editorial?.labels?.[key]??region.label??"Candidate "+key;
    await writeFile(join(previewDir,p.model+"-"+(i+1)+".png"),await draw({model:p.model,kind:"detail",region,title,frames:1},0,true),{flag:"wx"});
  }
  console.log("Storyboard:",join(output,"storyboard.json"),"frames:",frames);
  let media=null;
  if(!a["plan-only"]){
    partial=join(output,"video.partial.mp4");
    encoder=spawn("ffmpeg",["-hide_banner","-loglevel","error","-nostdin","-n","-f","image2pipe","-framerate",String(plan.fps),"-vcodec","png","-i","pipe:0","-an","-c:v","libx264","-preset",a.preset,"-crf",String(crf),"-vf","scale=out_color_matrix=bt709","-pix_fmt","yuv420p","-color_primaries","bt709","-color_trc","bt709","-colorspace","bt709","-movflags","+faststart",partial],{stdio:["pipe","ignore","pipe"]});
    let stderr="";
    encoder.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-8000);});
    encoder.stdin.on("error",()=>{});
    encoderDone=new Promise((res,rej)=>{
      encoder.once("error",rej);
      encoder.once("close",code=>code===0?res():rej(Error("FFmpeg failed ("+code+"): "+stderr)));
    });
    encoderDone.catch(()=>{});
    let rendered=0;
    for(const scene of plan.scenes){
      for(let f=0;f<scene.frames;f++){
        const png=await draw(scene,f);
        await new Promise((res,rej)=>encoder.stdin.write(png,e=>e?rej(e):res()));
        rendered++;
      }
      console.log("Rendered",rendered+"/"+frames,scene.model,scene.kind);
    }
    encoder.stdin.end();
    await encoderDone;
    const probe=JSON.parse((await exec("ffprobe",["-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=width,height,codec_name,pix_fmt,nb_read_frames,r_frame_rate","-of","json",partial])).stdout).streams[0];
    if(probe.width!==plan.width||probe.height!==plan.height||probe.codec_name!=="h264"||probe.pix_fmt!=="yuv420p"||Number(probe.nb_read_frames)!==frames||probe.r_frame_rate!==plan.fps+"/1")throw Error("Encoded video failed output validation");
    await rename(partial,join(output,"video.mp4"));partial=null;
    media=probe;
  }
  await saveJson("metadata.json",{status:a["plan-only"]?"plan-only":"complete",runId:plan.runId,caseId:plan.caseId,frames,durationSeconds:frames/plan.fps,format:plan.format,encoder:{preset:a.preset,crf},media,notes:["same normalized crop and normal display smoothing on both images","ROI ranking is not quality or fidelity evidence","video duration is not inference latency","no sharpening, grading or additional inference"]});
  console.log(a["plan-only"]?"Presentation plan complete:":"Presentation complete:",output);
}finally{
  process.removeListener("SIGINT",onInt);process.removeListener("SIGTERM",onTerm);
  await cleanup();
}
