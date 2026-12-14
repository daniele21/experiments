import {createHash} from "node:crypto";
import {familyPresentation,modelPresentation,hideOlderQwen,placeFrontierLabels} from "../../../experiments/model-capability-benchmark/dashboard/src/modelPresentation.ts";
import {recalculateFrontier,observedDominates} from "../../../experiments/model-capability-benchmark/dashboard/src/components/frontierSelection.ts";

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
      require(matches.length===1,"Expected one measured configuration for "+g.family+" / "+c.label+", found "+matches.length+"; use exact key if ambiguous");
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
    takeaway={point:p.model_signature,heading:p.familyName+" · "+p.label,line:count===other.points.length?"Faster or equal. Better or equal.":"Observed quality–latency trade-off",detail:count+" / "+other.points.length+" "+other.name+" configurations dominated",count,total:other.points.length};
    if(other.points.every(q=>p.latency_p50_ms<q.latency_p50_ms&&p.quality>q.quality))takeaway.line="Faster and higher quality";
  }
  const durations=[3,...groups.map(g=>g.role==="comparison"?7:5),7];
  const scenes=durations.map((seconds,i)=>({kind:i===0?"hook":i===durations.length-1?"frontier":"family",group:i-1,frames:seconds*FPS,seconds}));
  return {version:1,sourceSha256:hash(sourceText),resultView:source.result_view??"standard",groups,points,frontier:unique.map(p=>p.model_signature),claims,takeaway,scenes,totalFrames:scenes.reduce((n,s)=>n+s.frames,0),limitations:["Observed selected local configurations only; Pareto recomputed within this cohort.","Model, quantization, runtime, hardware and coverage may differ; no causal or statistical claim.","P50 is observed response latency, not time to first token."]};
}
const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
const text=(x,y,s,size=32,fill="#edf3ff",weight=500,anchor="start")=>'<text x="'+x+'" y="'+y+'" font-size="'+size+'" fill="'+fill+'" font-weight="'+weight+'" text-anchor="'+anchor+'">'+esc(s)+'</text>';
export function frameSvg(story,scene,frame){
  const progress=frame/(scene.frames-1),active=scene.kind==="family"?story.groups[scene.group]:null;
  const maxX=Math.max(...story.points.map(p=>p.latency_p50_ms))/1000;
  const step=Math.max(1,Math.ceil(maxX/4));const xMax=step*4;
  const x=p=>154+p.latency_p50_ms/1000/xMax*710;
  const y=p=>1204-p.quality/100*580;
  const frontier=scene.kind==="frontier";
  const claim=active?story.claims[scene.group]:frontier?story.takeaway:null;
  const reasoning=story.groups.some(g=>g.role==="effort"||g.role==="comparison");
  const heading=active?active.name:frontier?"The trade-off":reasoning?"Does more thinking":"Which local model";
  const heading2=active?claim.heading:frontier?"Quality vs. latency":reasoning?"mean better AI?":"fits your latency budget?";
  let out='<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920" font-family="Arial, Helvetica, sans-serif"><defs><linearGradient id="bg" x2="0.85" y2="1"><stop stop-color="#122646"/><stop offset="1" stop-color="#081424"/></linearGradient></defs><rect width="1080" height="1920" fill="url(#bg)"/>';
  out+=text(92,184,"LOCAL AI  /  MODEL CAPABILITY BENCHMARK",26,"#9db5d7",700);
  out+=text(92,284,heading,64,active?.color??"#edf3ff",700)+text(92,357,heading2,54,"#edf3ff",700);
  out+=text(92,432,story.points.length+" measured local configurations",30,"#a9bdd9");
  story.groups.forEach((g,i)=>{const xx=94+(i%2)*410, yy=494+Math.floor(i/2)*45;out+='<circle cx="'+xx+'" cy="'+(yy-9)+'" r="8" fill="'+g.color+'"/>'+text(xx+20,yy,g.name,28,g.color,700);});
  out+=text(154,586,"Quality score / 100 ↑",29,"#b6c8e2",700);
  for(let i=0;i<=4;i++){const yy=1204-i*145,xx=154+i*177.5;out+='<path d="M154 '+yy+' H864 M'+xx+' 624 V1204" stroke="#6882a9" stroke-opacity=".20" stroke-width="2"/>'+text(135,yy+9,i*25,27,"#a9bdd9",500,"end")+text(xx,1252,i*step+"s",27,"#a9bdd9",500,"middle");}
  out+='<path d="M154 624 V1204 H864" fill="none" stroke="#8ca4c9" stroke-width="2"/>'+text(509,1304,"Response time (P50)  →",30,"#b6c8e2",700,"middle");
  const opacity=p=>{
    if(!active)return 1;
    if(p.group!==scene.group)return p.group<scene.group ? .27 : .07;
    const i=active.points.indexOf(p);return smooth((frame-i*12)/12);
  };
  if(frontier){
    const pts=story.frontier.map(id=>story.points.find(p=>p.model_signature===id));
    const length=pts.slice(1).reduce((n,p,i)=>n+Math.hypot(x(p)-x(pts[i]),y(p)-y(pts[i])),0);
    if(pts.length>1)out+='<polyline points="'+pts.map(p=>x(p)+","+y(p)).join(" ")+'" fill="none" stroke="#d4e5ff" stroke-width="4" stroke-linecap="round" stroke-dasharray="'+length+' '+length+'" stroke-dashoffset="'+length*(1-smooth(progress*3))+'"/>';
  }
  for(const p of story.points){
    const a=opacity(p);if(!a)continue;
    const ring=(frontier&&p.pareto_latency)||(active&&p.group===scene.group);
    out+='<g opacity="'+a+'">'+(ring?'<circle cx="'+x(p)+'" cy="'+y(p)+'" r="21" fill="'+p.color+'" fill-opacity=".12" stroke="'+p.color+'" stroke-opacity=".55" stroke-width="2"/>':'')+'<circle cx="'+x(p)+'" cy="'+y(p)+'" r="10" fill="'+p.color+'" stroke="#0c1b31" stroke-width="3"/></g>';
  }
  const labels=active?active.points:frontier&&story.takeaway?[story.points.find(p=>p.model_signature===story.takeaway.point)]:[];
  const items=labels.map(p=>({id:p.model_signature,x:x(p)/2,y:y(p)/2,label:p.label,priority:1}));
  const obstacles=story.points.map(p=>({id:p.model_signature,x:x(p)/2,y:y(p)/2,label:"",priority:0}));
  const positions=placeFrontierLabels(items,{left:70,right:449,top:294,bottom:613},[],obstacles);
  for(const p of labels){const at=positions.get(p.model_signature);if(at)out+='<g opacity="'+opacity(p)+'">'+text(at.x*2,at.y*2,p.label,27,p.color,700,at.anchor)+'</g>';}
  out+='<rect x="92" y="1360" width="800" height="270" rx="28" fill="#192d48" stroke="#334d70" stroke-width="2"/>';
  if(active){
    // All values remain readable in a fixed lower panel; chart labels may be omitted on collision.
    active.points.forEach((p,i)=>{const yy=1408+i*40;out+='<g opacity="'+opacity(p)+'">'+text(122,yy,p.label,27,p.color,700)+text(520,yy,quality(p.quality)+" pts",27,"#edf3ff",600,"end")+text(856,yy,secs(p.latency_p50_ms),27,"#edf3ff",600,"end")+'</g>';});
    if(active.points.length<=4){
      const summary=active.role==="comparison"?claim.line+" · "+claim.detail:claim.detail;
      out+=text(122,1598,summary,active.role==="comparison"?27:29,"#edf3ff",700);
    }
  }else if(frontier){
    out+=text(122,1420,claim?.heading??"Efficient configurations",38,"#edf3ff",700)+text(122,1490,claim?.line??story.frontier.length+" non-dominated points",33,"#9fc1ff",700)+text(122,1556,claim?.detail??"Within this selected cohort",27,"#c4d2e8");
  }else{
    out+=text(122,1422,"Higher score. Lower latency.",36,"#edf3ff",700)+text(122,1491,"One chart. Measured trade-offs.",31,"#c4d2e8")+text(122,1554,"Real benchmark results",27,"#9fc1ff",700);
  }
  out+=text(92,1688,"Observed configurations · not a controlled causal comparison",24,"#a9bdd9")+text(92,1728,"Runtime, quantization and coverage may differ.",24,"#a9bdd9");
  out+='</svg>';return out;
}
