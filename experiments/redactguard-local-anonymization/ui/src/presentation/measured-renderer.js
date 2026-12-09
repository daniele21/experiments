// Fast evidence-first film. The same renderer drives studio and export.
import {FORMAT,ease,formatPercent} from "./model.js";
import {evidence} from "./evidence.js";
import {COMPARE} from "./measured-evidence.js";

export const MEASURED_SCENES=Object.freeze([
  {id:"case-1",title:"Real case 1",seconds:5},
  {id:"case-2",title:"Real case 2",seconds:5},
  {id:"case-3",title:"Real case 3",seconds:5},
  {id:"verdict",title:"Measured verdict",seconds:5},
]);
export const measuredTotalFrames=500;
export function measuredFrameState(n){
  if(!Number.isInteger(n)||n<0||n>=measuredTotalFrames)throw Error("Frame outside measured timeline");
  const index=Math.floor(n/125),localFrame=n%125,t=localFrame/124;
  return {id:MEASURED_SCENES[index].id,index,localFrame,frames:125,t,reveal:ease((t-.10)/.22),bars:ease(t/.18)};
}
// Static holds encode the same PNG repeatedly instead of recapturing 1080×1350.
export function measuredVisualFrame(n){
  const s=measuredFrameState(n),start=s.index*125;
  if(s.index===3)return start+Math.min(s.localFrame,Math.ceil(124*.18));
  return start+(s.localFrame<=Math.floor(124*.10)?0:Math.min(s.localFrame,Math.ceil(124*.32)));
}
const C={bg:"#131619",paper:"#f8fafc",ink:"#15243b",note:"#52617e",white:"#fff",muted:"#bac7d0",mint:"#a8e8d8",red:"#fca5a5",amber:"#fcd34d",line:"#36424b"};
const NAME={"nemotron-nano-4b":"Nemotron 4B Q4","nemotron-nano-4b-q8":"Nemotron 4B Q8","qwen3.5-4b-q4km":"Qwen 3.5 4B Q4","qwen3.5-9b-q4km":"Qwen 3.5 9B Q4"};
const CATEGORY={healthcare:"Medical information",financial:"Financial information",legal:"Legal information",general:"Personal information"};
function rect(ctx,x,y,w,h,fill,r=0){if(w<=0||h<=0)return;ctx.beginPath();ctx.roundRect(x,y,w,h,Math.min(r,w/2,h/2));ctx.fillStyle=fill;ctx.fill();}
function text(ctx,s,x,y,size=36,color=C.white,weight=500,align="left"){
  ctx.font=weight+" "+size+"px Arial, sans-serif";ctx.textAlign=align;ctx.textBaseline="top";ctx.fillStyle=color;ctx.fillText(s,x,y);
}
function fit(ctx,s,x,y,max,size,color,weight=500,align="left"){
  ctx.font=weight+" "+size+"px Arial, sans-serif";
  const adjusted=Math.min(size,Math.floor(size*max/Math.max(1,ctx.measureText(s).width)));
  if(adjusted<25)throw Error("Text too long for presentation");
  text(ctx,s,x,y,adjusted,color,weight,align);
}
function layout(ctx,value,parts,x,y,width){
  const size=40,lineHeight=54;
  ctx.font="500 "+size+"px Arial, sans-serif";ctx.fontKerning="none";
  const kindAt=Array(value.length).fill("plain");
  for(const p of parts)for(let i=p.start;i<p.end;i++)kindAt[i]=p.kind;
  let xx=x,yy=y;const lines=[];
  let line=[];
  const flush=()=>{if(line.length)lines.push(line);line=[];};
  for(const word of value.matchAll(/\S+|\s+/g)){
    const chars=[...word[0]];
    const widths=chars.map(ch=>ctx.measureText(ch).width);
    const wordWidth=widths.reduce((a,b)=>a+b,0);
    if(xx>x&&xx+wordWidth>x+width&&!/^\s+$/.test(word[0])){flush();xx=x;yy+=lineHeight;}
    for(let i=0;i<chars.length;i++){
      const ch=chars[i],w=widths[i];
      if(xx+w>x+width){flush();xx=x;yy+=lineHeight;}
      if(xx===x&&/^\s$/.test(ch))continue;
      line.push({ch,x:xx,y:yy,w,kind:kindAt[word.index+i]});xx+=w;
    }
  }
  flush();
  if(lines.length>3)throw Error("Synthetic case too long for three-line document");
  return {lines,size};
}
function drawDocument(ctx,doc,parts,x,y,width,reveal,source=false){
  const {lines,size}=layout(ctx,doc.text,parts,x,y,width);
  for(const chars of lines){
    const groups=[];
    for(const c of chars){
      if(groups.at(-1)?.kind===c.kind)groups.at(-1).chars.push(c);
      else groups.push({kind:c.kind,chars:[c]});
    }
    for(const g of groups){
      const first=g.chars[0],last=g.chars.at(-1),w=last.x+last.w-first.x;
      if(g.kind==="missed")rect(ctx,first.x-1,first.y-2,w+2,size+9,source?"#fde7a5":"#fecaca",3);
      for(const c of g.chars)text(ctx,c.ch,c.x,c.y,size,g.kind==="missed"&&!source?"#991b1b":C.ink,500);
      if(g.kind==="protected"||g.kind==="extra")rect(ctx,first.x-1,first.y-2,(w+2)*reveal,size+9,g.kind==="extra"?"#93621a":"#142342",3);
    }
  }
}
function drawCase(ctx,s,doc){
  text(ctx,"REDACTGUARD  /  LOCAL AI",56,42,29,C.mint,700);
  fit(ctx,CATEGORY[doc.profile]??"Sensitive information",56,91,968,56,C.white,700);
  text(ctx,doc.gold.some(p=>p.kind==="missed")?"Private record · identify sensitive content":"Public context · keep non-sensitive content",56,168,32,C.muted);
  const panel=(y,h,kicker,parts,reveal,source)=>{
    rect(ctx,56,y,968,h,C.paper,16);
    fit(ctx,kicker,80,y+19,920,29,C.note,700);
    drawDocument(ctx,doc,parts,80,y+64,920,reveal,source);
  };
  panel(230,216,"01  ORIGINAL · EXPECTED SENSITIVE TEXT",doc.gold,0,true);
  for(const [i,v] of doc.variants.entries()){
    const y=476+i*306;
    panel(y,216,(NAME[v.model]??v.model)+(i===0?" · PRECISION LEADER":" · PRIVACY-FIRST"),v.parts,s.reveal,false);
    // Keep both models visible and reveal both in sync for a fair comparison.
    const msg=v.missed===0?"0 exposed chars":v.missed+" exposed chars";
    const extra=v.extra===0?"0 extra masked chars":v.extra+" extra masked chars";
    text(ctx,msg,56,y+231,32,v.missed?C.red:C.mint,700);
    text(ctx,extra,1024,y+231,32,v.extra?C.amber:C.mint,700,"right");
  }
  text(ctx,"Black = protected   Red = exposed   Amber = over-redacted",56,1100,28,C.muted);
  text(ctx,"Actual model masks · selected synthetic case "+doc.id,56,1155,27,C.muted);
}
function drawVerdict(ctx,s){
  text(ctx,"REDACTGUARD  /  MEASURED EVIDENCE",56,42,29,C.mint,700);
  text(ctx,"Which local model",56,95,58,C.white,700);
  text(ctx,"protects data better?",56,158,58,C.white,700);
  text(ctx,"46 hard cases · 4 variants · same evaluation run",56,241,30,C.muted,600);
  const low=[...evidence.rows].sort((a,b)=>a.leakage-b.leakage||b.recall-a.recall)[0];
  const precise=[...evidence.rows].sort((a,b)=>b.precision-a.precision)[0];
  rect(ctx,56,309,968,190,"#203b39",18);
  text(ctx,"PRIVACY-FIRST · LOWEST OBSERVED LEAKAGE",80,329,25,C.mint,700);
  text(ctx,NAME[low.model],80,370,48,C.white,700);
  text(ctx,formatPercent(low.leakage)+" leakage   /   "+formatPercent(low.recall)+" system recall",80,431,34,C.mint,700);
  text(ctx,"MODEL",56,541,25,C.muted,700);
  text(ctx,"LEAKAGE ↓",730,541,25,C.muted,700,"right");
  text(ctx,"PRECISION ↑",1024,541,25,C.muted,700,"right");
  [...evidence.rows].sort((a,b)=>a.leakage-b.leakage).forEach((r,i)=>{
    const y=586+i*106;
    rect(ctx,56,y-7,968,96,i===0?"#203b39":"#20272d",10);
    text(ctx,NAME[r.model],76,y+8,33,C.white,600);
    text(ctx,formatPercent(r.leakage),730,y+3,39,r.model===low.model?C.mint:C.white,700,"right");
    text(ctx,formatPercent(r.precision),1004,y+3,39,r.model===precise.model?C.mint:C.white,700,"right");
    rect(ctx,529,y+62,200,7,C.line,3);
    rect(ctx,529,y+62,200*r.leakage*s.bars,7,"#e8a779",3);
    rect(ctx,804,y+62,200,7,C.line,3);
    rect(ctx,804,y+62,200*r.precision*s.bars,7,"#a8e8d8",3);
  });
  text(ctx,"PRECISION LEADER",56,1030,25,C.mint,700);
  text(ctx,NAME[precise.model]+" · "+formatPercent(precise.precision),56,1067,43,C.white,700);
  text(ctx,"No universal winner: privacy vs unnecessary masking.",56,1130,31,C.muted);
  text(ctx,"Synthetic benchmark · 13 Oct 2026 · not independently adjudicated",56,1180,25,C.muted);
}
export function drawMeasuredFrame(canvas,n,bundle,selected=bundle.selected){
  if(canvas.width!==FORMAT.width||canvas.height!==FORMAT.height||selected.length!==3||new Set(selected).size!==3)throw Error("Invalid measured presentation configuration");
  const s=measuredFrameState(n),ctx=canvas.getContext("2d");
  ctx.save();ctx.globalAlpha=1;ctx.clearRect(0,0,1080,1350);rect(ctx,0,0,1080,1350,C.bg);
  if(s.index===3)drawVerdict(ctx,s);
  else{
    const doc=bundle.cases.find(c=>c.id===selected[s.index]);
    if(!doc||doc.variants.map(v=>v.model).join()!==COMPARE.join())throw Error("Unknown measured case");
    drawCase(ctx,s,doc);
  }
  rect(ctx,56,1235,968,2,C.line);
  text(ctx,"ON-DEVICE · KORGIS · MODEL BENCHMARK",56,1261,24,C.muted,700);
  text(ctx,String(s.index+1).padStart(2,"0")+" / 04",1024,1261,24,C.muted,700,"right");
  ctx.restore();return s;
}
