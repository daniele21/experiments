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
  if(s.id==="verdict")return start+Math.min(s.localFrame,Math.ceil(last*.18));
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
function drawCase(ctx,s,doc){
  text(ctx,"REDACTGUARD  /  LOCAL AI  ·  "+CATEGORY[doc.profile],56,40,27,C.mint,700);
  fit(ctx,TOPICS[doc.id.split("-")[0]]??"Contextual privacy",56,89,968,58,C.white,700);
  text(ctx,doc.kind==="private"?"Protect sensitive information":"Preserve public information",56,165,33,C.muted);
  const panel=(y,h,kicker,parts,reveal,source)=>{
    rect(ctx,56,y,968,h,C.paper,16);
    fit(ctx,kicker,80,y+16,920,29,C.note,700);
    drawDocument(ctx,doc,parts,80,y+59,920,reveal,source);
  };
  panel(218,218,doc.kind==="private"?"INPUT · SENSITIVE TEXT IN YELLOW":"INPUT · NO SENSITIVE DATA EXPECTED",doc.gold,0,true);
  const shown=doc.displayed.map(id=>doc.variants.find(v=>v.model===id));
  for(const [i,v] of shown.entries()){
    const y=460+i*280;
    panel(y,218,(NAME[v.model]??v.model)+(doc.bestModels.includes(v.model)?" · BEST ON THIS CASE":""),v.parts,s.reveal,false);
    text(ctx,v.missed+" exposed chars",56,y+229,32,v.missed?C.red:C.mint,700);
    text(ctx,v.extra+" extra masked chars",1024,y+229,32,v.extra?C.amber:C.mint,700,"right");
  }
  const best=shown[1];
  const clean=best.missed===0&&best.extra===0;
  const verdict=doc.bestModels.length===COMPARE.length?"All four variants tied on character errors":
    doc.bestModels.length>1?doc.bestModels.length+" variants tied for best on this case":
    (NAME[best.model]??best.model)+" · best on this case";
  fit(ctx,verdict,56,1030,968,39,clean?C.mint:C.white,700);
  text(ctx,clean?(doc.kind==="private"?"All sensitive characters covered; no extra masking.":"Public text retained; no unnecessary masking."):"Case ranking: least exposure, then extra masking.",56,1082,29,C.muted);
  text(ctx,"Black: protected · Red: exposed · Amber: unnecessary masking",56,1140,27,C.muted);
  text(ctx,"Actual model masks · synthetic "+doc.id,56,1181,25,C.muted);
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
