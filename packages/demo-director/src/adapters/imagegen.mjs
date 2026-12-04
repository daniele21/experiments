// Image Generation Benchmark adapter: use the existing workspace canvas,
// same-origin API, exact artifact identity and generic editorial renderer.
import {createHash} from "node:crypto";
import {buildCases,dimensions} from "../../../../experiments/image-generation-benchmark/ui/src/studio-model.js";
import {workspacePair,clampPan} from "../../../../experiments/image-generation-benchmark/ui/src/workspace-model.js";
import {check,keys,digest} from "../editorial-compiler.mjs";
import {validateNarrative,resolveNarrative} from "../narrative.mjs";
const MODELS={flux:"FLUX.3 Klein",qwen:"Qwen Image 2.1 Turbo"};
const VIEWS={full:{purpose:"Full aligned image reveal",minSeconds:3},detail:{purpose:"Matched 4× crop reveal",minSeconds:4},hold:{purpose:"Static matched comparison",minSeconds:2}};
const CLAIMS={
  pixel_gain:({pair})=>({value:pair.pixelGain,tolerance:0,unit:"output/input pixel count",headline:pair.pixelGain+"× output pixel count"}),
  stage_time:({pair})=>pair.timings.total==null?null:({value:pair.timings.total/1000,tolerance:.005,unit:"seconds, recorded stage sum",headline:(pair.timings.total/1000).toFixed(2)+" s recorded stage sum"})
};
const limitations=["Matched normalized crop and normal display smoothing on both images.","Pixel count is not recovered detail, perceptual quality or fidelity.","Recorded stage sums are not independently measured pipeline wall time.","Selected regions are human-reviewed editorial choices, not a statistical quality ranking."];
const hash=h=>typeof h==="string"&&/^[a-f0-9]{64}$/i.test(h);
const runKey=v=>typeof v==="string"&&/^[A-Za-z0-9._-]{1,100}$/.test(v);
function artifact(row,runId,size){
  if(!row?.valid||typeof row.artifact_id!=="string"||!row.artifact_id||row.artifact_id.length>160||!hash(row.artifact_sha256)||typeof row.artifact_url!=="string")return null;
  let url;try{url=new URL(row.artifact_url,"http://127.0.0.1")}catch{return null}
  const dim=dimensions(row);
  if(!row.artifact_url.startsWith("/api/artifact?")||url.origin!=="http://127.0.0.1"||url.pathname!=="/api/artifact"||url.searchParams.get("run")!==runId||!url.searchParams.get("path")||!dim||dim.w!==size||dim.h!==size)return null;
  return {id:row.artifact_id,sha256:row.artifact_sha256.toLowerCase(),url:url.pathname+url.search,width:dim.w,height:dim.h};
}
function catalog(source){
  check(source&&source.fixture!==true&&runKey(source.runId)&&Array.isArray(source.rows)&&source.manifest,"Expected exported Image Benchmark /api/run payload");
  const cases=buildCases(source.rows,source.manifest).flatMap(c=>{
    const pairs=Object.keys(MODELS).flatMap(model=>{
      const p=workspacePair(c,source.manifest,model,1024,"original");
      const original=artifact(p.original,source.runId,1024),refined=artifact(p.refined,source.runId,4096);
      if(!p.highres||!original||!refined||original.id===refined.id||p.refined.provider_metadata?.kandinsky_imagesr?.source_artifact_id!==original.id)return [];
      return [{model,label:MODELS[model],original,refined,pixelGain:16,timings:p.timings}];
    });
    return pairs.length?[{caseId:c.id,promptId:c.promptId,sample:c.sample,category:c.category??null,pairs}]:[];
  });
  check(cases.length>0,"No valid high-resolution pairs with dimensions, hashes and source lineage");
  const evidence={runId:source.runId,cases};
  return {version:1,experiment:"imagegen",sourceDigest:digest(evidence),...evidence,models:Object.keys(MODELS),visuals:VIEWS,narrativeClaims:Object.keys(CLAIMS),editorialAngles:["visual_quality","custom"],limitations};
}
const region=r=>Array.isArray(r)&&r.length===2&&r.every(v=>Number.isFinite(v)&&v>=0&&v<=1);
function validateBrief(b){
  check(runKey(b.run_id)&&typeof b.case_id==="string"&&b.case_id.length<=200,"Specify exact run_id and case_id from catalog");
  check(Array.isArray(b.models)&&b.models.length>=1&&b.models.length<=2&&b.models.every(m=>Object.hasOwn(MODELS,m))&&new Set(b.models).size===b.models.length,"Select flux and/or qwen");
  check(["visual_quality","custom"].includes(b.editorial_angle)&&b.focus===undefined,"Unsupported image editorial angle/focus");
  if(b.scenes!==undefined){
    check(Array.isArray(b.scenes)&&b.scenes.length>0&&b.scenes.length<=8,"Specify 1–8 image scenes");
    for(const s of b.scenes){
      keys(s,["view","model","region","role","message","emphasis","weight"],"image scene");
      check(Object.hasOwn(VIEWS,s.view)&&b.models.includes(s.model),"Invalid image view/model");
      check(s.view==="detail"?region(s.region):s.view==="full"?s.region===undefined:s.region===undefined||region(s.region),"Invalid matched crop region");
      check(s.weight===undefined||Number.isFinite(s.weight)&&s.weight>=.1&&s.weight<=20,"Invalid scene weight");
      validateNarrative(s,CLAIMS);
    }
  }else check(b.editorial_angle==="visual_quality","Custom angle requires scenes");
}
const overlay=(text,x,y,width,height,fontSize,weight=500,color="#f7f7f7")=>({text,x,y,width,height,fontSize,weight,color,align:"left"});
const canvas={css:".iw-canvas"};
const wait=target=>({type:"wait-visible",target});
function plan(brief,source,catalog){
  check(brief.run_id===catalog.runId,"Requested run does not match exported evidence");
  const chosen=catalog.cases.find(c=>c.caseId===brief.case_id);
  check(chosen,"Requested case is absent or not eligible");
  for(const m of brief.models)check(chosen.pairs.some(p=>p.model===m),"Missing verified pair for "+m);
  const requested=brief.scenes??brief.models.map(model=>({view:"full",model,message:{claim:"pixel_gain"}}));
  const decisions=[],scenes=[];
  const pathFor=(s)=>"/?"+new URLSearchParams({directorRun:brief.run_id,case:chosen.caseId,model:s.model,...(s.region?{detail:"1",cx:String(s.region[0]),cy:String(s.region[1])}:{}),...(s.view==="hold"?{hold:"1"}:{})}).toString();
  for(const s of requested){
    const pair=chosen.pairs.find(p=>p.model===s.model);
    const narrative=resolveNarrative(s,CLAIMS,{pair,view:s.view});
    const id=s.view+"-"+(scenes.length+1),path=pathFor(s);
    const label=s.region?"Matched 4× detail":s.view==="hold"?"Original vs. Kandinsky":"Full image";
    const title=label+" · "+pair.label;
    const min=VIEWS[s.view].minSeconds;
    decisions.push({id,view:s.view,title,narrative,evidence:{runId:catalog.runId,caseId:chosen.caseId,pair,region:s.region??null,normalizedCrop:s.region?{zoom:4,pan:clampPan({x:(.5-s.region[0])*4,y:(.5-s.region[1])*4},4)}:{zoom:1,pan:{x:0,y:0}},path},minSeconds:min});
    const shell={css:'.iw-shell[data-director-run='+JSON.stringify(brief.run_id)+'][data-case-id='+JSON.stringify(chosen.caseId)+'][data-generator='+JSON.stringify(s.model)+']'};
    const original={css:'.iw-canvas[data-original-id='+JSON.stringify(pair.original.id)+']'};
    const refined={css:'.iw-canvas[data-refined-id='+JSON.stringify(pair.refined.id)+']'};
    scenes.push({minFrames:min*25,preferredFrames:(s.view==="hold"?3:min+1)*25,weight:s.weight??min,build:frames=>({id,title,frames,
      setup_actions:[{type:"navigate",path},wait(shell),wait(original),wait(refined),{type:"wait-images",target:canvas}],
      recorded_actions:s.view==="hold"?[]:[{type:"drag",target:canvas,from:[.92,.53],to:[.08,.53],startFrame:Math.round((frames-1)*.12),endFrame:Math.round((frames-1)*.82),easing:"smoothstep"}],
      camera:{type:"element",target:canvas},overlays:[
        overlay(pair.label+" + Kandinsky",60,158,960,49,29,500,"#c6cdd5"),
        overlay(narrative.headline??label,60,1199,960,52,32,narrative.emphasis?700:600),
        overlay(s.region?"Same normalized region · matched scale":"Same source image · observed output",60,1253,960,48,26,500,"#b5bdc6")
      ]})});
  }
  return {path:pathFor(requested[0]),viewport:{width:1600,height:1200,deviceScaleFactor:2},layout:{background:"#131619",content:{x:60,y:222,width:960,height:960,fit:"contain"},showCursor:false,overlays:[overlay("LOCAL AI / SUPER-RESOLUTION",60,40,960,44,28,600,"#b5bdc6"),overlay("1024² → 4096²",60,86,960,66,50,700)]},scenes,decision:{angle:brief.editorial_angle,runId:catalog.runId,caseId:chosen.caseId,editorialNote:brief.editorial_note??null,models:brief.models,selectedScenes:decisions,skipped:[],limitations}};
}
async function verifyLive(page,expected,compilation,scene){
  check(compilation?.brief?.run_id,"Image compilation requires run identity");
  const origin=new URL(page.url()).origin;
  const response=await page.request.get(origin+"/api/run?run="+encodeURIComponent(compilation.brief.run_id),{maxRedirects:0,timeout:15000});
  check(response.ok(),"Image Benchmark run API unavailable");
  const live=catalog(await response.json());
  check(live.sourceDigest===expected,"Image snapshot changed since compilation. Recompile from current run.");
  if(!scene)return;
  const evidence=compilation.decision.selectedScenes.find(s=>s.id===scene.id)?.evidence;
  check(evidence,"Missing scene evidence");
  const expectedPair=evidence.pair;
  const livePair=live.cases.find(c=>c.caseId===evidence.caseId)?.pairs.find(p=>p.model===expectedPair.model);
  check(evidence.runId===live.runId&&livePair&&digest(livePair)===digest(expectedPair),"Scene pair is not bound to the verified snapshot");
  const state=await page.locator(".iw-canvas").evaluate(async el=>{
    const images=Array.from(el.querySelectorAll("img"));await Promise.all(images.map(i=>i.decode()));
    const shell=el.closest(".iw-shell");
    return {raw:images[0]?.style.imageRendering,split:Number(el.dataset.split),runId:shell.dataset.directorRun,caseId:shell.dataset.caseId,model:shell.dataset.generator,original:el.dataset.originalId,refined:el.dataset.refinedId,zoom:Number(el.dataset.zoom),pan:{x:Number(el.dataset.panX),y:Number(el.dataset.panY)},images:images.map(i=>({url:i.currentSrc,w:i.naturalWidth,h:i.naturalHeight}))};
  });
  check(state.runId===evidence.runId&&state.caseId===evidence.caseId&&state.model===expectedPair.model&&state.original===expectedPair.original.id&&state.refined===expectedPair.refined.id,"Displayed image identity differs from compiled scene");
  const crop=evidence.normalizedCrop;
  check(state.zoom===crop.zoom&&Math.abs(state.pan.x-crop.pan.x)<1e-8&&Math.abs(state.pan.y-crop.pan.y)<1e-8,"Displayed image crop differs from compiled scene");
  check(state.raw==="auto"&&Math.abs(state.split-(scene.recorded_actions.length?92:50))<.01,"Unexpected image smoothing or initial divider state");
  check(state.images.length===2,"Expected two decoded images");
  for(const [i,ref] of [expectedPair.original,expectedPair.refined].entries()){
    const img=state.images[i];
    check(img.url===new URL(ref.url,origin).href&&img.w===ref.width&&img.h===ref.height,"Displayed artifact URL or dimensions changed");
    const bytes=await page.request.get(img.url,{maxRedirects:0,timeout:15000,headers:{"cache-control":"no-cache"}});
    check(bytes.ok()&&createHash("sha256").update(await bytes.body()).digest("hex")===ref.sha256,"Artifact SHA-256 mismatch: "+ref.id);
  }
}
export const imagegenAdapter={id:"imagegen",origin:"http://127.0.0.1:5174",briefFields:["run_id","case_id"],catalog,validateBrief,plan,verifyLive};
