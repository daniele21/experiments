// Deterministic editorial timeline. Region scores are exploratory, not quality scores.
export const FORMAT={width:1080,height:1350,imageSize:960,fps:25};
export const MODEL_NAMES={flux:"FLUX.3 Klein",qwen:"Qwen Image 2.1 Turbo"};
const finite=(v,min,max)=>typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max;

export function makeStoryboard({runId,caseId,promptId,sample,pairs,duration=33}){
  if(!finite(duration,1,120))throw Error("Duration must be between 1 and 120 seconds");
  if(!pairs.length||pairs.length>2)throw Error("Expected one or two model pairs");
  const best=pairs.flatMap(p=>p.regions.map(region=>({model:p.model,region}))).sort((a,b)=>b.region.score-a.region.score)[0];
  const detail=(model,region,kind="detail")=>({model,kind,region,title:kind==="hook"?"1024² → 4096²":kind==="final"?"Original vs. Kandinsky":region.kind==="fallback"?"Center detail":"Fine detail",weight:kind==="detail"?5:2});
  const scenes=[detail(best.model,best.region,"hook")];
  pairs.forEach((p,i)=>{
    scenes.push({model:p.model,kind:"full",region:null,title:"Full image",weight:i===0?4:5});
    for(const region of p.regions)scenes.push(detail(p.model,region));
  });
  scenes.push(detail(best.model,best.region,"final"));
  const frames=Math.round(duration*FORMAT.fps);
  const sum=scenes.reduce((n,s)=>n+s.weight,0);
  let allocated=0;
  let cumulative=0;
  for(const s of scenes){
    cumulative+=s.weight;
    const end=Math.round(cumulative/sum*frames);
    s.frames=end-allocated;
    allocated=end;
    delete s.weight;
  }
  const plan={version:1,profile:"visual-quality",format:"4:5",...FORMAT,runId,caseId,promptId,sample,pairs,scenes};
  return validateStoryboard(plan);
}

export function validateStoryboard(p){
  if(p?.version!==1||p.profile!=="visual-quality"||p.format!=="4:5"||
    Object.entries(FORMAT).some(([k,v])=>p[k]!==v)||
    typeof p.runId!=="string"||!p.runId||typeof p.caseId!=="string"||
    !Array.isArray(p.pairs)||p.pairs.length<1||p.pairs.length>2||
    !Array.isArray(p.scenes)||!p.scenes.length||p.scenes.length>20)
    throw Error("Unsupported storyboard");
  const models=new Set();
  for(const pair of p.pairs){
    if(!Object.hasOwn(MODEL_NAMES,pair.model)||models.has(pair.model))throw Error("Invalid storyboard model");
    models.add(pair.model);
    for(const artifact of [pair.original,pair.refined]){
      if(typeof artifact?.id!=="string"||!artifact.id||!(/^[a-f0-9]{64}$/i.test(artifact.sha256)))
        throw Error("Storyboard requires artifact IDs and SHA-256");
    }
    if(!Array.isArray(pair.regions)||!pair.regions.length||pair.regions.length>5)throw Error("Invalid regions");
    for(const r of pair.regions)validateRegion(r);
  }
  let frames=0;
  for(const s of p.scenes){
    if(!models.has(s.model)||!["hook","full","detail","final"].includes(s.kind)||
      !Number.isInteger(s.frames)||s.frames<1||typeof s.title!=="string"||s.title.length>60)
      throw Error("Invalid scene");
    if(s.kind==="full"){if(s.region!==null)throw Error("Full scene cannot have crop");}
    else validateRegion(s.region);
    frames+=s.frames;
  }
  if(frames<25||frames>3000)throw Error("Storyboard duration outside 1–120 seconds");
  return p;
}
function validateRegion(r){
  if(!r||!finite(r.x,0,1)||!finite(r.y,0,1)||!finite(r.score,0,10000)||!["ranked","fallback","manual"].includes(r.kind))
    throw Error("Invalid crop region");
}
export function frameState(scene,frame){
  if(!Number.isInteger(frame)||frame<0||frame>=scene.frames)throw Error("Frame outside scene");
  const t=scene.frames===1?1:frame/(scene.frames-1);
  // One readable reveal, not a series of redundant returns.
  const x=Math.max(0,Math.min(1,(t-.15)/.70));
  const ease=x*x*(3-2*x);
  const split=scene.kind==="hook"||scene.kind==="final"?.5:.92-.84*ease;
  return {split,region:scene.region};
}
export function cropRect(region,size,imageSize=FORMAT.imageSize){
  if(!region)return {x:0,y:0,w:size,h:size};
  const fraction=imageSize/4096;
  const span=size*fraction;
  const clamp=v=>Math.max(0,Math.min(size-span,v));
  return {x:clamp(region.x*size-span/2),y:clamp(region.y*size-span/2),w:span,h:span};
}
