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
    takeaway={point:p.model_signature,heading:p.familyName+" · "+p.label,line:count===other.points.length?"Faster or equal. Better or equal.":"Observed quality–latency trade-off",detail:count+" / "+other.points.length+" "+other.name+" configurations dominated",count,total:other.points.length};
    if(other.points.every(q=>p.latency_p50_ms<q.latency_p50_ms&&p.quality>q.quality))takeaway.line="Faster and higher quality";
  }
  const durations=[3,...groups.map(g=>g.role==="comparison"?7:5),7];
  const scenes=durations.map((seconds,i)=>({kind:i===0?"hook":i===durations.length-1?"frontier":"family",group:i-1,frames:seconds*FPS,seconds}));
  return {version:1,sourceSha256:hash(sourceText),resultView:source.result_view??"standard",groups,points,frontier:unique.map(p=>p.model_signature),claims,takeaway,scenes,totalFrames:scenes.reduce((n,s)=>n+s.frames,0),limitations:["Observed selected local configurations only; Pareto recomputed within this cohort.","Model, quantization, runtime, hardware and coverage may differ; no causal or statistical claim.","P50 is observed response latency, not time to first token."]};
}

const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
const text=(x,y,s,size=32,fill="#eff5ff",weight=500,anchor="start")=>'<text x="'+x+'" y="'+y+'" font-size="'+size+'" fill="'+fill+'" font-weight="'+weight+'" text-anchor="'+anchor+'">'+esc(s)+'</text>';
const rect=(x,y,w,h,fill,rx=0)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+rx+'" fill="'+fill+'"/>';
const line=(x,y,x2,y2,stroke,extra="")=>'<path d="M'+x+' '+y+' L'+x2+' '+y2+'" fill="none" stroke="'+stroke+'" '+extra+'/>';
const fade=(a,s)=>'<g opacity="'+a+'">'+s+'</g>';
const fit=(x,y,s,size,color,weight=600,max=820,anchor="start")=>text(x,y,s,Math.min(size,Math.floor(max/Math.max(1,String(s).length*.58))),color,weight,anchor);
export function frameSvg(story,scene,frame){
  const active=scene.kind==="family"?story.groups[scene.group]:null;
  const final=scene.kind==="frontier",hook=scene.kind==="hook";
  const claim=active?story.claims[scene.group]:story.takeaway;
  const accent=active?.color??"#89b4ff",white="#f4f7fc",muted="#a5b5cd",dim="#7488a5";
  const maxX=Math.max(...story.points.map(p=>p.latency_p50_ms))/1000;
  const step=Math.max(1,Math.ceil(maxX/4)),xMax=step*4;
  // Fixed axes across every shot; no point jitter or geometry interpolation.
  const x=p=>146+p.latency_p50_ms/1000/xMax*748;
  const y=p=>1170-p.quality/100*644;
  const intro=smooth(frame/12);
  const reveal=p=>!active?1:p.group===scene.group?smooth((frame-active.points.indexOf(p)*15)/14):p.group<scene.group ? .34 : .12;
  const a=active?.points[0],b=active?.points.at(-1);
  const best=active?.points.slice().sort((a,b)=>b.quality-a.quality||a.latency_p50_ms-b.latency_p50_ms)[0];
  const focus=final&&claim?story.points.find(p=>p.model_signature===claim.point):active?.role==="effort"?best:active?.role==="comparison"?b:null;
  const allStrict=final&&claim?.line==="Faster and higher quality";
  const reasoning=story.groups.some(g=>g.role==="effort"||g.role==="comparison");
  const section=hook?"THE QUESTION":final?"THE TAKEAWAY":active.name.toUpperCase()+"  /  "+String(scene.group+1).padStart(2,"0");
  let out='<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920" font-family="Arial, Helvetica, sans-serif"><defs><linearGradient id="bg" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#142741"/><stop offset=".56" stop-color="#0b172a"/><stop offset="1" stop-color="#080f1c"/></linearGradient><radialGradient id="halo"><stop stop-color="#345e9a" stop-opacity=".22"/><stop offset="1" stop-color="#345e9a" stop-opacity="0"/></radialGradient></defs>'+rect(0,0,1080,1920,"url(#bg)")+'<ellipse cx="310" cy="370" rx="550" ry="540" fill="url(#halo)"/>';
  // Social-safe area: essential content stays above bottom overlays and left of action rail.
  out+=rect(76,166,8,31,accent,4)+text(98,190,"LOCAL AI  /  EXPERIMENTS",25,muted,700);
  out+=text(76,251,section,25,accent,700);
  const titles=hook?(reasoning?["More thinking.","Better AI?"]:["Local models.","Which trade-off?"]):final?(allStrict?["Faster.","Higher quality."]:["The efficient","frontier."]):active.role==="scaling"?["Size changes","the trade-off."]:active.role==="effort"?["Reasoning effort.","Quality measured."]:["Thinking has","a cost."];
  out+=fit(76,335,titles[0],76,white,700)+fit(76,415,titles[1],76,white,700);
  // One dominant visual; restrained grid, explicit axis direction, direct family legend.
  out+=text(146,487,"QUALITY  /  100",26,muted,700)+text(894,487,"HIGHER ↑",23,dim,600,"end");
  out+=rect(112,510,814,688,"#0c182b",24);
  for(let i=0;i<=4;i++){
    const yy=1170-i*161,xx=146+i*187;
    out+=line(146,yy,894,yy,"#8ba3c4",'stroke-opacity=".14" stroke-width="1.5"')+
      line(xx,526,xx,1170,"#8ba3c4",'stroke-opacity=".08" stroke-width="1.5"')+
      text(130,yy+8,i*25,23,dim,500,"end")+text(xx,1233,i*step+"s",25,muted,500,"middle");
  }
  out+=line(146,526,146,1170,"#526b90",'stroke-width="2"')+line(146,1170,894,1170,"#526b90",'stroke-width="2"');
  out+=text(146,1281,"← FASTER",23,accent,700)+text(894,1281,"RESPONSE TIME · P50",24,muted,600,"end");
  // Connect observed configurations only, without suggesting an interpolated score.
  if(active&&(active.role==="scaling"||active.role==="comparison")){
    for(let i=1;i<active.points.length;i++){const p=active.points[i],q=active.points[i-1];out+=fade(reveal(p),line(x(q),y(q),x(p),y(p),accent,'stroke-width="3" stroke-opacity=".64" stroke-dasharray="7 8" stroke-linecap="round"'));}
  }
  if(final){
    const pts=story.frontier.map(id=>story.points.find(p=>p.model_signature===id));
    const length=pts.slice(1).reduce((n,p,i)=>n+Math.hypot(x(p)-x(pts[i]),y(p)-y(pts[i])),0);
    if(length>0)out+='<polyline points="'+pts.map(p=>x(p)+","+y(p)).join(" ")+'" fill="none" stroke="#c6d9fc" stroke-width="4" stroke-linecap="round" stroke-dasharray="'+length+' '+length+'" stroke-dashoffset="'+length*(1-smooth(frame/45))+'"/>';
  }
  for(const p of story.points){
    const opacity=reveal(p)*(final&&!p.pareto_latency&&focus!==p ? .64 : 1);
    const isFocus=focus===p,ring=final&&p.pareto_latency||isFocus;
    out+=fade(opacity,(ring?'<circle cx="'+x(p)+'" cy="'+y(p)+'" r="'+(isFocus?23:17)+'" fill="'+p.color+'" fill-opacity=".12" stroke="'+p.color+'" stroke-opacity=".7" stroke-width="2"/>':'')+'<circle cx="'+x(p)+'" cy="'+y(p)+'" r="'+(isFocus?12:9)+'" fill="'+p.color+'" stroke="#0a1525" stroke-width="3"/>');
  }
  const labels=active?active.points:final&&focus?[focus]:[];
  const items=labels.map(p=>({id:p.model_signature,x:x(p)/2,y:y(p)/2,label:p.label,priority:focus===p?2:1}));
  const obstacles=story.points.map(p=>({id:p.model_signature,x:x(p)/2,y:y(p)/2,label:"",priority:0}));
  const positions=placeFrontierLabels(items,{left:69,right:454,top:254,bottom:592},[],obstacles);
  for(const p of labels){const at=positions.get(p.model_signature);if(at)out+=fade(reveal(p),text(at.x*2,at.y*2,p.label,29,p.color,700,at.anchor));}
  // Legend uses stable columns and wraps deterministically for four families.
  story.groups.forEach((g,i)=>{const xx=76+(i%2)*428,yy=1338+Math.floor(i/2)*40;out+=fade(active&&active!==g ? .55 : 1,rect(xx,yy-15,13,13,g.color,6)+fit(xx+25,yy,g.name,26,g.color,700,380));});
  out+=line(76,1404,916,1404,"#526b90",'stroke-opacity=".65" stroke-width="1.5"');
  // Different hierarchy per shot: a numeric hero rather than repeating the chart as a table.
  if(hook){
    out+=text(76,1504,String(story.points.length),92,white,700)+text(252,1471,"CONFIGURATIONS",29,muted,700)+text(252,1512,"MEASURED LOCALLY",29,muted,700);
    out+=text(76,1583,"Quality vs. response time",35,accent,600);
  }else if(active?.role==="comparison"){
    const ratio=claim.ratio,delta=claim.delta;
    out+=fade(intro,text(76,1498,ratio.toFixed(2)+"×",86,white,700)+text(76,1540,"P50 RESPONSE TIME",25,muted,700)+text(518,1498,signed(delta),76,accent,700)+text(518,1540,"QUALITY POINTS",25,muted,700));
    out+=fit(76,1590,a.label+" "+secs(a.latency_p50_ms)+"  →  "+b.label+" "+secs(b.latency_p50_ms),32,white,600);
    out+=fit(76,1631,quality(a.quality)+" → "+quality(b.quality)+" pts",29,muted,500);
  }else if(active?.role==="effort"){
    out+=fade(intro,fit(76,1495,best.label,77,accent,700,420)+text(76,1536,"HIGHEST OBSERVED SCORE",24,muted,700)+text(518,1495,quality(best.quality),76,white,700)+text(518,1536,"QUALITY / 100",24,muted,700));
    out+=fit(76,1591,active.points.map(p=>p.label+" "+quality(p.quality)).join("  ·  "),30,white,600);
    out+=text(76,1632,secs(best.latency_p50_ms)+" P50 for "+best.label,29,muted,500);
  }else if(active){
    const delta=b.quality-a.quality;
    out+=fade(intro,text(76,1495,signed(delta),82,white,700)+text(76,1536,"QUALITY POINTS",25,muted,700)+fit(518,1495,a.label+" → "+b.label,49,accent,700,398)+fit(518,1536,active.points.every(p=>p.quantization&&p.quantization===a.quantization)?"MODEL SIZE · "+a.quantization:"MODEL SIZE",25,muted,700,398));
    out+=fit(76,1590,quality(a.quality)+" → "+quality(b.quality)+" pts",31,white,600);
    out+=fit(76,1631,secs(a.latency_p50_ms)+" → "+secs(b.latency_p50_ms)+" P50",29,muted,500);
  }else{
    out+=fade(intro,fit(76,1476,claim?.heading??"Efficient configurations",49,accent,700)+text(76,1542,claim?claim.count+" / "+claim.total:String(story.frontier.length),67,white,700)+fit(350,1523,claim?"CONFIGURATIONS":"FRONTIER POINTS",25,muted,700,540)+fit(350,1557,claim?"DOMINATED":"IN THIS COHORT",25,muted,700,540));
    if(focus)out+=fit(76,1620,quality(focus.quality)+" quality pts  ·  "+secs(focus.latency_p50_ms)+" P50",32,white,600);
  }
  out+=text(76,1702,"Observed configurations; runtime, quantization and coverage may differ.",22,muted,500);
  out+=text(76,1735,"MODEL CAPABILITY BENCHMARK",21,dim,700);
  const idx=story.scenes.indexOf(scene),gap=8,w=(840-gap*(story.scenes.length-1))/story.scenes.length;
  story.scenes.forEach((s,i)=>{out+=rect(76+i*(w+gap),1771,w,5,"#293a53",2);if(i<=idx)out+=rect(76+i*(w+gap),1771,w*(i<idx?1:frame/(scene.frames-1)),5,accent,2);});
  return out+'</svg>';
}
