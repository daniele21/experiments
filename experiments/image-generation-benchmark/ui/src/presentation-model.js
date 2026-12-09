// Deterministic editorial timeline. Region scores are exploratory, not quality scores.
export const FORMAT={width:1080,height:1350,imageSize:960,fps:25};
export const MODEL_NAMES={flux:"FLUX.3 Klein",qwen:"Qwen Image 2.1 Turbo"};
export const DETAIL_ZOOMS=Object.freeze([4,6,8,10,12]);
export const REVIEW_ZOOMS=Object.freeze([8,10,12]);
const finite=(v,min,max)=>typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max;

// Editorial priority is separate from the technical shortlist. A mobile-scale
// contrast proxy is not semantic recognition or a measure of visual appeal.
const editorialScore=r=>r.kind==="fallback"?-1:r.editorial?.mobileDifference??0;
export function makeStoryboard({runId,caseId,promptId,sample,pairs,duration=28,hook,labels={}}){
  if(!finite(duration,1,120))throw Error("Duration must be between 1 and 120 seconds");
  if(!pairs.length||pairs.length>2)throw Error("Expected one or two model pairs");
  const candidates=pairs.flatMap(p=>p.regions.map((region,i)=>({model:p.model,region,key:p.model+":"+(i+1)})));
  if(!candidates.length)throw Error("Expected detail regions");
  for(const key of Object.keys(labels)){
    if(!candidates.some(c=>c.key===key)||typeof labels[key]!=="string"||!labels[key].trim()||labels[key].length>60)throw Error("Invalid label for "+key);
  }
  const best=hook?candidates.find(c=>c.key===hook):[...candidates].sort((a,b)=>editorialScore(b.region)-editorialScore(a.region)||b.region.score-a.region.score)[0];
  if(!best)throw Error("Hook region not found: "+hook);
  const title=c=>labels[c.key]??c.region.label??(c.region.kind==="fallback"?"Center detail":c.region.kind==="manual"?"Selected detail":"Detail "+c.key.split(":")[1]);
  const detail=(c,kind="detail",weight=4)=>({model:c.model,kind,region:c.region,title:kind==="final"?"Original vs. Kandinsky":title(c),weight, ...(kind==="final"?{}:{direction:"reveal"})});
  const scenes=[detail(best,"hook",2)];
  let lastDetail;
  pairs.forEach((p,i)=>{
    scenes.push({model:p.model,kind:"full",region:null,title:"Full image",weight:3,direction:"reveal"});
    for(const [j,region] of p.regions.entries()){
      const c={model:p.model,region,key:p.model+":"+(j+1)};
      const scene=detail(c,"detail",p.regions.length===2?(j===(i%2?0:1)?5:4):4);
      scenes.push(scene);lastDetail=c;
    }
  });
  scenes.push(detail(lastDetail??best,"final",2));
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
  const plan={version:2,profile:"visual-quality",format:"4:5",...FORMAT,runId,caseId,promptId,sample,pairs,editorial:{hook:best.key,hookSelection:hook?"manual":"mobile-contrast-proxy",motion:"reveal-only",labels},scenes};
  return validateStoryboard(plan);
}

// Explicitly revise an existing V2 plan without changing its cut, labels or assets.
// Plain replay of an older plan continues to respect its saved directions.
export function withRevealOnly(plan){
  validateStoryboard(plan);
  if(plan.version!==2)throw Error("--reveal-only requires a V2 storyboard; use --revise for V1");
  return validateStoryboard({...plan,editorial:{...plan.editorial,motion:"reveal-only"},
    scenes:plan.scenes.map(({direction,...scene})=>scene.kind==="final"?scene:{...scene,direction:"reveal"})});
}

export function validateStoryboard(p){
  if(![1,2].includes(p?.version)||p.profile!=="visual-quality"||p.format!=="4:5"||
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
    if(p.version===2&&s.kind!=="final"&&!["reveal","compare"].includes(s.direction))throw Error("Invalid scene direction");
    if(p.editorial?.motion==="reveal-only"&&(s.kind==="final"?s.direction!==undefined:s.direction!=="reveal"))throw Error("Reveal-only plan requires forward reveals and a static final");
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
  if(scene.motion==="push-in")return pushInState(scene,t);
  // Saved V1 storyboards retain their original timing.
  if(!scene.direction){
    const x=Math.max(0,Math.min(1,(t-.15)/.70));
    const ease=x*x*(3-2*x);
    return {split:scene.kind==="hook"||scene.kind==="final"?.5:.92-.84*ease,region:scene.region};
  }
  const seconds=scene.frames/FORMAT.fps;
  const start=scene.kind==="hook"?Math.min(.12,seconds*.06):Math.min(.5,seconds*.125);
  const end=scene.kind==="hook"?Math.min(.25,seconds*.125):Math.min(.7,seconds*.175);
  const elapsed=frame/FORMAT.fps;
  const progress=Math.max(0,Math.min(1,(elapsed-start)/Math.max(1/FORMAT.fps,seconds-start-end)));
  const ease=progress*progress*(3-2*progress);
  const high=scene.kind==="hook"?.78:.92,low=scene.kind==="hook"?.22:.08;
  const split=scene.direction==="compare"?low+(high-low)*ease:high-(high-low)*ease;
  return {split,region:scene.region};
}
export function cropRect(region,size,imageSize=FORMAT.imageSize){
  if(!region)return {x:0,y:0,w:size,h:size};
  const fraction=region.zoom===undefined?imageSize/4096:1/region.zoom;
  if(region.zoom!==undefined&&!DETAIL_ZOOMS.includes(region.zoom))throw Error("Invalid detail zoom");
  const span=size*fraction;
  const clamp=v=>Math.max(0,Math.min(size-span,v));
  return {x:clamp(region.x*size-span/2),y:clamp(region.y*size-span/2),w:span,h:span};
}

const smooth=t=>{const x=Math.max(0,Math.min(1,t));return x*x*(3-2*x);};
// A nested crop path from the full frame to the exact reviewed crop.
// Use the same normalized rectangle for both sources; no independent pans.
function pushInState(scene,t){
  const target=cropRect(scene.region,1);
  const progress=smooth((t-.12)/.30);
  const span=Math.pow(target.w,progress);
  const offset=(1-span)/(1-target.w);
  const viewport=progress===1?target:{x:target.x*offset,y:target.y*offset,w:span,h:span};
  const showSlider=t>=.50;
  const split=showSlider?1-.92*smooth((t-.50)/.37):1;
  return {split,region:scene.region,viewport,showSlider,
    focusOpacity:1-smooth((t-.12)/.10),
    phase:t<.12?"orient":t<.42?"zoom":t<.50?"arrive":"reveal"};
}

// The image dimensions are enforced by the artifact decoder. View zoom is
// independent of the model's linear upscaling factor and follows the camera.
export function presentationFacts(scene,state){
  const generator=MODEL_NAMES[scene.model];
  if(!generator)throw Error("Unknown image generator");
  const viewport=state.viewport??cropRect(state.region,1);
  const zoom=1/viewport.w;
  return {generator,enhancer:"Kandinsky ImageSR 2.0",
    method:"AI SUPER-RESOLUTION",upscaleLabel:"4× upscale",
    sourceSize:"1024 × 1024",outputSize:"4096 × 4096",
    zoomLabel:(Math.round(zoom*10)/10).toFixed(1).replace(/\.0$/,"")+"×",
    phase:state.showSlider===false?(state.phase==="orient"?"Full image · Target detail":state.phase==="zoom"?"Zooming into the original":"Original detail · Ready to compare"):"Same region · Matched scale"};
}
