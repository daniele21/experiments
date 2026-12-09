// Generic editorial compiler contract. Adapters own evidence semantics and UI targets.
import {createHash} from "node:crypto";
import {localOrigin} from "./contract.ts";
import {validateEditorialPlan} from "./editorial-plan.mjs";
const object=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
export const check=(ok,message)=>{if(!ok)throw Error(message);};
export function keys(value,allowed,label){
  check(object(value)&&Object.keys(value).every(k=>allowed.includes(k)),"Unknown or invalid "+label+" fields");
}
export function digest(value){
  const canonical=x=>Array.isArray(x)?x.map(canonical):object(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
export async function adapterFor(experiment){
  if(experiment==="mcb")return (await import("./adapters/mcb.mjs")).mcbAdapter;
  if(experiment==="imagegen")return (await import("./adapters/imagegen.mjs")).imagegenAdapter;
  throw Error("Unsupported experiment: "+experiment);
}
export function validateBrief(brief,adapter){
  keys(brief,["version","experiment","models","editorial_angle","duration_seconds","format","audience","style","focus","scenes","origin","editorial_note",...(adapter.briefFields??[])],"editorial brief");
  check(brief.version===1&&brief.experiment===adapter.id,"Unsupported brief version or experiment");
  check(brief.duration_seconds==="auto"||(Number.isInteger(brief.duration_seconds)&&brief.duration_seconds>=12&&brief.duration_seconds<=120),"Duration must be auto or 12–120 whole seconds");
  check((brief.format??"4:5")==="4:5"&&(brief.style??"clean")==="clean","Only clean 4:5 is supported");
  check((brief.audience??"linkedin")==="linkedin","Only LinkedIn audience preset is supported");
  check(brief.editorial_note===undefined||(typeof brief.editorial_note==="string"&&brief.editorial_note.length<=1000),"Invalid editorial note");
  if(brief.origin!==undefined)localOrigin(brief.origin);
  adapter.validateBrief(brief);
  return brief;
}
export async function compileBrief(brief,source){
  const adapter=await adapterFor(brief?.experiment);
  validateBrief(brief,adapter);
  const catalog=adapter.catalog(source);
  const result=adapter.plan(brief,source,catalog);
  const auto=brief.duration_seconds==="auto";
  const total=auto?Math.min(3000,Math.max(300,Math.round(result.scenes.reduce((n,s)=>n+(s.preferredFrames??s.minFrames),0)/25)*25)):brief.duration_seconds*25;
  // A preset may omit lower-priority tail scenes for a short edit. Explicit
  // semantic scenes/focus remain strict rather than silently changing intent.
  if(!brief.scenes&&!brief.focus)while(result.scenes.length>1&&result.scenes.reduce((n,s)=>n+s.minFrames,0)>total){
    result.scenes.pop();
    const removed=result.decision.selectedScenes.pop();
    result.decision.skipped.push({view:removed.view,reason:"Omitted to fit requested duration",scene:removed.id});
  }
  const min=result.scenes.reduce((n,s)=>n+s.minFrames,0);
  check(total>=min,"Requested duration is too short for the selected scenes (minimum "+Math.ceil(min/25)+" seconds)");
  const spare=total-min;
  // Allocate nonnegative slack with cumulative rounding (including tiny budgets).
  let cumulative=0,allocated=0;
  const pacingWeight=s=>auto?Math.max(1,(s.preferredFrames??s.minFrames)-s.minFrames):s.weight;
  const weightSum=result.scenes.reduce((n,s)=>n+pacingWeight(s),0);
  const scenes=result.scenes.map(s=>{
    cumulative+=pacingWeight(s);const end=Math.round(cumulative/weightSum*spare);
    const frames=s.minFrames+end-allocated;allocated=end;
    return s.build(frames);
  });
  const storyboard=validateEditorialPlan({version:2,application:{origin:localOrigin(brief.origin??adapter.origin).origin,path:result.path},video:{width:1080,height:1350,fps:25},viewport:result.viewport??{width:1280,height:1350,deviceScaleFactor:2},setup:[],layout:result.layout??{background:"#111820",content:{x:0,y:0,width:1080,height:1350,fit:"contain"},showCursor:true,overlays:[]},scenes});
  result.decision.timing={mode:auto?"auto":"explicit",durationSeconds:total/25,scenes:scenes.map(s=>({id:s.id,seconds:s.frames/25,static:s.recorded_actions.length===0,...(s.recorded_actions.length===0&&s.frames>150?{warning:"Static shot longer than 6 seconds; review editorial value"}:{})}))};
  return {version:1,experiment:adapter.id,sourceDigest:catalog.sourceDigest,storyboardDigest:digest(storyboard),brief,storyboard,decision:result.decision};
}
export async function verifyCompilation(compilation){
  keys(compilation,["version","experiment","sourceDigest","storyboardDigest","brief","storyboard","decision"],"compilation");
  check(compilation.version===1&&/^[a-f0-9]{64}$/.test(compilation.sourceDigest)&&digest(compilation.storyboard)===compilation.storyboardDigest,"Compilation digest mismatch");
  const adapter=await adapterFor(compilation.experiment);
  validateBrief(compilation.brief,adapter);
  validateEditorialPlan(compilation.storyboard);
  return adapter;
}
