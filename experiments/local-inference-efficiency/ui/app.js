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

let crossData={runs:[],comparisons:[]};
const hardwareName=a=>({metal:"Apple · Metal","cuda-gb10":"NVIDIA · GB10",macOS:"macOS host",Linux:"Linux host"}[a]??"—");
function crossRow(target,values){
 const tr=document.createElement("tr");for(const value of values){const td=document.createElement("td");td.textContent=value??"—";tr.append(td);}el(target).append(tr);
}
function options(target,items,placeholder){
 const select=el(target),previous=select.value;select.replaceChildren(new Option(placeholder,""));
 for(const [key,label] of items)select.add(new Option(label,key));
 if([...select.options].some(o=>o.value===previous))select.value=previous;
 else if(items.length)select.value=items[0][0];
}
function shortModel(r){return (r.model??"Unspecified").split("/").at(-1);}
function workload(r){return (r.n_prompt>0?"Prefill · "+r.n_prompt+" tokens":"Decode · "+r.n_gen+" tokens")+(r.n_depth?" · depth "+r.n_depth:"");}
function crossPairs(){
 const box=el("cross-bars");box.replaceChildren();const pair=crossData.comparisons[Number(el("cross-pair").value)];
 if(el("cross-pair").value===""||!pair){box.textContent="No compatible Metal / CUDA pair in this selection.";return;}
 const max=Math.max(1,...pair.rows.flatMap(r=>[r.metal_median_tps??0,r.cuda_median_tps??0]));
 for(const r of pair.rows){
  const block=document.createElement("div");block.className="cross-workload";const h=document.createElement("h4");h.textContent=workload(r)+" · CUDA / Metal "+fmt(r.cuda_over_metal)+"×";block.append(h);
  for(const [label,n,arm] of [["Apple · Metal",r.metal_median_tps,"metal"],["NVIDIA · GB10",r.cuda_median_tps,"cuda"]]){
   const row=document.createElement("div");row.className="bar-row";const name=document.createElement("span");name.textContent=label;
   const track=document.createElement("div");track.className="bar-track";const bar=document.createElement("div");bar.className="bar "+arm;bar.style.width=(100*(n??0)/max)+"%";track.append(bar);
   const v=document.createElement("strong");v.textContent=fmt(n)+" t/s";row.append(name,track,v);block.append(row);
  }
  box.append(block);
 }
}
function crossTimeline(){
 const box=el("cross-timeline");box.replaceChildren();const r=crossData.runs.find(x=>x.run_id===el("cross-timeline-run").value);
 if(!r||!r.timeline?.length){box.textContent="No device samples available.";el("cross-energy").textContent="";return;}
 const m=r.scope==="device_timeline"?r.metrics:r.telemetry_summary;
 el("cross-energy").textContent="Sensor energy over covered intervals: "+fmt(m.observed_interval_sensor_joules)+" J · Power coverage: "+fmt(typeof m.power_coverage_fraction==="number"?100*m.power_coverage_fraction:null)+"% · Not wall energy or per-token energy.";
 for(const [k,l,u,s,c] of [["gpu_utilization_pct","GPU utilization","%",1,"#70dfc3"],["reported_power_w","Device sensor power","W",1,"#eab676"],["gpu_temperature_c","GPU temperature","°C",1,"#ef9b9b"],["host_available_bytes","Host available memory","GiB",1073741824,"#78b8ff"],["swap_bytes","System swap","MiB",1048576,"#c0abff"],["memory_controller_utilization_pct","Memory controller","%",1,"#70dfc3"]])box.append(timelinePlot(r.timeline,k,l,u,s,c));
}
function renderCross(){
 const hw=el("cross-hardware-filter").value,engine=el("cross-engine").value,model=el("cross-model").value;
 const runs=crossData.runs.filter(r=>(hw==="all"||r.arm===hw)&&(engine==="all"||r.engine===engine)&&(model==="all"||r.model===model));
 el("cross-status").textContent=runs.length+" local observations · no synthetic data or verified rankings";
 el("cross-native").replaceChildren();el("cross-serving").replaceChildren();
 for(const r of runs){
  if(r.scope==="native_llama_bench_import")for(const row of r.rows)crossRow("cross-native",[shortModel(r)+" · "+r.quantization,hardwareName(r.arm),workload(row),fmt(row.median_tps),fmt(row.stdev_tps)]);
  if(r.scope==="concurrent_http_sse_wave"||r.scope==="single_request_http_sse_diagnostic"){
   const m=r.metrics;crossRow("cross-serving",[shortModel(r)+(r.quantization?" · "+r.quantization:"")+" · "+(r.engine??"HTTP"),hardwareName(r.arm),r.clients??1,r.status,fmt(m.median_first_content_s??m.first_content_s),fmt(m.aggregate_completion_tokens_per_second??m.completion_tokens_per_elapsed_second),m.successful_requests??"—",fmt(m.wave_elapsed_s??m.elapsed_s),fmt(m.sensor_joules_per_completion_token_estimate)]);
  }
 }
 if(!el("cross-native").children.length)crossRow("cross-native",["No native evidence","—","—","—","—"]);
 if(!el("cross-serving").children.length)crossRow("cross-serving",["No serving evidence","—","—","—","—","—","—","—","—"]);
 const ids=new Set(runs.map(r=>r.run_id));
 options("cross-pair",crossData.comparisons.map((p,i)=>[String(i),p]).filter(([,p])=>ids.has(p.metal_run_id)&&ids.has(p.cuda_run_id)).map(([i,p])=>[i,p.model.split("/").at(-1)+" · "+p.quantization+" · "+p.metal_run_id.slice(0,6)+"/"+p.cuda_run_id.slice(0,6)]),"Select a matched pair");
 options("cross-timeline-run",runs.filter(r=>r.timeline?.length).map(r=>[r.run_id,hardwareName(r.arm)+" · "+(r.engine??"Device")+" · "+r.run_id.slice(0,8)]),"Select a device observation");
 crossPairs();crossTimeline();
}
async function refreshCross(){
 try{const response=await fetch("/api/cross-hardware");if(!response.ok)throw Error();crossData=await response.json();
 const select=el("cross-model"),previous=select.value;select.replaceChildren(new Option("All","all"));
 for(const m of [...new Set(crossData.runs.map(r=>r.model).filter(Boolean))].sort())select.add(new Option(m.split("/").at(-1),m));
 if([...select.options].some(o=>o.value===previous))select.value=previous;
 renderCross();
 }catch{el("cross-status").textContent="Cross-hardware evidence API unavailable.";}
}
for(const id of ["cross-hardware-filter","cross-engine","cross-model"])el(id).addEventListener("change",renderCross);
el("cross-pair").addEventListener("change",crossPairs);
el("cross-timeline-run").addEventListener("change",crossTimeline);
el("cross-refresh").addEventListener("click",refreshCross);
refreshCross();
