import {timeLabel} from "./local-evidence.js";
import {inspectImagePair} from "./demo-roi.js";
import {FORMAT,MODEL_NAMES,REVIEW_ZOOMS,frameState,cropRect,presentationFacts} from "./presentation-model.js";

const canvas=document.querySelector("#presentation");
const ctx=canvas.getContext("2d",{alpha:false});
const {width:W,height:H,imageSize:S}=FORMAT;
const X=(W-S)/2,Y=222;
const pairs=new Map();
let sceneCache=null;
async function decode(url,sha256,size){
  const u=new URL(url,location.href);
  if(u.origin!==location.origin||u.pathname!=="/api/artifact")throw Error("Only local benchmark artifact URLs are allowed");
  const response=await fetch(u,{redirect:"error",cache:"no-store"});
  if(!response.ok)throw Error("Missing image artifact");
  const blob=await response.blob();
  const actual=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await blob.arrayBuffer())),b=>b.toString(16).padStart(2,"0")).join("");
  if(actual!==sha256.toLowerCase())throw Error("Artifact SHA-256 mismatch");
  const objectUrl=URL.createObjectURL(blob);
  try{
    const img=new Image();
    img.src=objectUrl;
    await img.decode();
    if(img.naturalWidth!==size||img.naturalHeight!==size)throw Error("Unexpected decoded dimensions");
    return img;
  }finally{URL.revokeObjectURL(objectUrl);}
}
async function loadPair(p){
  return Promise.all([decode(p.original.url,p.original.sha256,1024),decode(p.refined.url,p.refined.sha256,4096)]);
}
async function analyze(p,count){
  const images=await loadPair(p);
  const regions=await inspectImagePair(images,{count,cropFraction:S/4096});
  return regions.map(region=>({...region,editorial:{mobileDifference:mobileDifference(images,region)}}));
}
// Compare edge contrast after resizing both aligned crops to a mobile-size
// preview. This is a visibility proxy only, not visual appeal or semantics.
function mobileDifference(images,region){
  const n=240,c=document.createElement("canvas");c.width=n;c.height=n;
  const g=c.getContext("2d",{willReadFrequently:true});
  const luminance=img=>{
    const r=cropRect(region,img.naturalWidth);
    g.imageSmoothingEnabled=true;g.imageSmoothingQuality="high";
    g.drawImage(img,r.x,r.y,r.w,r.h,0,0,n,n);
    const rgba=g.getImageData(0,0,n,n).data;
    const y=new Float32Array(n*n);
    for(let i=0;i<y.length;i++)y[i]=.2126*rgba[i*4]+.7152*rgba[i*4+1]+.0722*rgba[i*4+2];
    return y;
  };
  const [a,b]=images.map(luminance);
  let difference=0;
  for(let y=1;y<n-1;y++)for(let x=1;x<n-1;x++){
    const i=y*n+x;
    const edge=v=>Math.hypot(v[i+1]-v[i-1],v[i+n]-v[i-n])/2;
    difference+=Math.min(25,Math.abs(edge(b)-edge(a)));
  }
  return difference/((n-2)**2);
}
async function prepare(items){
  pairs.clear();sceneCache=null;
  for(const p of items)pairs.set(p.model,await loadPair(p));
}
function text(value,x,y,size,color="#f7f7f7",weight=500,align="left"){
  ctx.font=weight+" "+size+"px system-ui, sans-serif";
  ctx.textAlign=align;ctx.textBaseline="alphabetic";
  ctx.fillStyle=color;ctx.fillText(value,x,y);
}
function chip(value,x,y,align="left"){
  ctx.font="600 25px system-ui, sans-serif";
  const width=ctx.measureText(value).width+36;
  const left=align==="right"?x-width:x;
  ctx.fillStyle="#101216dd";ctx.beginPath();ctx.roundRect(left,y,width,49,9);ctx.fill();
  text(value,left+18,y+33,25,"#fff",600);
}
// Mobile-first hierarchy: technique and viewing magnification are distinct;
// the two model names are primary, with their roles and sizes directly above/below.
function drawHeader(facts,localHardware){
  const right=X+S,mid=W/2,accent="#a8e8d8",muted="#b5bdc6";
  text(localHardware?"100% LOCAL AI · "+localHardware.toUpperCase():facts.method,X,32,25,localHardware?accent:muted,650);
  text(facts.upscaleLabel,X,84,55,"#fff",750);
  text("VIEW ZOOM",right,32,25,muted,650,"right");
  text(facts.zoomLabel,right,84,62,accent,750,"right");
  ctx.fillStyle="#343c43";ctx.fillRect(X,100,S,1);
  text("IMAGE GENERATOR",X,129,24,muted,650);
  text("SUPER-RESOLUTION MODEL",mid+38,129,24,muted,650);
  text(facts.generator,X,168,34,"#fff",700);
  text(facts.enhancer,mid+38,168,34,"#fff",700);
  text("→",mid,167,34,muted,600,"center");
  text(facts.sourceSize,X,202,26,muted,550);
  text(facts.outputSize,mid+38,202,26,muted,550);
}
function layer(img,region,viewport){
  const c=document.createElement("canvas");c.width=S;c.height=S;
  const g=c.getContext("2d",{alpha:false});
  // Equal display resampling policy for both images. No sharpening or grading.
  g.imageSmoothingEnabled=true;g.imageSmoothingQuality="high";
  const r=viewport?Object.fromEntries(Object.entries(viewport).map(([k,v])=>[k,v*img.naturalWidth])):cropRect(region,img.naturalWidth);
  g.drawImage(img,r.x,r.y,r.w,r.h,0,0,S,S);
  return c;
}
function draw(scene,frame,cover=false){
  const pair=pairs.get(scene.model);
  if(!pair)throw Error("Model pair not loaded");
  const state=frameState(scene,frame);
  if(cover){state.split=.5;state.viewport=undefined;state.showSlider=true;state.focusOpacity=0;state.phase="reveal";}
  const showSlider=state.showSlider!==false;
  const key=JSON.stringify([scene.model,scene.region?.x,scene.region?.y,scene.region?.zoom,state.viewport]);
  if(sceneCache?.key!==key)sceneCache={key,before:layer(pair[0],state.region,state.viewport),after:null};
  if(showSlider&&!sceneCache.after)sceneCache.after=layer(pair[1],state.region,state.viewport);
  ctx.fillStyle="#131619";ctx.fillRect(0,0,W,H);
  const facts=presentationFacts(scene,state);
  drawHeader(facts,scene.localHardware);
  ctx.drawImage(sceneCache.before,X,Y);
  if(showSlider){
  const cut=Math.min(S-2,Math.max(2,Math.round(S*state.split)));
  ctx.save();ctx.beginPath();ctx.rect(X+cut,Y,S-cut,S);ctx.clip();
  ctx.drawImage(sceneCache.after,X,Y);ctx.restore();
  ctx.fillStyle="#fff";ctx.fillRect(X+cut-2,Y,4,S);
  ctx.beginPath();ctx.arc(X+cut,Y+S/2,24,0,Math.PI*2);ctx.fill();
  ctx.strokeStyle="#30373d";ctx.lineWidth=3;ctx.beginPath();
  const cx=X+cut,cy=Y+S/2;
  ctx.moveTo(cx-7,cy-7);ctx.lineTo(cx-14,cy);ctx.lineTo(cx-7,cy+7);
  ctx.moveTo(cx+7,cy-7);ctx.lineTo(cx+14,cy);ctx.lineTo(cx+7,cy+7);ctx.stroke();
  chip("AFTER · AI upscaled",X+S-18,Y+18,"right");
  }else if(state.focusOpacity>0){
    // ROI locator is drawn only during orientation and fades during push-in.
    const r=cropRect(scene.region,1),v=state.viewport;
    ctx.save();ctx.beginPath();ctx.rect(X,Y,S,S);ctx.clip();
    ctx.globalAlpha=state.focusOpacity;ctx.strokeStyle="#fff";ctx.lineWidth=3;
    ctx.strokeRect(X+(r.x-v.x)/v.w*S,Y+(r.y-v.y)/v.h*S,r.w/v.w*S,r.h/v.h*S);
    ctx.restore();
  }
  chip("BEFORE · Original",X+18,Y+18);
  if(scene.title!=="1024² → 4096²")text(scene.title,X,1241,38,"#fff",650);
  text(facts.phase,X,1285,29,"#b5bdc6",500);
  text("LOCAL AI · ON-DEVICE",X,1322,20,"#b5bdc6",600);
  // Canvas PNG is lossless before the final video encoder.
  return canvas.toDataURL("image/png").split(",")[1];
}
// Compare the same normalized ROI against a conventional 4K control.
async function review(p,count=2){
  const images=await loadPair(p);
  const control=await decode(p.control.url,p.control.sha256,4096);
  const regions=[];
  for(const zoom of REVIEW_ZOOMS){
    const ranked=await inspectImagePair(images,{count,cropFraction:1/zoom});
    for(const r of ranked){
      const region={...r,zoom};
      regions.push({...region,editorial:{mobileDifference:mobileDifference(images,region)}});
    }
  }
  const tile=340,step=tile+42,margin=18;
  const sheet=document.createElement("canvas");
  sheet.width=1080;sheet.height=100+step*regions.length;
  const g=sheet.getContext("2d",{alpha:false});
  g.fillStyle="#131619";g.fillRect(0,0,sheet.width,sheet.height);
  g.fillStyle="#fff";g.font="600 24px system-ui";
  g.fillText(p.promptId+" · "+MODEL_NAMES[p.model],margin,34);
  ["Original 1024²","Lanczos 4096²","Kandinsky 4096²"].forEach((label,i)=>g.fillText(label,margin+i*(tile+12),74));
  for(const [i,r] of regions.entries()){
    const top=100+i*step;
    g.fillStyle="#ddd";g.font="20px system-ui";
    g.fillText("ROI "+(i+1)+" · zoom "+r.zoom+"× · visibility proxy "+r.editorial.mobileDifference.toFixed(2),margin,top+22);
    for(const [j,img] of [images[0],control,images[1]].entries()){
      const crop=cropRect(r,img.naturalWidth);
      g.imageSmoothingEnabled=true;g.imageSmoothingQuality="high";
      g.drawImage(img,crop.x,crop.y,crop.w,crop.h,margin+j*(tile+12),top+32,tile,tile);
    }
  }
  return {regions,png:sheet.toDataURL("image/png").split(",")[1]};
}
// Same canvas, typography and palette as the comparison scenes.
function drawEvidence(e){
  const accent="#a8e8d8",muted="#b5bdc6",white="#fff";
  ctx.fillStyle="#131619";ctx.fillRect(0,0,W,H);
  const line=y=>{ctx.fillStyle="#343c43";ctx.fillRect(X,y,S,2);};
  text("100% LOCAL AI / EXPERIMENT RESULTS",X,76,30,accent,650);
  text("4K images. Zero cloud.",X,164,68,white,750);
  line(208);
  text("HARDWARE",X,262,27,muted,650);
  text(e.computer,X,327,56,white,750);
  text(e.memoryGiB+" GB unified memory",X,382,35,muted,500);
  text("OUTPUT RESOLUTION",X+S,262,27,muted,650,"right");
  text("16.78 MP",X+S,327,64,accent,750,"right");
  text("4096 × 4096",X+S,382,35,muted,500,"right");
  line(428);
  text("MEDIAN STAGE LATENCY",X,486,28,muted,650);
  text("IMAGE GENERATION",X,551,26,muted,650);
  text("AI SUPER-RESOLUTION",X+S/2+24,551,26,muted,650);
  text(timeLabel(e.generationSeconds),X,633,68,white,750);
  text(timeLabel(e.srSeconds),X+S/2+24,633,68,white,750);
  text("FLUX / Qwen · 1024²",X,686,29,muted,550);
  text("Kandinsky ImageSR 2.0",X+S/2+24,686,29,muted,550);
  line(738);
  text("MEDIAN COMBINED STAGE TIME / IMAGE",X,806,29,muted,650);
  text(timeLabel(e.combinedSeconds),X,944,128,accent,750);
  text("No paid API calls",X,1037,38,white,650);
  text(e.samples+" source images · "+e.samples+" AI-upscaled outputs",X,1112,31,muted,550);
  text("External model switching excluded.",X,1183,28,muted,500);
  text("Installed memory, not measured peak usage.",X,1224,28,muted,500);
  text("LOCAL AI · ON-DEVICE",X,1310,23,accent,650);
  return canvas.toDataURL("image/png").split(",")[1];
}
window.presentation={analyze,prepare,draw,review,drawEvidence};
