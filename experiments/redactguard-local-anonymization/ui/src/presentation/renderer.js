import {FORMAT,frameState,formatPercent,SCENES} from "./model.js";
import {evidence} from "./evidence.js";

const C={bg:"#131619",panel:"#20272d",line:"#39434d",white:"#f8fafc",muted:"#b9c5d0",mint:"#a8e8d8",red:"#fca5a5",amber:"#fcd34d",paper:"#f8fafc",ink:"#15243b",note:"#516079",mask:"#142342"};
const label={"nemotron-nano-4b":"Nemotron 4B · Q4_K_M","nemotron-nano-4b-q8":"Nemotron 4B · Q8_0","qwen3.5-4b-q4km":"Qwen 3.5 4B · Q4_K_M","qwen3.5-9b-q4km":"Qwen 3.5 9B · Q4_K_M"};
function rect(ctx,x,y,w,h,fill,r=0,stroke=null){ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fillStyle=fill;ctx.fill();if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=2;ctx.stroke();}}
function text(ctx,s,x,y,size=36,color=C.white,weight=500,align="left"){
  ctx.font=weight+" "+size+"px Arial, sans-serif";ctx.textAlign=align;ctx.textBaseline="top";ctx.fillStyle=color;ctx.fillText(s,x,y);
}
function line(ctx,y,x=56,w=968){rect(ctx,x,y,w,2,C.line);}
function lines(ctx,arr,x,y,size=36,color=C.white,weight=500,gap=1.23){arr.forEach((s,i)=>text(ctx,s,x,y+i*size*gap,size,color,weight));}
function card(ctx,y,h,kicker){rect(ctx,56,y,968,h,C.paper,20);text(ctx,kicker,86,y+28,25,C.note,700);rect(ctx,86,y+69,908,2,"#d4dce6");}
function marked(ctx,word,x,y,{kind="target",reveal=1,size=43}={}){
  ctx.font="600 "+size+"px Arial, sans-serif";const w=ctx.measureText(word).width;
  if(kind==="target"){rect(ctx,x-4,y-4,w+8,size+12,"#fde7a5",5);}
  if(kind==="miss"){rect(ctx,x-4,y-4,w+8,size+12,"#fecaca",5);}
  if(kind==="extra"){rect(ctx,x-4,y-4,w+8,size+12,"#fde7a5",5);}
  text(ctx,word,x,y,size,kind==="miss"?"#991b1b":C.ink,600);
  if(kind==="protected"||kind==="extra"){
    const width=(w+8)*reveal;
    if(width>0)rect(ctx,x-4,y-4,width,size+12,kind==="extra"?"#93621a":C.mask,5);
  }
  return w;
}
function footer(ctx,s){
  line(ctx,1236);text(ctx,"REDACTGUARD  /  LOCAL AI BENCHMARK",56,1260,24,C.muted,700);
  text(ctx,String(s.index+1).padStart(2,"0")+" / 04",1024,1260,24,C.muted,700,"right");
}
function header(ctx,s,kicker,title){
  text(ctx,kicker,56,48,27,C.mint,700);lines(ctx,title,56,100,60,C.white,700,1.08);line(ctx,250);
}
function chip(ctx,x,y,word,color=C.mint){text(ctx,word,x,y,29,color,700);}
function context(ctx,s){
  header(ctx,s,"01 · SEMANTIC PRIVACY",["Same information.","Different meaning."]);
  card(ctx,290,344,"PRIVATE CONTEXT · PATIENT RECORD");
  text(ctx,"Patient: Mario Example",86,393,43,C.ink,500);
  text(ctx,"Diagnosis:",86,461,39,C.note,500);
  marked(ctx,"Type 2 diabetes",86,511,{kind:"target",size:49});
  // Stable text geometry; animated emphasis is a real frame-controlled overlay.
  ctx.save();ctx.globalAlpha=s.focus;ctx.strokeStyle="#b45309";ctx.lineWidth=4;ctx.strokeRect(78,501,384,68);ctx.restore();
  chip(ctx,86,583,"PROTECT · private health information","#0f766e");
  card(ctx,662,344,"PUBLIC CONTEXT · EDUCATIONAL TEXT");
  marked(ctx,"Type 2 diabetes",86,766,{kind:"target",size:49});
  text(ctx,"is a chronic metabolic disease.",86,839,41,C.ink,500);
  chip(ctx,86,956,"PRESERVE · general medical knowledge","#0f766e");
  text(ctx,"The context changes the decision.",56,1062,43,C.white,700);
  text(ctx,"Fictional teaching example · not model output",56,1131,28,C.muted,500);
}
function reveal(ctx,s){
  header(ctx,s,"02 · EXPECTED REDACTION",["Protect the person.","Preserve the knowledge."]);
  card(ctx,294,720,"SYNTHETIC CLINICAL RECORD");
  const rows=[["PATIENT","Mario Example"],["DIAGNOSIS","Type 2 diabetes"],["TREATMENT","Metformin"]];
  rows.forEach(([key,value],i)=>{
    const y=400+i*174;text(ctx,key,86,y,28,C.note,700);
    marked(ctx,value,86,y+42,{kind:"protected",reveal:s.reveal[i],size:54});
  });
  text(ctx,"Clinical follow-up is recommended.",86,946,35,C.ink,500);
  text(ctx,s.t<.18?"ORIGINAL":"EXPECTED PROTECTION",56,1061,34,C.mint,700);
  rect(ctx,56,1120,968,9,C.line,4);rect(ctx,56,1120,968*Math.max(.01,(s.reveal[0]+s.reveal[1]+s.reveal[2])/3),9,C.mint,4);
  text(ctx,"Illustration of the task · no inference timed",56,1161,28,C.muted);
}
function compare(ctx,s){
  header(ctx,s,"03 · ERROR TYPES",["What did the","model miss?"]);
  const panel=(y,kicker,kind,note,color)=>{
    card(ctx,y,310,kicker);
    text(ctx,"Patient:",86,y+107,35,C.note);marked(ctx,"Mario Example",276,y+102,{kind:"protected",size:40});
    text(ctx,"Diagnosis:",86,y+170,35,C.note);marked(ctx,"Type 2 diabetes",276,y+165,{kind:kind==="miss"?"miss":"protected",size:40});
    text(ctx,"Follow-up recommended.",86,y+234,37,C.ink);
    if(kind==="extra")marked(ctx,"Follow-up recommended.",86,y+234,{kind:"extra",size:37});
    chip(ctx,86,y+330,note,color);
  };
  panel(285,"ILLUSTRATIVE OUTPUT A","miss","MISSED · sensitive diagnosis remains",C.red);
  ctx.save();ctx.globalAlpha=s.compare;panel(714,"ILLUSTRATIVE OUTPUT B","extra","OVER-REDACTED · useful text removed",C.amber);ctx.restore();
  if(s.compare>.95)text(ctx,"Two possible errors · not measured predictions",56,1127,28,C.muted);
  else text(ctx,"Illustrative output · not a measured prediction",56,1127,28,C.muted);
}
function measured(ctx,s){
  header(ctx,s,"04 · MEASURED EVIDENCE",["Privacy has","trade-offs."]);
  text(ctx,evidence.cases+" hard cases  ·  "+evidence.rows.length+" local variants",56,278,34,C.muted,600);
  text(ctx,"System character leakage",56,339,40,C.white,700);
  text(ctx,"Lower is better · common 0–100% scale",56,393,28,C.muted);
  const rows=[...evidence.rows].sort((a,b)=>b.leakage-a.leakage);
  rows.forEach((r,i)=>{
    const y=466+i*125;
    text(ctx,label[r.model]??r.model,56,y,34,C.white,600);
    text(ctx,formatPercent(r.leakage),1024,y-3,42,r.leakage===0?C.mint:C.white,700,"right");
    rect(ctx,56,y+57,968,17,C.line,8);
    if(r.leakage>0)rect(ctx,56,y+57,968*r.leakage*s.bars,17,"#e8a779",8);
    else if(s.bars>.99){ctx.beginPath();ctx.arc(57,y+65,8,0,Math.PI*2);ctx.fillStyle=C.mint;ctx.fill();}
  });
  const low=rows.at(-1),precise=[...rows].sort((a,b)=>b.precision-a.precision)[0];
  ctx.save();ctx.globalAlpha=s.conclusion;
  rect(ctx,56,990,968,177,C.panel,16);
  text(ctx,formatPercent(low.leakage)+" observed leakage",80,1013,43,C.mint,700);
  text(ctx,"But "+formatPercent(low.precision)+" precision for Qwen 9B.",80,1071,33,C.white,500);
  text(ctx,"Highest precision: "+formatPercent(precise.precision)+" · Nemotron Q8",80,1120,28,C.muted);
  ctx.restore();
  text(ctx,"13 Oct 2026 · same run · synthetic, unadjudicated set",56,1191,24,C.muted);
}
const drawScene={context,reveal,compare,evidence:measured};
export function drawFrame(canvas,frame){
  if(canvas.width!==FORMAT.width||canvas.height!==FORMAT.height)throw Error("Wrong presentation canvas size");
  const s=frameState(frame),ctx=canvas.getContext("2d");
  ctx.save();ctx.globalAlpha=1;ctx.clearRect(0,0,FORMAT.width,FORMAT.height);
  rect(ctx,0,0,FORMAT.width,FORMAT.height,C.bg);drawScene[s.id](ctx,s);footer(ctx,s);ctx.restore();
  return s;
}
