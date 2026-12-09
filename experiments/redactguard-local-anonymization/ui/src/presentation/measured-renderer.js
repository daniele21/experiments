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
const C={bg:"#131619",paper:"#f8fafc",ink:"#15243b",note:"#52617e",white:"#fff",muted:"#bac7d0",mint:"#a8e8d8",red:"#fca5a5",amber:"#fcd34d",line:"#36424b"};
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
// Keep one representative hero in ties, but expose every joint leader.
export function casePresentation(doc){
  const ranked=[...doc.variants].sort((a,b)=>a.missed-b.missed||a.extra-b.extra||a.model.localeCompare(b.model));
  const hero=ranked[0];
  const ties=ranked.filter(v=>v.missed===hero.missed&&v.extra===hero.extra).map(v=>v.model);
  return {hero,ties,others:ranked.slice(1)};
}
function drawCase(ctx,s,doc){
  const {hero,ties,others}=casePresentation(doc);
  const ready=s.reveal>=1;
  text(ctx,"REDACTGUARD  /  LOCAL AI  ·  "+CATEGORY[doc.profile],56,40,27,C.mint,700);
  fit(ctx,TOPICS[doc.id.split("-")[0]]??"Contextual privacy",56,89,968,58,C.white,700);
  text(ctx,doc.kind==="private"?"Protect sensitive information":"Preserve public information",56,165,33,C.muted);
  rect(ctx,56,218,968,217,C.paper,16);
  fit(ctx,doc.kind==="private"?"INPUT · SENSITIVE TEXT IN YELLOW":"INPUT · NO SENSITIVE DATA EXPECTED",80,234,920,29,C.note,700);
  drawDocument(ctx,doc,doc.gold,80,277,920,0,true);

  // The hero model is the only full-size output. Keep the final score hidden
  // until its mask animation finishes so an unmasked frame cannot claim safety.
  rect(ctx,56,458,968,397,"#203b39",18);
  text(ctx,ties.length>1?"JOINT BEST RESULT · "+ties.length+" OF "+COMPARE.length+" MODELS":"BEST RESULT ON THIS CASE",80,480,26,C.mint,700);
  fit(ctx,NAME[hero.model]??hero.model,80,518,920,48,C.white,700);
  rect(ctx,80,581,920,177,C.paper,12);
  drawDocument(ctx,doc,hero.parts,100,596,880,s.reveal,false);
  if(ready){
    text(ctx,hero.missed+" exposed chars",80,778,35,hero.missed?C.red:C.mint,700);
    text(ctx,hero.extra+" extra masked chars",1000,778,35,hero.extra?C.amber:C.mint,700,"right");
    fit(ctx,hero.missed===0&&hero.extra===0?
      (doc.kind==="private"?"Sensitive text covered; useful text retained.":"Public text retained without unnecessary masking."):
      hero.missed===0?"No observed exposure; some extra text masked.":"Sensitive text still exposed; review required.",80,822,920,25,C.white,500);
  }else{
    text(ctx,"Revealing the recorded model mask…",80,790,32,C.muted,600);
  }

  text(ctx,"OTHER TESTED MODELS",56,884,27,C.muted,700);
  text(ctx,"EXPOSED",781,884,25,C.muted,700,"right");
  text(ctx,"EXTRA MASKED",1024,884,25,C.muted,700,"right");
  others.forEach((v,i)=>{
    const y=922+i*65;
    rect(ctx,56,y,968,56,ties.includes(v.model)?"#203b39":"#20272d",8);
    fit(ctx,(NAME[v.model]??v.model)+(ties.includes(v.model)?" · TIED":""),74,y+12,570,31,C.white,600);
    text(ctx,String(v.missed),781,y+10,33,v.missed?C.red:C.mint,700,"right");
    text(ctx,String(v.extra),1004,y+10,33,v.extra?C.amber:C.mint,700,"right");
  });
  fit(ctx,"Characters · rank by least exposure, then least extra masking",56,1125,968,27,C.muted);
  fit(ctx,"Black: protected · Red: exposed · Amber: unnecessary masking",56,1162,968,26,C.muted);
  text(ctx,"Selected synthetic case · "+doc.id,56,1197,24,C.muted);
}
function drawVerdict(ctx,s){
  text(ctx,"REDACTGUARD  /  DECISION GUIDE",56,40,28,C.mint,700);
  text(ctx,"Choose the model by",56,88,60,C.white,700);
  text(ctx,"the cost of errors.",56,155,60,C.white,700);
  text(ctx,evidence.cases+" hard cases · "+evidence.rows.length+" variants · same local run",56,241,30,C.muted,600);
  const low=[...evidence.rows].sort((a,b)=>a.leakage-b.leakage||b.recall-a.recall)[0];
  const precise=[...evidence.rows].sort((a,b)=>b.precision-a.precision)[0];

  rect(ctx,56,300,968,251,"#203b39",18);
  text(ctx,"01  /  WHEN EXPOSURE IS THE MAIN RISK",80,321,28,C.mint,700);
  text(ctx,NAME[low.model],80,362,49,C.white,700);
  text(ctx,formatPercent(low.leakage)+" observed leakage",80,424,40,C.mint,700);
  text(ctx,formatPercent(low.recall)+" system recall",1000,432,33,C.mint,700,"right");
  text(ctx,formatPercent(low.precision)+" precision · Review unnecessary redactions.",80,495,31,C.white,500);

  rect(ctx,56,569,968,251,"#202d42",18);
  text(ctx,"02  /  WHEN FALSE DETECTIONS ARE COSTLY",80,590,28,"#b7ccff",700);
  text(ctx,NAME[precise.model],80,631,49,C.white,700);
  text(ctx,formatPercent(precise.precision)+" precision",80,693,40,"#b7ccff",700);
  text(ctx,formatPercent(precise.leakage)+" leakage",1000,701,33,C.red,700,"right");
  text(ctx,"Review missed sensitive data before release.",80,764,31,C.white,500);

  text(ctx,"SUPPORTING EVIDENCE",56,851,25,C.muted,700);
  text(ctx,"LEAKAGE ↓",780,851,25,C.muted,700,"right");
  text(ctx,"PRECISION ↑",1024,851,25,C.muted,700,"right");
  [...evidence.rows].sort((a,b)=>a.leakage-b.leakage).forEach((r,i)=>{
    const y=888+i*56;
    rect(ctx,56,y,968,48,"#20272d",8);
    text(ctx,NAME[r.model],74,y+8,29,C.white,600);
    text(ctx,formatPercent(r.leakage),780,y+6,32,r.model===low.model?C.mint:C.white,700,"right");
    text(ctx,formatPercent(r.precision),1004,y+6,32,r.model===precise.model?"#b7ccff":C.white,700,"right");
  });
  text(ctx,"Pick for the risk. Validate on your own documents.",56,1132,34,C.white,700);
  fit(ctx,"Synthetic benchmark · 13 Oct 2026 · not independently adjudicated",56,1190,968,25,C.muted);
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
  text(ctx,"ON-DEVICE · KORGIS · MODEL BENCHMARK",56,1261,24,C.muted,700);
  text(ctx,String(s.index+1).padStart(2,"0")+" / "+String(MEASURED_SCENES.length).padStart(2,"0"),1024,1261,24,C.muted,700,"right");
  ctx.restore();return s;
}
