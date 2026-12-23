// Fast evidence-first film. The same renderer drives studio and export.
import {FORMAT,ease,formatPercent} from "./model.js";
import {evidence} from "./evidence.js";
import {COMPARE,CASE_SLOTS,validSelection} from "./measured-evidence.js";

export const MEASURED_SCENES=Object.freeze([
  ...CASE_SLOTS.map((slot,i)=>({id:"case-"+(i+1),title:slot.label,seconds:4})),
  {id:"domains",title:"Performance by domain",seconds:5},
  {id:"verdict",title:"Model decision guide",seconds:5},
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
  if(s.id==="verdict"||s.id==="domains")return start;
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
function drawDocument(ctx,doc,parts,x,y,width,reveal){
  const {lines,size}=layout(ctx,doc.text,parts,x,y,width);
  for(const chars of lines){
    const groups=[];
    for(const c of chars){
      if(groups.at(-1)?.kind===c.kind)groups.at(-1).chars.push(c);
      else groups.push({kind:c.kind,chars:[c]});
    }
    for(const g of groups){
      const first=g.chars[0],last=g.chars.at(-1),w=last.x+last.w-first.x;
      // Diagnostic view: animate the recorded mask BEHIND the original
      // glyphs. This is intentionally readable synthetic evidence, not
      // a safe-to-share anonymized document.
      if(g.kind==="protected"||g.kind==="missed")rect(ctx,first.x-1,first.y-2,w+2,size+9,g.kind==="missed"&&reveal>=1?"#fecaca":"#fde7a5",3);
      if(g.kind==="protected"||g.kind==="extra"){
        rect(ctx,first.x-1,first.y-2,(w+2)*reveal,size+9,g.kind==="extra"?"#fcdca0":"#b9ead9",3);
        rect(ctx,first.x-1,first.y+size+4,(w+2)*reveal,3,g.kind==="extra"?"#93621a":"#147d65",1);
      }
      for(const c of g.chars)text(ctx,c.ch,c.x,c.y,size,g.kind==="missed"&&reveal>=1?"#991b1b":C.ink,500);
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
// One document, one visual transformation, one plain-language verdict.
export function outcome(v){
  if(v.missed===0&&v.extra===0)return {label:"Exact mask coverage",color:C.mint};
  if(v.missed>0&&v.extra>0)return {label:v.missed+" exposed · "+v.extra+" extra masked",color:C.red};
  if(v.missed>0)return {label:v.missed+" sensitive chars exposed",color:C.red};
  return {label:v.extra+" extra chars masked",color:C.amber};
}
function drawCase(ctx,s,doc){
  const {hero,ties,others}=casePresentation(doc);
  const ready=s.reveal>=1;
  text(ctx,"REDACTGUARD / LOCAL AI",56,42,26,C.mint,700);
  text(ctx,CATEGORY[doc.profile],1024,42,26,C.muted,600,"right");
  fit(ctx,TOPICS[doc.id.split("-")[0]]??"Contextual privacy",56,101,968,66,C.white,700);
  text(ctx,doc.kind==="private"?"Protect sensitive information":"Preserve public information",56,188,34,C.muted);
  text(ctx,"MEASURED SYNTHETIC CASE",56,260,27,C.mint,700);
  text(ctx,ready?"Model detection overlay":"Original test input",1024,260,27,C.muted,500,"right");
  rect(ctx,56,310,968,230,C.paper,10);
  drawDocument(ctx,doc,hero.parts,80,345,920,s.reveal);
  const categories=ready?hero.detectedTypes:doc.expectedTypes;
  text(ctx,ready?"PII TYPES RETURNED BY MODEL":"EXPECTED PII TYPES",56,558,24,C.muted,700);
  fit(ctx,categories.length?categories.join(" · "):"None",56,590,968,31,ready?(hero.unmatchedTypes?C.amber:C.mint):C.white,600);
  if(ready&&hero.unmatchedTypes){
    fit(ctx,"Type / span mismatch · expected: "+(doc.expectedTypes.join(" · ")||"none"),56,625,968,27,C.amber);
  }
    text(ctx,ties.length>1?"JOINT BEST MASK COVERAGE":"BEST MASK COVERAGE",56,672,27,C.mint,700);
  if(ties.length>1)text(ctx,ties.length+" of "+COMPARE.length+" tied",1024,672,27,C.muted,500,"right");
  fit(ctx,NAME[hero.model]??hero.model,56,711,968,48,C.white,700);
  if(ready){
    const first=doc.kind==="public"?"No sensitive text expected":hero.missed===0?"All sensitive text selected":hero.missed+" sensitive chars exposed";
    const second=hero.extra===0?"No unnecessary selection":hero.extra+" extra chars selected";
    text(ctx,doc.kind==="public"?"·":hero.missed===0?"✓":"!",56,773,32,doc.kind==="public"?C.muted:hero.missed?C.red:C.mint,700);
    fit(ctx,first,103,773,921,35,doc.kind==="public"?C.muted:hero.missed?C.red:C.mint,600);
    text(ctx,hero.extra===0?"✓":"!",56,816,32,hero.extra?C.amber:C.mint,700);
    fit(ctx,second,103,816,921,35,hero.extra?C.amber:C.mint,600);
  }else{
    text(ctx,"Revealing recorded detections…",56,791,34,C.muted,500);
  }
  rule(ctx,886);
  text(ctx,"OTHER TESTED MODELS",56,909,26,C.muted,700);
  others.forEach((v,i)=>{
    const y=955+i*75;
    fit(ctx,(NAME[v.model]??v.model)+(ties.includes(v.model)?" · tied":""),56,y,510,30,C.white,500);
    const o=outcome(v);
    fit(ctx,o.label,1024,y,454,29,o.color,600,"right");
    if(i<2)rect(ctx,56,y+49,968,1,C.line);
  });
  fit(ctx,"Green: selected · Red: missed · Amber: extra",56,1197,968,26,C.muted);
}
const SHORT={"nemotron-nano-4b":["Nemotron","4B Q4"],"nemotron-nano-4b-q8":["Nemotron","4B Q8"],"qwen3.5-4b-q4km":["Qwen 3.5","4B Q4"],"qwen3.5-9b-q4km":["Qwen 3.5","9B Q4"]};
function drawDomains(ctx,bundle){
  text(ctx,"REDACTGUARD / MEASURED RESULTS",56,42,26,C.mint,700);
  text(ctx,"Performance by domain",56,101,63,C.white,700);
  text(ctx,"Cases with exact character coverage",56,187,39,C.white,600);
  text(ctx,"No exposed PII characters or extra masked text",56,242,30,C.muted);
  const domains=bundle.domains;
  const total=domains.reduce((n,d)=>n+d.verified,0),expected=domains.reduce((n,d)=>n+d.expected,0);
  text(ctx,total+" of "+expected+" cases verified across all four models",56,303,29,C.muted);
  const xs=[396,594,792,990],models=COMPARE;
  models.forEach((m,i)=>{
    const name=SHORT[m];
    text(ctx,name[0],xs[i],384,27,C.muted,600,"right");
    text(ctx,name[1],xs[i],419,30,C.white,700,"right");
  });
  rule(ctx,465);
  domains.forEach((d,i)=>{
    const y=497+i*152;
    const best=Math.max(...d.rows.map(r=>r.clean));
    const label={healthcare:"Healthcare",financial:"Finance",legal:"Legal",general:"Personal data"}[d.profile];
    fit(ctx,label,56,y,172,36,C.white,700);
    text(ctx,d.verified+"/"+d.expected+" verified",56,y+49,26,C.muted);
    d.rows.forEach((r,j)=>{
      const leader=d.verified>0&&r.clean===best;
      if(leader)rect(ctx,xs[j]-155,y-9,173,104,"#203b39",10);
      text(ctx,d.verified?String(r.clean)+"/"+d.verified:"—",xs[j],y+8,43,leader?C.mint:C.white,700,"right");
      if(d.verified)rect(ctx,xs[j]-136,y+74,136*r.clean/d.verified,5,leader?C.mint:C.muted,2);
    });
    rect(ctx,56,y+119,968,1,C.line);
  });
  text(ctx,"Higher is better · green marks the domain leaders",56,1131,29,C.mint,600);
  text(ctx,"Character coverage, not PII type accuracy.",56,1183,27,C.muted);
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
  text(ctx,formatPercent(low.recall),56,489,116,C.mint,700);
  text(ctx,"System PII recall",56,624,35,C.white,600);
  text(ctx,formatPercent(low.leakage)+" observed leakage · "+formatPercent(low.precision)+" precision",56,676,32,C.muted);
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
  else if(s.id==="domains")drawDomains(ctx,bundle);
  else{
    const doc=bundle.cases.find(c=>c.id===selected[s.index]);
    if(!doc||doc.variants.map(v=>v.model).join()!==COMPARE.join()||doc.displayed.length!==2)throw Error("Unknown measured case");
    drawCase(ctx,s,doc);
  }
  rect(ctx,56,1235,968,2,C.line);
  text(ctx,s.id==="verdict"?"SYNTHETIC BENCHMARK · VALIDATE BEFORE DEPLOYMENT":s.id==="domains"?"SAME RUN · SYNTHETIC HARD CASES":"RECORDED DETECTIONS · READABLE SYNTHETIC PREVIEW",56,1261,24,C.muted,600);
  text(ctx,String(s.index+1).padStart(2,"0")+" / "+String(MEASURED_SCENES.length).padStart(2,"0"),1024,1261,24,C.muted,700,"right");
  ctx.restore();return s;
}
