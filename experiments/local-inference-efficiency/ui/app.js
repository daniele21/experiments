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
 for(const value of [r.variant,r.status,fmt(m.elapsed_s),fmt(m.decode_tps),fmt(m.prefill_tps),fmt(m.swap_delta_bytes,1048576),fmt(m.peak_footprint_bytes,1073741824),r.identity_verified===true?"identity reported verified":"unverified smoke"]){const td=document.createElement("td");td.textContent=value;tr.append(td);}
 const b=document.createElement("button");b.textContent="Details";b.onclick=()=>{el("detail").textContent=JSON.stringify(r,null,2);};const td=document.createElement("td");td.append(b);tr.append(td);el("rows").append(tr);}
}
el("files").addEventListener("change",async e=>{let bad=0;for(const f of e.target.files){try{if(f.size>2e6)throw Error();const r=JSON.parse(await f.text());if(!valid(r)||runs.has(r.run_id))throw Error();runs.set(r.run_id,r);}catch{bad++;}}el("errors").textContent=bad?bad+" invalid or duplicate report(s) ignored.":"";render();});el("filter").addEventListener("change",render);render();
