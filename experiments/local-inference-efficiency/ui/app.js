"use strict";
const runs=new Map();
const el=id=>document.getElementById(id);
const fmt=(x,div=1)=>typeof x==="number"&&Number.isFinite(x)?(x/div).toFixed(2):"—";
function valid(r){return r&&r.schema==="inference-efficiency-run/v1"&&typeof r.run_id==="string"&&typeof r.variant==="string"&&["observed","blocked","failed"].includes(r.status)&&r.metrics&&typeof r.metrics==="object";}
function render(){
 const list=[...runs.values()];const stats=el("stats");stats.replaceChildren();
 for(const [label,n] of [["Imported",list.length],["Observed",list.filter(r=>r.status==="observed").length],["Blocked / failed",list.filter(r=>r.status!=="observed").length],["Comparable",list.filter(r=>r.comparable===true&&r.identity_verified===true).length]]){
 const d=document.createElement("div");d.className="stat";const s=document.createElement("strong");s.textContent=n;const l=document.createElement("span");l.textContent=label;d.append(s,l);stats.append(d);}
 const selected=list.filter(r=>el("filter").value==="all"||r.status===el("filter").value);el("rows").replaceChildren();el("empty").hidden=selected.length>0;
 for(const r of selected){const tr=document.createElement("tr");const m=r.metrics;
 for(const value of [r.variant+(r.sweep_trial?" · #"+r.sweep_trial:""),r.workload??"—",r.qualification??r.status,fmt(m.elapsed_s),fmt(m.ttft_s),fmt(m.decode_tps),fmt(m.prefill_tps),fmt(m.swap_delta_bytes,1048576),fmt(m.peak_footprint_bytes,1073741824),fmt(m.expert_logical_read_bytes,1073741824),fmt(m.sampled_process_read_bytes,1073741824),fmt(typeof m.cache_hit_rate==="number"?100*m.cache_hit_rate:null),["historical_diagnostic","guarded_actual_load"].includes(r.scope)?"load diagnostic only":r.scope==="guarded_prefill_probe"?"prefill probe · "+(r.requested_prompt_tokens??m.prompt_tokens??"?")+" tokens · "+(r.prefill_strategy??"native"):r.scope==="guarded_inference"?"guarded raw-token diagnostic":r.identity_verified===true?"identity reported verified":"unverified inference"]){const td=document.createElement("td");td.textContent=value;tr.append(td);}
 const b=document.createElement("button");b.textContent="Details";b.onclick=()=>showDetail(r);const td=document.createElement("td");td.append(b);tr.append(td);el("rows").append(tr);}
 const chart=el("throughput");chart.replaceChildren();
 const metrics=selected.flatMap(r=>[["Decode",r.metrics.decode_tps],["Prefill",r.metrics.prefill_tps]].filter(([,n])=>typeof n==="number"&&Number.isFinite(n)&&n>=0).map(([label,n])=>({label,n,variant:r.variant+(r.scope==="guarded_prefill_probe"?" / "+(r.requested_prompt_tokens??r.metrics.prompt_tokens)+" input tokens":"")})));
 const max=Math.max(1,...metrics.map(m=>m.n));
 if(!metrics.length){chart.textContent="No reported native throughput in this selection.";return;}
 for(const m of metrics){const row=document.createElement("div");row.className="bar-row";const label=document.createElement("span");label.textContent=m.variant+" · "+m.label;const track=document.createElement("div");track.className="bar-track";const bar=document.createElement("div");bar.className="bar";bar.style.width=(100*m.n/max)+"%";track.append(bar);const value=document.createElement("strong");value.textContent=fmt(m.n)+" t/s";row.append(label,track,value);chart.append(row);}
}
el("files").addEventListener("change",async e=>{let bad=0;for(const f of e.target.files){try{if(f.size>2e6)throw Error();const r=JSON.parse(await f.text());if(!valid(r)||runs.has(r.run_id))throw Error();runs.set(r.run_id,r);}catch{bad++;}}el("errors").textContent=bad?bad+" invalid or duplicate report(s) ignored.":"";render();});el("filter").addEventListener("change",render);render();
fetch("history.json").then(r=>{if(!r.ok)throw Error();return r.json();}).then(list=>{for(const r of list){if(valid(r)&&!runs.has(r.run_id))runs.set(r.run_id,r);}render();}).catch(()=>{el("errors").textContent="Historical evidence could not be loaded; local import remains available.";});

async function refreshLocal(){
 try{const response=await fetch("/api/runs");if(!response.ok)throw Error();const list=await response.json();for(const r of list){if(valid(r))runs.set(r.run_id,r);}render();}
 catch{el("errors").textContent="Local result API unavailable; import reports manually.";}
}
el("refresh").addEventListener("click",refreshLocal);
fetch("/api/campaign").then(r=>{if(!r.ok)throw Error();return r.json();}).then(c=>{
 const matrix=el("matrix");for(const v of c.variants){const d=document.createElement("article");d.className="variant";const h=document.createElement("strong");h.textContent=v.id;const t=document.createElement("p");t.textContent=v.runtime+" · "+v.hypothesis;const code=document.createElement("code");code.textContent=JSON.stringify(v.config);d.append(h,t,code);matrix.append(d);}
}).catch(()=>{el("matrix").textContent="Campaign API unavailable.";});
refreshLocal();

