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
 for(const value of [r.variant,r.status,fmt(m.elapsed_s),fmt(m.decode_tps),fmt(m.prefill_tps),fmt(m.swap_delta_bytes,1048576),fmt(m.peak_footprint_bytes,1073741824),r.scope==="historical_diagnostic"?"diagnostic only":r.identity_verified===true?"identity reported verified":"unverified inference"]){const td=document.createElement("td");td.textContent=value;tr.append(td);}
 const b=document.createElement("button");b.textContent="Details";b.onclick=()=>{el("detail").textContent=JSON.stringify(r,null,2);};const td=document.createElement("td");td.append(b);tr.append(td);el("rows").append(tr);}
 const chart=el("throughput");chart.replaceChildren();
 const metrics=selected.flatMap(r=>[["Decode",r.metrics.decode_tps],["Prefill",r.metrics.prefill_tps]].filter(([,n])=>typeof n==="number"&&Number.isFinite(n)&&n>=0).map(([label,n])=>({label,n,variant:r.variant})));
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
