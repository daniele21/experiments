import {inspectImagePair} from "./demo-roi.js";
import {FORMAT,MODEL_NAMES,frameState,cropRect} from "./presentation-model.js";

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
  return inspectImagePair(images,{count,cropFraction:S/4096});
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
function layer(img,region){
  const c=document.createElement("canvas");c.width=S;c.height=S;
  const g=c.getContext("2d",{alpha:false});
  // Equal display resampling policy for both images. No sharpening or grading.
  g.imageSmoothingEnabled=true;g.imageSmoothingQuality="high";
  const r=cropRect(region,img.naturalWidth);
  g.drawImage(img,r.x,r.y,r.w,r.h,0,0,S,S);
  return c;
}
function draw(scene,frame){
  const pair=pairs.get(scene.model);
  if(!pair)throw Error("Model pair not loaded");
  const state=frameState(scene,frame);
  const key=JSON.stringify([scene.model,scene.region?.x,scene.region?.y]);
  if(sceneCache?.key!==key)sceneCache={key,before:layer(pair[0],state.region),after:layer(pair[1],state.region)};
  ctx.fillStyle="#131619";ctx.fillRect(0,0,W,H);
  text("LOCAL AI  /  IMAGE EXPERIMENT",X,62,24,"#b5bdc6",650);
  text("1024² → 4096²",X,142,66,"#fff",750);
  text(MODEL_NAMES[scene.model]+" + Kandinsky",X,190,29,"#c6cdd5",500);
  ctx.drawImage(sceneCache.before,X,Y);
  const cut=Math.round(S*state.split);
  ctx.save();ctx.beginPath();ctx.rect(X+cut,Y,S-cut,S);ctx.clip();
  ctx.drawImage(sceneCache.after,X,Y);ctx.restore();
  ctx.fillStyle="#fff";ctx.fillRect(X+cut-2,Y,4,S);
  ctx.beginPath();ctx.arc(X+cut,Y+S/2,24,0,Math.PI*2);ctx.fill();
  ctx.strokeStyle="#30373d";ctx.lineWidth=3;ctx.beginPath();
  const cx=X+cut,cy=Y+S/2;
  ctx.moveTo(cx-7,cy-7);ctx.lineTo(cx-14,cy);ctx.lineTo(cx-7,cy+7);
  ctx.moveTo(cx+7,cy-7);ctx.lineTo(cx+14,cy);ctx.lineTo(cx+7,cy+7);ctx.stroke();
  chip("Original",X+18,Y+18);
  chip("Kandinsky ×4",X+S-18,Y+18,"right");
  text(scene.title,X,1241,34,"#fff",650);
  text(scene.region?"Same region. Matched scale.":"16× output pixel count",X,1285,27,"#b5bdc6",500);
  // Canvas PNG is lossless before the final video encoder.
  return canvas.toDataURL("image/png").split(",")[1];
}
window.presentation={analyze,prepare,draw};