const svgNS="http://www.w3.org/2000/svg";
function sv(tag,attrs={},label){
 const node=document.createElementNS(svgNS,tag);
 for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));
 if(label!==undefined)node.textContent=label;
 return node;
}
function timelinePlot(rows,key,label,unit,scale,color){
 const data=rows.filter(r=>typeof r.elapsed_s==="number"&&Number.isFinite(r.elapsed_s)&&r.elapsed_s>=0);
 const points=data.filter(r=>typeof r[key]==="number"&&Number.isFinite(r[key])&&r[key]>=0);
 const article=document.createElement("article");article.className="plot";
 const h=document.createElement("h3");h.textContent=label;article.append(h);
 if(!points.length){const p=document.createElement("p");p.textContent="Unavailable";article.append(p);return article;}
 const xmax=Math.max(1,...data.map(r=>r.elapsed_s)), ymax=Math.max(1,...points.map(r=>r[key]/scale));
 const x=r=>48+280*r.elapsed_s/xmax,y=r=>132-108*r[key]/scale/ymax;
 const svg=sv("svg",{viewBox:"0 0 344 160",role:"img","aria-label":label+" over time in "+unit});
 for(let i=0;i<=3;i++){
 const yy=132-i*36;
 svg.append(sv("line",{x1:48,x2:328,y1:yy,y2:yy,stroke:"#34444d"}),sv("text",{x:42,y:yy+4,"text-anchor":"end",fill:"#a9bac5","font-size":10},(ymax*i/3).toFixed(1)));
 }
 svg.append(sv("text",{x:48,y:150,fill:"#a9bac5","font-size":10},"0 s"),sv("text",{x:328,y:150,"text-anchor":"end",fill:"#a9bac5","font-size":10},xmax.toFixed(1)+" s"));
 let segment=[];
 function flush(){if(segment.length>1)svg.append(sv("polyline",{points:segment.join(" "),stroke:color,"stroke-width":2,fill:"none"}));if(segment.length===1){const [cx,cy]=segment[0].split(",");svg.append(sv("circle",{cx,cy,r:3,fill:color}));}segment=[];}
 for(const r of data){if(typeof r[key]!=="number"||!Number.isFinite(r[key])||r[key]<0){flush();continue;}segment.push(x(r)+","+y(r));}flush();
 const p=document.createElement("p");p.className="muted";p.textContent="First "+fmt(points[0][key],scale)+" · Last "+fmt(points.at(-1)[key],scale)+" · Peak "+fmt(Math.max(...points.map(r=>r[key])),scale)+" "+unit;
 article.append(svg,p);return article;
}
function showDetail(r){
 el("detail").textContent=JSON.stringify(r,null,2);
 el("run-summary").textContent=[r.variant,r.status,r.scope,r.reason||"",r.cleanup_complete===true?"owned process cleanup confirmed":""].filter(Boolean).join(" · ");
 const timeline=el("timeline");timeline.replaceChildren();
 const rows=Array.isArray(r.timeline)?r.timeline.filter(x=>x&&typeof x==="object").slice(0,2048):[];
 if(!rows.length){timeline.textContent="No sampled native timeline available for this observation.";}
 else for(const [key,label,unit,scale,color] of [
 ["available_estimate_bytes","Host available estimate","GiB",1073741824,"#70dfc3"],["footprint_bytes","Owned process footprint","GiB",1073741824,"#78b8ff"],["compressor_bytes","System compressor","GiB",1073741824,"#eab676"],["swap_bytes","System swap","MiB",1048576,"#ef9b9b"],["process_read_bytes","Process cumulative reads","MiB",1048576,"#c0abff"],["native_pressure","Native pressure (1 normal, 2 warning, 4 critical)","level",1,"#eab676"]])timeline.append(timelinePlot(rows,key,label,unit,scale,color));
 const preflight=r.preflight_memory;
 if(preflight&&typeof preflight==="object"){
   for(const [key,label] of [["before_hash","Before bundle hash"],["after_hash","After bundle hash"]]){
     const samples=Array.isArray(preflight[key])?preflight[key].filter(x=>x&&typeof x==="object").slice(0,32):[];
     if(!samples.length)continue;
     const heading=document.createElement("h3");heading.textContent=label;timeline.append(heading);
     for(const [field,title,unit,scale,color] of [["available_estimate_bytes","Available estimate","GiB",1073741824,"#70dfc3"],["compressor_bytes","System compressor","GiB",1073741824,"#eab676"],["native_pressure","Native pressure","level",1,"#eab676"]])timeline.append(timelinePlot(samples,field,title,unit,scale,color));
   }
 }
 const allocations=el("allocations");allocations.replaceChildren();
 const phases=r.phases&&typeof r.phases==="object"?r.phases:{};
 for(const name of ["model_loaded","context_ready","released"]){const p=document.createElement("p");p.textContent=name.replaceAll("_"," ")+": "+(phases[name]?"observed":"not observed");allocations.append(p);}
 if(Array.isArray(r.allocations)){const p=document.createElement("p");p.textContent=r.allocations.length+" allocation grants completed";allocations.append(p);}
 if(r.generation){const p=document.createElement("p");p.textContent=r.scope==="guarded_prefill_probe"?"Prefill probe: "+String(r.generation.prompt_tokens)+" input tokens · "+(r.generation.complete?"logits sampled":"partial")+" · no generated continuation":"Greedy raw-text generation: "+String(r.generation.tokens?.length??0)+" / 64 tokens · "+(r.generation.complete?"complete":"partial")+" · "+String(r.generation.stop||"interrupted");allocations.append(p);}
 if(r.pending_request){const p=document.createElement("p");p.textContent="Pending at stop: "+String(r.pending_request.kind)+" · "+fmt(r.pending_request.bytes,1048576)+" MiB";allocations.append(p);}
}
