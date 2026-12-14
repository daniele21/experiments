import {createHash} from "node:crypto";
import {familyPresentation,modelPresentation,hideOlderQwen} from "../../../experiments/model-capability-benchmark/dashboard/src/modelPresentation.ts";
import {recalculateFrontier,observedDominates} from "../../../experiments/model-capability-benchmark/dashboard/src/components/frontierSelection.ts";

import {convexHull,nearbyClusters} from "../../../experiments/model-capability-benchmark/dashboard/src/components/frontierFamilyLayout.ts";

const require=(ok,msg)=>{if(!ok)throw Error(msg);};
const finite=n=>typeof n==="number"&&Number.isFinite(n);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]));
const hash=s=>createHash("sha256").update(s).digest("hex");
const palette=["#b0c1dc","#64d5bf","#82aaff","#f5b97b"];
const secs=n=>(n/1000).toFixed(2)+" s";
const quality=n=>n.toFixed(1);
const signed=n=>(n>=0?"+":"")+n.toFixed(1);
export const WIDTH=1080,HEIGHT=1920,FPS=30;
export function buildStory(source,brief,sourceText=JSON.stringify(source)){
  require(source&&source.fixture!==true&&Array.isArray(source.frontier?.points),"Real overview.frontier.points required; fixture data rejected");
  require(brief?.version===1&&brief.template==="family-frontier-story"&&brief.format==="9:16","Unsupported family frontier brief");
  require(Array.isArray(brief.groups)&&brief.groups.length>=2&&brief.groups.length<=4,"Choose 2–4 families");
  require(new Set(brief.groups.map(g=>g.family)).size===brief.groups.length,"Duplicate families");
  const pool=hideOlderQwen(source.frontier.points.filter(p=>p.deployment==="local"),"latency_p50_ms");
  const groups=brief.groups.map((g,i)=>{
    require(typeof g.family==="string"&&Array.isArray(g.configurations)&&g.configurations.length>=1&&g.configurations.length<=5,"Invalid family selection");
    require(["scaling","effort","comparison"].includes(g.role),"Unknown family role");
    const rows=g.configurations.map(c=>{
      require(c&&typeof c.label==="string"&&c.label.length<=16&&c.label.length>0&&[c.key!=null,c.mode!=null,c.parameters_b!=null].filter(Boolean).length===1,"Specify one exact selector per configuration");
      const matches=pool.filter(p=>familyPresentation(p.family,p.model_key).id===g.family&&(
        c.key!=null?p.model_key===c.key:c.mode!=null?modelPresentation(p.model_key,p.family).mode===c.mode:p.parameters_b===c.parameters_b));
      require(matches.length===1,"Expected one measured configuration for "+g.family+" / "+c.label+", found "+matches.length+"; candidates: "+matches.map(p=>p.model_key+" ["+(p.quantization??"unknown quantization")+", "+p.model_signature+"]").join(", ")+"; use exact key if ambiguous");
      const p=matches[0];
      require(typeof p.model_signature==="string"&&p.model_signature.length>0&&finite(p.quality)&&p.quality>=0&&p.quality<=100&&finite(p.latency_p50_ms)&&p.latency_p50_ms>0,"Invalid quality/latency for "+p.model_key);
      const summary=source.decision?.model_summaries?.find(m=>m.model_signature===p.model_signature);
      return {...p,label:c.label,group:i,color:palette[i],familyName:familyPresentation(p.family,p.model_key).name,runtime:summary?.runtime_key??modelPresentation(p.model_key,p.family).runtime??null,runIds:summary?.current_run_ids??[],hardware:summary?.execution_environment?.cpu_model??null,qualityPolicy:summary?.quality_policy_id??null,observedCases:summary?.observed_case_count??null};
    });
    require(new Set(rows.map(p=>p.label)).size===rows.length,"Duplicate configuration labels");
    if(g.role==="comparison")require(rows.length===2,"Comparison needs reference and target");
    return {family:g.family,name:rows[0].familyName,role:g.role,color:palette[i],points:rows};
  });
  const selected=groups.flatMap(g=>g.points);
  require(new Set(selected.map(p=>p.model_signature)).size===selected.length,"Duplicate selected signature");
  require(selected.length<=16,"Select at most 16 configurations");
  require(selected.some(p=>p.quality>1),"Expected normalized 0–100 frontier quality, not fractional scores");
  const points=recalculateFrontier(selected);
  groups.forEach((g,i)=>g.points=points.filter(p=>p.group===i));
  const efficient=points.filter(p=>p.pareto_latency).sort((a,b)=>a.latency_p50_ms-b.latency_p50_ms||a.quality-b.quality||a.model_signature.localeCompare(b.model_signature));
  const unique=efficient.filter((p,i)=>!i||p.latency_p50_ms!==efficient[i-1].latency_p50_ms||p.quality!==efficient[i-1].quality);
  const claims=groups.map(g=>{
    const a=g.points[0],b=g.points.at(-1),best=[...g.points].sort((a,b)=>b.quality-a.quality||a.latency_p50_ms-b.latency_p50_ms)[0];
    if(g.role==="comparison")return {heading:"The cost of thinking",line:signed(b.quality-a.quality)+" quality pts",detail:(b.latency_p50_ms/a.latency_p50_ms).toFixed(2)+"× P50 response time",reference:a.model_key,target:b.model_key,ratio:b.latency_p50_ms/a.latency_p50_ms,delta:b.quality-a.quality};
    if(g.role==="scaling")return {heading:"Size vs. quality",line:a.label+" → "+b.label,detail:signed(b.quality-a.quality)+" quality pts · "+secs(a.latency_p50_ms)+" → "+secs(b.latency_p50_ms)};
    return {heading:"Effort vs. quality",line:best.label+" scores highest",detail:quality(best.quality)+" / 100 · "+secs(best.latency_p50_ms)+" P50",best:best.model_key};
  });
  let takeaway=null;
  if(brief.takeaway){
    const t=brief.takeaway,g=groups.find(g=>g.family===t.family),other=groups.find(g=>g.family===t.against);
    const p=g?.points.find(p=>p.label===t.label);
    require(p&&other&&g!==other,"Invalid takeaway reference");
    const count=other.points.filter(q=>observedDominates(p.latency_p50_ms,p.quality,q.latency_p50_ms,q.quality)).length;
    takeaway={point:p.model_signature,heading:p.familyName+" · "+p.label,line:count===other.points.length?"Faster or equal. Better or equal.":"Observed quality–latency trade-off",detail:count+" / "+other.points.length+" "+other.name+" configurations dominated",count,total:other.points.length,againstName:other.name};
    if(other.points.every(q=>p.latency_p50_ms<q.latency_p50_ms&&p.quality>q.quality))takeaway.line="Faster and higher quality";
  }
  const durations=[3,...groups.map(g=>g.role==="comparison"?7:5),7];
  const scenes=durations.map((seconds,i)=>({kind:i===0?"hook":i===durations.length-1?"frontier":"family",group:i-1,frames:seconds*FPS,seconds}));
  return {version:1,sourceSha256:hash(sourceText),resultView:source.result_view??"standard",groups,points,frontier:unique.map(p=>p.model_signature),claims,takeaway,scenes,totalFrames:scenes.reduce((n,s)=>n+s.frames,0),limitations:["Observed selected local configurations only; Pareto recomputed within this cohort.","Model, quantization, runtime, hardware and coverage may differ; no causal or statistical claim.","P50 is observed response latency, not time to first token."]};
}


