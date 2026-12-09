import {FORMAT,MODEL_NAMES,DETAIL_ZOOMS} from "./presentation-model.js";
const ref=row=>({id:row.artifact_id,sha256:row.artifact_sha256,url:row.artifact_url});
const valid=row=>row?.valid&&typeof row.artifact_id==="string"&&row.artifact_id&&/^[a-f0-9]{64}$/i.test(row.artifact_sha256)&&row.artifact_url;
export function collectTriplets(cases,manifest,selectVariant,selectBaseline){
  const result=[];
  for(const c of cases)for(const model of Object.keys(MODEL_NAMES)){
    const families=c.families.filter(f=>f.base.model_key==="hr-"+model+"-native-1024");
    if(families.length!==1)continue;
    const family=families[0],original=family.base;
    const refined=selectVariant(family,4,manifest),control=selectBaseline(family,4,manifest);
    if(![original,refined,control].every(valid))continue;
    if(refined.provider_metadata?.kandinsky_imagesr?.source_artifact_id!==original.artifact_id||
       control.provider_metadata?.interpolation?.source_artifact_id!==original.artifact_id)continue;
    result.push({key:JSON.stringify([c.id,model]),caseId:c.id,promptId:c.promptId,model,original:ref(original),refined:ref(refined),control:ref(control)});
  }
  return result;
}
export function resolveSelections(catalog,selection,pairs){
  if(!Array.isArray(selection?.selections)||selection.selections.length<2||selection.selections.length>5)throw Error("Choose 2–5 reviewed candidates in selection.json");
  if(!Array.isArray(catalog?.candidates))throw Error("Invalid candidate catalog");
  const byId=new Map(catalog.candidates.map(c=>[c.id,c]));
  if(byId.size!==catalog.candidates.length)throw Error("Duplicate candidate ID");
  const byPair=new Map(pairs.map(p=>[p.key,p])),prompts=new Set();
  return selection.selections.map(s=>{
    const c=byId.get(s.id),pair=byPair.get(c?.pairKey);
    if(!c||!pair||prompts.has(pair.promptId))throw Error("Choose distinct existing prompt IDs: "+s.id);
    for(const k of ["original","refined","control"]){
      if(pair[k].id!==c.artifacts?.[k]?.id||pair[k].sha256!==c.artifacts?.[k]?.sha256)throw Error("Artifact identity changed: "+s.id);
    }
    const r=c.region;
    if(!r||!DETAIL_ZOOMS.includes(r.zoom)||![r.x,r.y].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=1))throw Error("Invalid reviewed crop");
    if(typeof s.label!=="string"||!s.label.trim()||s.label.length>40)throw Error("Provide a reviewed label of 1–40 characters");
    prompts.add(pair.promptId);
    return {pair,region:r,title:s.label.trim(),candidateId:s.id};
  });
}
export function makeDetailScenes(selected,duration=24,motion="reveal-only",ending="hook-split"){
  if(!["hook-split","last-reveal"].includes(ending))throw Error("Invalid detail ending");
  if(!["reveal-only","push-in"].includes(motion))throw Error("Invalid detail motion");
  if(selected.length<2||selected.length>5||!Number.isFinite(duration)||duration<6||duration>60)throw Error("Expected 2–5 reviewed details and 6–60 seconds");
  const frames=Math.round(duration*FORMAT.fps);
  // One reveal per image. Keep the historical hook split unless explicitly omitted.
  const cut=selected.map((s,i)=>({...s,kind:i===0?"hook":"detail",direction:"reveal",...(motion==="push-in"?{motion}:{})}));
  if(ending==="hook-split")cut.push({...selected[0],kind:"final"});
  if(motion==="push-in"&&duration/cut.length<3)throw Error("Push-in requires at least three seconds per scene");
  return cut.map((s,i)=>({...s,model:s.pair.model,frames:Math.round((i+1)*frames/cut.length)-Math.round(i*frames/cut.length)}));
}
