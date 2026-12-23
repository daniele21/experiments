import {FORMAT,ease} from "./model.js";
import {CASE_PLAN,MODEL_NAMES} from "./research-evidence.js";
export const RESEARCH_SCENES=Object.freeze([
  {id:"scope",title:"Research scope",seconds:3},
  ...CASE_PLAN.map((c,i)=>({id:"case-"+(i+1),title:c.title,seconds:4})),
  {id:"matrix",title:"Model capability map",seconds:6},
  {id:"documents",title:"Document model choice",seconds:5},
  {id:"clinical",title:"Clinical limits",seconds:5},
]);
export const researchSceneStart=i=>RESEARCH_SCENES.slice(0,i).reduce((n,s)=>n+s.seconds*FORMAT.fps,0);
export const researchTotalFrames=researchSceneStart(RESEARCH_SCENES.length);
export function researchFrameState(n){
  if(!Number.isInteger(n)||n<0||n>=researchTotalFrames)throw Error("Invalid research frame");
  const index=RESEARCH_SCENES.findIndex((_,i)=>n<researchSceneStart(i+1));
  const localFrame=n-researchSceneStart(index),frames=RESEARCH_SCENES[index].seconds*FORMAT.fps;
  const t=localFrame/(frames-1);
  return {index,id:RESEARCH_SCENES[index].id,reveal:ease((t-.05)/.20),localFrame,frames};
}
export function researchVisualFrame(n){
  const s=researchFrameState(n),start=researchSceneStart(s.index);
  if(!s.id.startsWith("case-"))return start;
  return start+(s.localFrame<=Math.floor((s.frames-1)*.05)?0:Math.min(s.localFrame,Math.ceil((s.frames-1)*.25)));
}
const C={bg:"#131619",paper:"#f8fafc",ink:"#15243b",white:"#f8fafc",muted:"#aab6c2",mint:"#a8e8d8",red:"#fca5a5",amber:"#fcd34d",line:"#39434d",blue:"#b7ccff"};
const pct=v=>v==null?"—":(v*100).toFixed(1)+"%";
const group=(b,f)=>b.groups.find(g=>g.family===f);
const row=(g,m)=>g.rows.find(r=>r.model===m);
function box(ctx,x,y,w,h,color,r=0){if(w<=0||h<=0)return;ctx.beginPath();ctx.roundRect(x,y,w,h,Math.min(r,w/2,h/2));ctx.fillStyle=color;ctx.fill();}
function text(ctx,s,x,y,size=32,color=C.white,weight=500,align="left",max=968){
  ctx.font=weight+" "+size+"px Arial,sans-serif";
  const adjusted=Math.min(size,Math.floor(size*max/Math.max(1,ctx.measureText(s).width)));
  if(adjusted<20)throw Error("Research text exceeds layout: "+s);
  ctx.font=weight+" "+adjusted+"px Arial,sans-serif";ctx.textAlign=align;ctx.textBaseline="top";ctx.fillStyle=color;ctx.fillText(s,x,y);
}
function rule(ctx,y){box(ctx,56,y,968,2,C.line);}
function head(ctx,kicker,title,subtitle){text(ctx,"REDACTGUARD / "+kicker,56,40,26,C.mint,700);text(ctx,title,56,100,65,C.white,700);text(ctx,subtitle,56,187,32,C.muted);}
function document(ctx,doc,v,reveal){
  const flags=Array(doc.text.length).fill("plain");
  for(const p of v.parts)for(let i=p.start;i<p.end;i++)flags[i]=p.kind;
  ctx.font="500 43px Arial,sans-serif";
  let x=82,y=345;
  const lines=[];
  for(const match of doc.text.matchAll(/\S+|\s+/g)){
    const chars=[...match[0]],widths=chars.map(ch=>ctx.measureText(ch).width);
    if(x>82&&x+widths.reduce((a,b)=>a+b,0)>998&&!/^\s+$/.test(match[0])){x=82;y+=58;}
    let offset=match.index;
    for(let i=0;i<chars.length;i++){
      const ch=chars[i],w=widths[i],kind=flags[offset];offset+=ch.length;
      if(x+w>998){x=82;y+=58;}
      if(x===82&&/^\s$/.test(ch))continue;
      lines.push({x,y,ch,w,kind});x+=w;
    }
  }
  if(y>519)throw Error("Research document exceeds four-line layout");
  const groups=[];
  for(const p of lines){
    const g=groups.at(-1);
    if(g&&g.y===p.y&&g.kind===p.kind){g.chars.push(p);g.w=p.x+p.w-g.x;}
    else groups.push({x:p.x,y:p.y,w:p.w,kind:p.kind,chars:[p]});
  }
  for(const g of groups){
    if(g.kind==="protected"||g.kind==="missed")box(ctx,g.x,g.y-1,g.w,49,g.kind==="missed"&&reveal>=1?"#fecaca":"#fde7a5",2);
    if(g.kind==="protected"||g.kind==="extra")box(ctx,g.x,g.y-1,g.w*reveal,49,g.kind==="extra"?"#fcdca0":"#b9ead9",2);
    for(const p of g.chars)text(ctx,p.ch,p.x,p.y,43,C.ink,500);
  }
}
function outcome(v){
  if(v.missed===0&&v.extra===0&&v.unmatchedTypes===0)return ["Exact detection",C.mint];
  const parts=[];
  if(v.missed)parts.push(v.missed+" missed chars");
  if(v.extra)parts.push(v.extra+" extra chars");
  if(v.unmatchedTypes)parts.push(v.unmatchedTypes+" unmatched spans");
  return [parts.join(" · "),v.missed?C.red:C.amber];
}
function drawCase(ctx,s,d){
  const hero=d.variants[0],ready=s.reveal>=1;
  const tied=d.variants.filter(v=>v.missed===hero.missed&&v.extra===hero.extra&&v.unmatchedTypes===hero.unmatchedTypes);
  head(ctx,"MEASURED SYNTHETIC CASE",d.title,groupLabel(d.family)+" · "+(d.kind==="public"?"Preserve public information":"Recognize sensitive information"));
  text(ctx,ready?"RECORDED MODEL DETECTIONS":"ORIGINAL TEST INPUT",56,260,26,C.mint,700);
  box(ctx,56,310,968,270,C.paper,10);
  document(ctx,d,hero,s.reveal);
  text(ctx,ready?"PII TYPES RETURNED":"EXPECTED PII TYPES",56,601,25,C.muted,700);
  text(ctx,(ready?hero.detectedTypes:d.expectedTypes).join(" · ")||"None",56,636,32,C.mint,600);
  rule(ctx,692);
  text(ctx,tied.length>1?"JOINT BEST OBSERVED RESULT":"BEST OBSERVED RESULT",56,715,26,C.mint,700);
  text(ctx,MODEL_NAMES[hero.model],56,751,51,C.white,700);
  const [label,color]=outcome(hero);
  text(ctx,ready?label:"Revealing actual detections…",56,818,35,ready?color:C.muted,600);
  text(ctx,"OTHER TESTED MODELS",56,884,24,C.muted,700);
  d.variants.slice(1).forEach((v,i)=>{
    const y=922+i*53,[label,color]=outcome(v);
    text(ctx,MODEL_NAMES[v.model],56,y,29,C.white,500,"left",400);
    text(ctx,label,1024,y,27,color,600,"right",540);
    if(i<d.variants.length-2)box(ctx,56,y+42,968,1,C.line);
  });
  text(ctx,"Rank: least missed, extra, then unmatched typed spans",56,1197,25,C.muted);
}
const groupLabel=f=>({healthcare:"Healthcare",ambiguous:"Ambiguous PII",challenge:"Hard Cases"})[f]??f;
function scope(ctx,b){
  head(ctx,"LOCAL AI RESEARCH","Privacy is contextual.","Which local model works for which workload?");
  const stats=[[b.models.length,"local model variants"],[b.groups.length,"selected benchmarks"],[b.inputs,"test inputs in selected cohorts"],[b.annotations.toLocaleString("en-US"),"reference annotations"]];
  stats.forEach(([n,l],i)=>{const y=300+i*222;text(ctx,String(n),56,y,94,i===0?C.mint:C.white,700);text(ctx,l,56,y+112,37,C.muted);rule(ctx,y+184);});
}
function matrix(ctx,b){
  head(ctx,"MODEL CAPABILITY MAP","Performance by workload","System recall · reference entities detected (%)");
  const xs=b.models.map((_,i)=>304+i*(720/b.models.length)),w=720/b.models.length-7;
  b.models.forEach((m,i)=>{
    const name=MODEL_NAMES[m].split(" ");
    text(ctx,name[0],xs[i]+w/2,280,25,C.muted,700,"center",w);
    text(ctx,name.slice(1).join(" "),xs[i]+w/2,313,24,C.white,700,"center",w);
  });
  b.groups.forEach((g,i)=>{
    const y=375+i*105, best=Math.max(...g.rows.map(r=>r.metrics.system_pii_recall));
    text(ctx,g.label,56,y+9,30,C.white,600,"left",230);
    text(ctx,"n = "+g.cases,56,y+48,25,C.muted);
    b.models.forEach((m,j)=>{
      const v=row(g,m)?.metrics.system_pii_recall,leader=v===best;
      box(ctx,xs[j],y,w,78,v==null?"#20272d":leader?"#245c50":v>=.8?"#28443f":v>=.5?"#303b42":"#41312e",7);
      text(ctx,pct(v).replace("%",""),xs[j]+w/2,y+22,32,leader?C.mint:C.white,700,"center",w-8);
    });
  });
  text(ctx,"Includes failed inferences · — = not evaluated in cohort",56,1137,27,C.muted);
  text(ctx,"Matched inputs; different run dates and builds",56,1182,27,C.muted);
}
function documents(ctx,b){
  const g=group(b,"realistic"),a=row(g,"qwen3.5-4b-q4km"),z=row(g,"qwen3.5-9b-q4km");
  if(!a||!z)throw Error("Missing document comparison");
  head(ctx,"DOCUMENT WORKLOAD","Smaller can be better.",g.cases+" realistic documents · "+g.gold+" reference annotations");
  [a,z].forEach((r,i)=>{
    const y=310+i*345,m=r.metrics;
    text(ctx,MODEL_NAMES[r.model],56,y,49,C.white,700);
    text(ctx,pct(m.system_pii_recall),56,y+74,100,i===0?C.mint:C.blue,700);
    text(ctx,"System recall",56,y+184,32,C.muted);
    text(ctx,m.latency_p50_ms==null?"—":(m.latency_p50_ms/1000).toFixed(2)+" s median",1024,y+95,38,C.white,600,"right",420);
    text(ctx,pct(m.precision)+" precision",1024,y+153,31,C.muted,500,"right",420);
    box(ctx,56,y+243,968,13,C.line,6);box(ctx,56,y+243,968*m.system_pii_recall,13,i===0?C.mint:C.blue,6);rule(ctx,y+291);
  });
  text(ctx,"Validate smaller models on your actual documents.",56,1040,37,C.white,700);
  text(ctx,"Quality-run median latency · not a controlled speed test",56,1110,27,C.muted);
  text(ctx,"Other models in the full matrix · no universal winner",56,1160,27,C.muted);
}
function clinical(ctx,b){
  const groups=["e3c","asq","spaccc"].map(f=>group(b,f));
  head(ctx,"CLINICAL WORKLOADS","The task changes everything.","Qwen 9B Q4 · system recall");
  groups.forEach((g,i)=>{
    const r=row(g,"qwen3.5-9b-q4km"),y=300+i*230;
    const label=["E3C · injected identifiers","ASQ-PHI","SPACCC · clinical entities"][i];
    text(ctx,label,56,y,40,C.white,700);
    text(ctx,g.cases+" inputs · "+g.gold+" reference annotations",56,y+52,28,C.muted);
    text(ctx,pct(r?.metrics.system_pii_recall),1024,y+94,61,i===2?C.amber:C.mint,700,"right");
    box(ctx,56,y+174,968,12,C.line,6);if(r)box(ctx,56,y+174,968*r.metrics.system_pii_recall,12,i===2?C.amber:C.mint,6);
  });
  rule(ctx,1010);
  text(ctx,"Validate by workload, not just model size.",56,1040,43,C.white,700);
  const sp=groups[2],none=sp.rows.every(r=>r.metrics.system_zero_leak_document_rate===0);
  text(ctx,none?"SPACCC: no model achieved a leak-free document.":"Clinical entity detection requires separate validation.",56,1120,32,C.amber,600);
  text(ctx,"Different annotations and tasks · not a language effect",56,1180,27,C.muted);
}
export function drawResearchFrame(canvas,n,b){
  if(canvas.width!==FORMAT.width||canvas.height!==FORMAT.height||b?.version!==1||b.cases.length!==CASE_PLAN.length)throw Error("Invalid research presentation");
  const s=researchFrameState(n),ctx=canvas.getContext("2d");
  ctx.save();ctx.globalAlpha=1;box(ctx,0,0,1080,1350,C.bg);
  if(s.id==="scope")scope(ctx,b);
  else if(s.id==="matrix")matrix(ctx,b);
  else if(s.id==="documents")documents(ctx,b);
  else if(s.id==="clinical")clinical(ctx,b);
  else drawCase(ctx,s,b.cases[s.index-1]);
  rule(ctx,1235);
  text(ctx,s.id.startsWith("case-")?"READABLE SYNTHETIC PREVIEW · ACTUAL PREDICTIONS":"LOCAL RESEARCH · VALIDATE BEFORE DEPLOYMENT",56,1261,23,C.muted,600);
  text(ctx,String(s.index+1).padStart(2,"0")+" / "+String(RESEARCH_SCENES.length).padStart(2,"0"),1024,1261,23,C.muted,700,"right");
  ctx.restore();return s;
}