const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
const text=(x,y,s,size=48,fill="#f4f7fc",weight=500,anchor="start")=>'<text x="'+x+'" y="'+y+'" font-size="'+size+'" fill="'+fill+'" font-weight="'+weight+'" text-anchor="'+anchor+'">'+esc(s)+'</text>';
const rect=(x,y,w,h,fill,rx=0)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+rx+'" fill="'+fill+'"/>';
const line=(x,y,x2,y2,stroke,extra="")=>'<path d="M'+x+' '+y+' L'+x2+' '+y2+'" fill="none" stroke="'+stroke+'" '+extra+'/>';
const fade=(a,s)=>'<g opacity="'+a+'">'+s+'</g>';
const fit=(x,y,s,size,color,weight=600,max=820,anchor="start")=>text(x,y,s,Math.min(size,Math.floor(max/Math.max(1,String(s).length*.58))),color,weight,anchor);
const WHITE="#f4f7fc", MUTED="#b6c8e3", BLUE="#8ab5ff", GRID="#344b6b";
const left=76,right=908;
// Visual grouping only: share the dashboard's complete-linkage and hull geometry.
// The wider mobile threshold preserves a compact scaling family without
// connecting far-apart configurations through empty chart space.
export function familyCloudLayer(story,projectX,projectY,plotWidth,frame,final,focus){
  let out='<defs><clipPath id="family-cloud-plot"><rect x="145" y="580" width="756" height="522"/></clipPath></defs><g clip-path="url(#family-cloud-plot)" data-family-clouds="true">';
  for(const g of story.groups){
    const members=g.points.map(point=>({point,x:projectX(point),y:projectY(point)}));
    if(members.length<2)continue;
    const clusters=nearbyClusters(members,plotWidth*.40);
    for(const cluster of clusters){
      const hull=convexHull(cluster);
      const focused=focus&&cluster.some(p=>p.point.model_signature===focus.model_signature);
      const opacity=final?(focused ? .22 : .13):.14+.035*smooth(frame/18);
      const color=g.color;
      let shape;
      if(hull.length===1){
        shape='<circle cx="'+hull[0].x+'" cy="'+hull[0].y+'" r="31" fill="'+color+'"/>';
      }else if(hull.length===2){
        shape='<polyline points="'+hull.map(p=>p.x+','+p.y).join(' ')+'" fill="none" stroke="'+color+'" stroke-width="58" stroke-linecap="round"/>';
      }else{
        shape='<polygon points="'+hull.map(p=>p.x+','+p.y).join(' ')+'" fill="'+color+'" stroke="'+color+'" stroke-width="56" stroke-linejoin="round"/>';
      }
      out+='<g data-family-cloud="'+esc(g.family)+'" data-cloud-members="'+cluster.length+'" opacity="'+opacity+'">'+shape+'</g>';
    }
  }
  return out+'</g>';
}
function chart(story,frame,final,focus){
  const maxSec=Math.max(...story.points.map(p=>p.latency_p50_ms))/1000;
  const step=Math.max(1,Math.ceil(maxSec/3)),xMax=step*3;
  const yMin=Math.min(25,Math.floor(Math.min(...story.points.map(p=>p.quality))/25)*25);
  const x=p=>156+p.latency_p50_ms/1000/xMax*718;
  const y=p=>1090-(p.quality-yMin)/(100-yMin)*480;
  let out=text(76,541,"Quality / 100",44,MUTED,600);
  for(let n=yMin;n<=100;n+=25){
    const yy=y({quality:n});
    out+=line(156,yy,874,yy,GRID,'stroke-width="2" stroke-opacity=".72"')+text(139,yy+13,n,37,MUTED,500,"end");
  }
  for(let i=0;i<=3;i++)out+=text(156+i*718/3,1144,i*step+"s",37,MUTED,500,"middle");
  out+=line(156,610,156,1090,GRID,'stroke-width="2"')+line(156,1090,874,1090,GRID,'stroke-width="2"');
  out+=text(76,1210,"← Faster",42,BLUE,700)+text(908,1210,"Response time · P50",40,MUTED,600,"end");
  out+=familyCloudLayer(story,x,y,718,frame,final,focus);
  if(final){
    const pts=story.frontier.map(id=>story.points.find(p=>p.model_signature===id));
    const length=pts.slice(1).reduce((n,p,i)=>n+Math.hypot(x(p)-x(pts[i]),y(p)-y(pts[i])),0);
    if(length>0)out+='<polyline points="'+pts.map(p=>x(p)+","+y(p)).join(" ")+'" fill="none" stroke="#c6d9fc" stroke-width="5" stroke-linecap="round" stroke-dasharray="'+length+' '+length+'" stroke-dashoffset="'+length*(1-smooth(frame/45))+'"/>';
  }
  for(const p of story.points){
    const isFocus=p===focus,ring=final&&p.pareto_latency;
    const opacity=final&&!ring&&!isFocus ? .48 : 1;
    out+=fade(opacity,(ring||isFocus?'<circle cx="'+x(p)+'" cy="'+y(p)+'" r="'+(isFocus?28:20)+'" fill="'+p.color+'" fill-opacity=".12" stroke="'+p.color+'" stroke-opacity=".82" stroke-width="3"/>':'')+'<circle cx="'+x(p)+'" cy="'+y(p)+'" r="'+(isFocus?15:11)+'" fill="'+p.color+'" stroke="#0a1525" stroke-width="3"/>');
  }
  if(focus){
    const px=x(focus),py=y(focus),rightSide=px<600;
    const lx=px+(rightSide?29:-29);
    out+=text(lx,py-35,focus.label,42,focus.color,700,rightSide?"start":"end");
  }
  return out;
}
function legend(story){
  const columns=story.groups.length<=3?story.groups.length:2,w=832/columns;
  return story.groups.map((g,i)=>{
    const x=76+(i%columns)*w,y=1280+Math.floor(i/columns)*48;
    return rect(x,y-20,20,20,g.color,10)+fit(x+30,y,g.name,40,g.color,700,w-42);
  }).join("");
}
function rows(active,frame,best){
  const count=active.points.length,step=count>4?142:177;
  let out=text(76,555,active.role==="effort"?"Mode":"Model",40,MUTED,600)+text(570,555,"Quality",40,MUTED,600,"end")+text(908,555,"Time",40,MUTED,600,"end");
  for(const [i,p] of active.points.entries()){
    const yy=652+i*step,appear=smooth((frame-i*12)/16),isBest=active.role==="effort"&&p===best;
    const color=isBest?active.color:WHITE, barColor=isBest?active.color:active.role==="effort"?"#55738f":active.color;
    let row="";
    if(isBest)row+=rect(62,yy-67,858,135,"#16352f",22);
    row+=fit(76,yy,p.label,60,color,700,245)+fit(570,yy,quality(p.quality)+" pts",52,color,700,300,"end")+fit(908,yy,secs(p.latency_p50_ms),52,WHITE,600,295,"end");
    row+=rect(76,yy+25,494,16,"#263950",8)+rect(76,yy+25,494*p.quality/100*appear,16,barColor,8);
    out+=fade(appear,row);
  }
  return out;
}
export function frameSvg(story,scene,frame){
  const active=scene.kind==="family"?story.groups[scene.group]:null;
  const final=scene.kind==="frontier",hook=scene.kind==="hook";
  const claim=active?story.claims[scene.group]:story.takeaway;
  const accent=active?.color??BLUE;
  const a=active?.points[0],b=active?.points.at(-1);
  const best=active?.points.slice().sort((a,b)=>b.quality-a.quality||a.latency_p50_ms-b.latency_p50_ms)[0];
  const focus=final&&claim?story.points.find(p=>p.model_signature===claim.point):null;
  const allStrict=final&&claim?.line==="Faster and higher quality";
  const reasoning=story.groups.some(g=>g.role==="effort"||g.role==="comparison");
  const titles=hook?(reasoning?["More thinking.","Better AI?"]:["Local models.","Which trade-off?"]):final?(allStrict?["Faster.","Higher quality."]:["The efficient","frontier."]):active.role==="scaling"?["Bigger models.","Better scores?"]:active.role==="effort"?["More effort.","Better scores?"]:["Thinking has","a cost."];
  let out='<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920" font-family="Arial, Helvetica, sans-serif"><defs><linearGradient id="bg" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#162c49"/><stop offset=".6" stop-color="#0b172a"/><stop offset="1" stop-color="#080f1c"/></linearGradient></defs>'+rect(0,0,1080,1920,"url(#bg)");
  // Mobile-first: essential content ends at y=1585, leaving bottom and right UI room.
  out+=rect(left,177,9,38,accent,4)+fit(101,208,active?active.name:final?"The takeaway":"Local AI benchmark",44,accent,700,795);
  out+=fit(left,326,titles[0],91,WHITE,700)+fit(left,421,titles[1],91,WHITE,700);
  if(hook||final){
    out+=chart(story,frame,final,focus)+legend(story);
    if(hook){
      out+=text(76,1455,String(story.points.length),120,WHITE,700)+text(260,1410,"configurations",48,WHITE,600)+text(260,1470,"tested locally",48,MUTED,500);
    }else{
      out+=fade(smooth(frame/12),fit(76,1408,claim?.heading??"Efficient configurations",62,BLUE,700)+fit(76,1485,claim?"Beats "+claim.count+" / "+claim.total+" "+(claim.againstName??"compared")+" modes":story.frontier.length+" frontier points",57,WHITE,700)+fit(76,1550,focus?quality(focus.quality)+" pts  ·  "+secs(focus.latency_p50_ms):"Within this cohort",48,MUTED,500));
    }
  }else if(active.role==="comparison"){
    const ratio=claim.ratio,delta=claim.delta,appear=smooth(frame/20);
    out+=fade(appear,fit(76,655,ratio.toFixed(2)+"×",139,WHITE,700,400)+fit(532,655,signed(delta),125,accent,700,376)+text(76,718,"response time",43,MUTED,600)+text(532,718,"quality pts",43,MUTED,600));
    for(const [i,p] of active.points.entries()){
      const yy=820+i*280,show=smooth((frame-i*22)/15);
      out+=fade(show,rect(76,yy,832,236,i?"#183052":"#142239",30)+fit(108,yy+70,p.label,56,i?accent:WHITE,700,710)+fit(108,yy+162,secs(p.latency_p50_ms),74,WHITE,700,345)+fit(876,yy+162,quality(p.quality)+" pts",64,accent,700,355,"end"));
    }
    out+=fit(76,1465,"Response time = observed P50",40,MUTED,500);
  }else{
    out+=rows(active,frame,best);
    const appearance=smooth((frame-(active.points.length-1)*12)/18);
    if(active.role==="effort"){
      out+=fade(appearance,fit(76,1415,best.label+" scores highest",63,accent,700)+fit(76,1484,quality(best.quality)+" pts · "+secs(best.latency_p50_ms)+" P50",48,WHITE,600));
    }else{
      const delta=b.quality-a.quality;
      out+=fade(appearance,fit(76,1415,signed(delta)+" quality pts",69,accent,700)+fit(76,1484,a.label+" → "+b.label+"  ·  "+secs(a.latency_p50_ms)+" → "+secs(b.latency_p50_ms),42,WHITE,600));
    }
    const quant=active.points.every(p=>p.quantization&&p.quantization===a.quantization)?a.quantization:null;
    if(quant)out+=fit(76,1545,quant,38,MUTED,500);
  }
  // Compact methodological qualification; the exact per-configuration evidence stays in evidence.json.
  out+=fit(76,1650,final?"Observed results · settings may differ":hook?"Shading groups model families":"Model Capability Benchmark",38,MUTED,500);
  const idx=story.scenes.indexOf(scene),gap=10,w=(832-gap*(story.scenes.length-1))/story.scenes.length;
  story.scenes.forEach((s,i)=>{out+=rect(76+i*(w+gap),1690,w,7,"#31435f",3);if(i<=idx)out+=rect(76+i*(w+gap),1690,w*(i<idx?1:frame/(scene.frames-1)),7,accent,3);});
  return out+'</svg>';
}
