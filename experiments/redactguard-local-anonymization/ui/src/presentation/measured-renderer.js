// Fast evidence-first film. The same renderer drives studio and export.
import {FORMAT,ease,formatPercent} from "./model.js";
import {evidence} from "./evidence.js";
import {COMPARE,CASE_SLOTS,validSelection} from "./measured-evidence.js";

export const MEASURED_SCENES=Object.freeze([
  ...CASE_SLOTS.map((slot,i)=>({id:"case-"+(i+1),title:slot.label,seconds:4})),
  {id:"verdict",title:"Measured verdict",seconds:5},
]);
export const measuredTotalFrames=MEASURED_SCENES.reduce((n,s)=>n+s.seconds*FORMAT.fps,0);
export const measuredSceneStart=i=>MEASURED_SCENES.slice(0,i).reduce((n,s)=>n+s.seconds*FORMAT.fps,0);
export function measuredFrameState(n){
  if(!Number.isInteger(n)||n<0||n>=measuredTotalFrames)throw Error("Frame outside measured timeline");
  let index=0;
  while(n>=measuredSceneStart(index+1))index++;
  const frames=MEASURED_SCENES[index].seconds*FORMAT.fps,localFrame=n-measuredSceneStart(index),t=localFrame/(frames-1);
  return {id:MEASURED_SCENES[index].id,index,localFrame,frames,t,reveal:ease((t-.05)/.22),bars:ease(t/.18)};
}
export function measuredVisualFrame(n){
  const s=measuredFrameState(n),start=measuredSceneStart(s.index),last=s.frames-1;
  if(s.id==="verdict")return start;
  return start+(s.localFrame<=Math.floor(last*.05)?0:Math.min(s.localFrame,Math.ceil(last*.27)));
}
const C={bg:"#131619",paper:"#f8fafc",ink:"#15243b",note:"#52617e",white:"#f8fafc",muted:"#aab6c2",mint:"#a8e8d8",red:"#fca5a5",amber:"#fcd34d",line:"#39434d",blue:"#b7ccff"};
const NAME={"nemotron-nano-4b":"Nemotron 4B Q4","nemotron-nano-4b-q8":"Nemotron 4B Q8","qwen3.5-4b-q4km":"Qwen 3.5 4B Q4","qwen3.5-9b-q4km":"Qwen 3.5 9B Q4"};
const CATEGORY={healthcare:"HEALTHCARE",financial:"FINANCE",legal:"LEGAL",general:"PERSONAL DATA"};
const TOPICS={hc01:"Diagnoses",hc02:"Prescribed treatments",hc03:"Lab results",hc04:"Patient measurements",hc05:"Lifestyle information",hc06:"Medical record IDs",fc01:"Bank account details",fc02:"Tax identifiers",fc03:"Invoice references",fc06:"Customer profiles",lc01:"Legal case identifiers",lc02:"Addresses in legal records",lc04:"Hearing dates",gc01:"Names and email addresses",gc02:"Personal addresses",gc03:"Personal event dates",gc06:"Demographic information"};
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
  const size=42,lineHeight=56;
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
// Keep one representative hero in ties, but expose every joint leader.
export function casePresentation(doc){
  const ranked=[...doc.variants].sort((a,b)=>a.missed-b.missed||a.extra-b.extra||a.model.localeCompare(b.model));
  const hero=ranked[0];
  const ties=ranked.filter(v=>v.missed===hero.missed&&v.extra===hero.extra).map(v=>v.model);
  return {hero,ties,others:ranked.slice(1)};
}
// Minimal Research: only the documents have a surface. Everything else
// is editorial typography on one background, with a shared left edge.
function rule(ctx,y){rect(ctx,56,y,968,2,C.line);}
function arrow(ctx,y){
  ctx.save();ctx.strokeStyle=C.mint;ctx.lineWidth=3;ctx.lineCap="round";ctx.lineJoin="round";
  ctx.beginPath();ctx.moveTo(540,y);ctx.lineTo(540,y+28);ctx.moveTo(529,y+17);ctx.lineTo(540,y+28);ctx.lineTo(551,y+17);ctx.stroke();ctx.restore();
}
function drawCase(ctx,s,doc){
  const {hero,ties,others}=casePresentation(doc);
  const ready=s.reveal>=1;
  text(ctx,"REDACTGUARD / LOCAL AI",56,42,26,C.mint,700);
  text(ctx,CATEGORY[doc.profile],1024,42,26,C.muted,600,"right");
  fit(ctx,TOPICS[doc.id.split("-")[0]]??"Contextual privacy",56,99,968,65,C.white,700);
  text(ctx,doc.kind==="private"?"Protect sensitive information":"Preserve public information",56,180,34,C.muted);

  text(ctx,"01  ORIGINAL INPUT",56,251,26,C.muted,600);
  rect(ctx,56,291,968,198,C.paper,10);
  drawDocument(ctx,doc,doc.gold,80,311,920,0,true);

  arrow(ctx,508);
  text(ctx,ties.length>1?"02  JOINT BEST RESULT":"02  BEST OBSERVED RESULT",56,558,26,C.mint,700);
  fit(ctx,NAME[hero.model]??hero.model,56,597,968,47,C.white,700);
  if(ties.length>1)text(ctx,ties.length+" of "+COMPARE.length+" tied",1024,607,28,C.muted,500,"right");
  rect(ctx,56,660,968,198,C.paper,10);
  drawDocument(ctx,doc,hero.parts,80,680,920,s.reveal,false);

  // The text positions never change, and no success count is shown before
  // the recorded mask is completely revealed.
  if(ready){
    text(ctx,String(hero.missed),56,878,80,hero.missed?C.red:C.mint,700);
    text(ctx,String(hero.extra),552,878,80,hero.extra?C.amber:C.white,700);
  }else{
    text(ctx,"—",56,878,80,C.muted,500);
    text(ctx,"—",552,878,80,C.muted,500);
  }
  text(ctx,"Sensitive chars exposed",56,966,29,C.muted,500);
  text(ctx,"Extra chars masked",552,966,29,C.muted,500);
  rule(ctx,1016);
  text(ctx,"OTHER MODELS",56,1034,24,C.muted,700);
  text(ctx,"EXPOSED / EXTRA",1024,1034,24,C.muted,600,"right");
  others.forEach((v,i)=>{
    const y=1070+i*40;
    fit(ctx,(NAME[v.model]??v.model)+(ties.includes(v.model)?" · tied":""),56,y,650,28,C.muted,500);
    text(ctx,String(v.missed),911,y,29,v.missed?C.red:C.mint,600,"right");
    text(ctx,"/",935,y,27,C.muted,500,"center");
    text(ctx,String(v.extra),1024,y,29,v.extra?C.amber:C.muted,600,"right");
  });
  // Only surface the colour key when the corresponding error is visible.
  const key=doc.kind==="private"?["Yellow: sensitive","Black: protected"]:["Public text: preserve"];
  if(hero.missed)key.push("Red: exposed");
  if(hero.extra)key.push("Amber: extra");
  fit(ctx,key.join("  ·  "),56,1197,968,26,C.muted);
}
function drawVerdict(ctx,s){
  text(ctx,"REDACTGUARD / RESEARCH FINDINGS",56,42,26,C.mint,700);
  text(ctx,"Two priorities.",56,99,72,C.white,700);
  text(ctx,"Two choices.",56,179,72,C.white,700);
  text(ctx,evidence.cases+" hard cases · "+evidence.rows.length+" local model variants",56,279,32,C.muted,500);
  rule(ctx,340);
  const low=[...evidence.rows].sort((a,b)=>a.leakage-b.leakage||b.recall-a.recall)[0];
  const precise=[...evidence.rows].sort((a,b)=>b.precision-a.precision)[0];

  text(ctx,"01  /  MINIMIZE SENSITIVE DATA EXPOSURE",56,371,27,C.mint,700);
  text(ctx,NAME[low.model],56,420,48,C.white,700);
  text(ctx,formatPercent(low.leakage),56,489,116,C.mint,700);
  text(ctx,"Observed leakage",56,624,35,C.white,600);
  text(ctx,"Trade-off: "+formatPercent(low.precision)+" precision",56,676,32,C.muted);
  rule(ctx,742);

  text(ctx,"02  /  MINIMIZE FALSE DETECTIONS",56,773,27,C.blue,700);
  text(ctx,NAME[precise.model],56,822,48,C.white,700);
  text(ctx,formatPercent(precise.precision),56,891,116,C.blue,700);
  text(ctx,"Precision",56,1026,35,C.white,600);
  text(ctx,"Trade-off: "+formatPercent(precise.leakage)+" observed leakage",56,1078,32,C.muted);
  rule(ctx,1144);
  text(ctx,"Choose based on your risk.",56,1168,37,C.white,700);
}
export function drawMeasuredFrame(canvas,n,bundle,selected=bundle.selected){
  if(canvas.width!==FORMAT.width||canvas.height!==FORMAT.height||!validSelection(bundle.cases,selected))throw Error("Invalid measured presentation configuration");
  const s=measuredFrameState(n),ctx=canvas.getContext("2d");
  ctx.save();ctx.globalAlpha=1;ctx.clearRect(0,0,1080,1350);rect(ctx,0,0,1080,1350,C.bg);
  if(s.id==="verdict")drawVerdict(ctx,s);
  else{
    const doc=bundle.cases.find(c=>c.id===selected[s.index]);
    if(!doc||doc.variants.map(v=>v.model).join()!==COMPARE.join()||doc.displayed.length!==2)throw Error("Unknown measured case");
    drawCase(ctx,s,doc);
  }
  rect(ctx,56,1235,968,2,C.line);
  text(ctx,s.id==="verdict"?"SYNTHETIC BENCHMARK · VALIDATE BEFORE DEPLOYMENT":"ON-DEVICE · SELECTED SYNTHETIC CASE",56,1261,24,C.muted,600);
  text(ctx,String(s.index+1).padStart(2,"0")+" / "+String(MEASURED_SCENES.length).padStart(2,"0"),1024,1261,24,C.muted,700,"right");
  ctx.restore();return s;
}
