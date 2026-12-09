import {inspectImagePair} from "./demo-roi.js";
import {FORMAT,MODEL_NAMES,REVIEW_ZOOMS,frameState,cropRect} from "./presentation-model.js";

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
  text("LOCAL AI  /  SUPER-RESOLUTION",X,62,24,"#b5bdc6",650);
  text("1024² → 4096²",X,142,66,"#fff",750);
  text(MODEL_NAMES[scene.model]+" + Kandinsky",X,190,29,"#c6cdd5",500);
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
  chip("Kandinsky · 4096²",X+S-18,Y+18,"right");
  }else if(state.focusOpacity>0){
    // ROI locator is drawn only during orientation and fades during push-in.
    const r=cropRect(scene.region,1),v=state.viewport;
    ctx.save();ctx.beginPath();ctx.rect(X,Y,S,S);ctx.clip();
    ctx.globalAlpha=state.focusOpacity;ctx.strokeStyle="#fff";ctx.lineWidth=3;
    ctx.strokeRect(X+(r.x-v.x)/v.w*S,Y+(r.y-v.y)/v.h*S,r.w/v.w*S,r.h/v.h*S);
    ctx.restore();
  }
  chip("Original · 1024²",X+18,Y+18);
  if(scene.title!=="1024² → 4096²")text(scene.title,X,1241,34,"#fff",650);
  const zoom=state.viewport?1/state.viewport.w:scene.region?.zoom;
  const footer=!showSlider?(state.phase==="orient"?"Full image · Locate the detail":`Zoom ${zoom.toFixed(1)}× · Original image`):scene.region?.zoom?`Zoom ${scene.region.zoom}× · Same crop, matched scale`:scene.region?"Same region. Matched scale.":"16× output pixel count";
  text(footer,X,1285,27,"#b5bdc6",500);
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
window.presentation={analyze,prepare,draw,review};
