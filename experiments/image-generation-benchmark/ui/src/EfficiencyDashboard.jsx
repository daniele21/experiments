import { useState } from "react";
import "./efficiency-dashboard.css";

const format = (v, digits=1) => Number.isFinite(v) ? v.toFixed(digits) : "—";
const short = key => key.replace(/^eff-/, "").replace("native-", "");
const criteria = {visual_quality:"Visual quality",prompt_adherence:"Prompt adherence",detail_quality:"Detail quality",artifact_control:"Artifact control"};

export default function EfficiencyDashboard({run,onInspect}) {
  const [criterion,setCriterion]=useState("visual_quality");
  const [budget,setBudget]=useState("");
  const [selected,setSelected]=useState("");
  const [category,setCategory]=useState("");
  const report=run?.executive;
  if(!report || report.version!==1) return <section className="eff-shell"><h2>Efficiency Frontier</h2><p>No executive evidence for this run.</p><p>Prepare blind review, collect votes, measure independent timings and run the evaluator. The frontier never uses synthetic or resolution-derived quality scores.</p></section>;
  const scope=report.categories?.[category]??report;
  const view=scope.criteria?.[criterion];
  const points=view?.points??[];
  const eligible=points.filter(p=>p.eligible&&Number.isFinite(p.quality)&&Number.isFinite(p.latency_ms));
  const frontier=eligible.filter(p=>view.frontier.includes(p.pipeline_id)).sort((a,b)=>a.latency_ms-b.latency_ms);
  const max=Math.max(1000,...eligible.map(p=>p.latency_ms))*1.12;
  const x=p=>70+p.latency_ms/max*650, y=p=>315-p.quality*275;
  const limited=eligible.filter(p=>budget===""||p.latency_ms<=Number(budget)*1000);
  const best=limited.length?Math.max(...limited.map(p=>p.quality)):null;
  const choice=points.find(p=>p.pipeline_id===selected)??frontier[0]??points[0];
  const example=run.rows.find(r=>r.artifact_id===choice?.example_artifact_id&&r.valid);
  return <section className="eff-shell">
    <header className="eff-head"><div><span className="eyebrow">Local image generation efficiency</span><h2>Efficiency Frontier</h2><small>Measured evidence only · 1024 × 1024 final outputs</small></div><label>Quality criterion <select value={criterion} onChange={e=>setCriterion(e.target.value)}>{Object.entries(criteria).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label></header>
    <div className="eff-head"><label>Category <select value={report.categories?.[category]?category:""} onChange={e=>{setCategory(e.target.value);setSelected("");}}><option value="">All categories</option>{Object.keys(report.categories??{}).map(k=><option key={k} value={k}>{k.replaceAll("_"," ")}</option>)}</select></label><small>Category frontiers recompute quality and timing on the selected cohort; sparse categories remain unranked.</small></div>
    <div className="eff-stats"><div><small>Common reviewed cases</small><strong>{view?.cohort_cases??0}/{scope.cases}</strong></div><div><small>Eligible pipelines</small><strong>{eligible.length}/{points.length}</strong></div><div><small>Non-dominated</small><strong>{frontier.length}</strong></div><div><small>Anchor</small><strong>{short(report.anchor)}</strong></div></div>
    <div className="eff-board">
      <div className="eff-chart"><h3>Relative quality vs independent wall time</h3>
      <small>Point-estimate frontier · residency uncontrolled · {report.generator_management==="explicit_switch_in_wall_time"?"switch time included · ":""}95% case-bootstrap intervals where available</small>
      {eligible.length?<svg viewBox="0 0 760 365" role="img" aria-label="Quality vs pipeline wall time">
        {[0,.25,.5,.75,1].map(v=><g key={v}><line x1="70" x2="720" y1={y({quality:v})} y2={y({quality:v})} stroke="currentColor" opacity=".12"/><text x="60" y={y({quality:v})+4} textAnchor="end" fill="currentColor" fontSize="12">{Math.round(v*100)}%</text></g>)}
        {[0,.2,.4,.6,.8,1].map(v=><g key={v}><line x1={70+v*650} x2={70+v*650} y1="40" y2="315" stroke="currentColor" opacity=".08"/><text x={70+v*650} y="335" textAnchor="middle" fill="currentColor" fontSize="11">{format(max*v/1000)}</text></g>)}
        <path d="M70 40V315H720" stroke="currentColor" opacity=".4" fill="none"/>
        <polyline points={frontier.map(p=>x(p)+","+y(p)).join(" ")} fill="none" stroke="#279e80" strokeWidth="2" strokeDasharray="5 4"/>
        {eligible.map(p=><g key={p.pipeline_id} role="button" tabIndex="0" aria-label={p.pipeline_id} onClick={()=>setSelected(p.pipeline_id)} onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();setSelected(p.pipeline_id);}}}>
          {p.quality_ci95&&<line x1={x(p)} x2={x(p)} y1={y({quality:p.quality_ci95[0]})} y2={y({quality:p.quality_ci95[1]})} stroke="currentColor" opacity=".55"/>}
          <circle cx={x(p)} cy={y(p)} r={choice?.pipeline_id===p.pipeline_id?9:6} fill={view.frontier.includes(p.pipeline_id)?"#279e80":"#8293ac"} stroke="currentColor" strokeWidth={choice?.pipeline_id===p.pipeline_id?2:0}/><title>{p.pipeline_id}</title>
        </g>)}
        <text x="395" y="357" textAnchor="middle" fontSize="12" fill="currentColor">Independent pipeline wall time (s) · lower is better</text>
      </svg>:<div className="eff-empty">No comparable frontier yet. At least 12 common reviewed cases, two reviewers, connected comparisons and complete independent timings are required.</div>}
      </div>
      <aside className="eff-decision"><h3>Decision Explorer</h3><label>Max wall time (seconds)<input type="number" min="0" step="1" value={budget} placeholder="No limit" onChange={e=>setBudget(e.target.value)}/></label>
      <small>Memory and energy budgets unavailable until measured comparably.</small>
      {best!==null?limited.filter(p=>p.quality===best).map(p=><button key={p.pipeline_id} className="model-chip" onClick={()=>setSelected(p.pipeline_id)}>{short(p.pipeline_id)} · {format(p.quality*100)}%</button>):<p>No eligible pipeline within budget.</p>}
      {choice&&<div className="eff-selection"><strong>{short(choice.pipeline_id)}</strong><small>{choice.exclusion??"Eligible"}</small>{example&&<button className="eff-preview" onClick={()=>onInspect?.({src:example.artifact_url,title:choice.pipeline_id,subtitle:example.prompt_id})}><img src={example.artifact_url} alt="Actual benchmark output"/><span>Inspect real output</span></button>}</div>}
      </aside>
    </div>
    <section className="eff-table"><h3>All pipelines · exclusions included</h3><table><thead><tr><th>Pipeline</th><th>Relative quality</th><th>Wall time</th><th>Valid</th><th>Evidence status</th></tr></thead><tbody>{points.map(p=><tr key={p.pipeline_id}><td><button className="model-chip" onClick={()=>setSelected(p.pipeline_id)}>{short(p.pipeline_id)}</button></td><td>{p.quality==null?"—":format(p.quality*100)+"%"}</td><td>{p.latency_ms==null?"—":format(p.latency_ms/1000)+" s"}</td><td>{format(p.reliability*100,0)}%</td><td>{p.exclusion??(view.frontier.includes(p.pipeline_id)?"Pareto":"Dominated")}</td></tr>)}</tbody></table></section>
    <section className="eff-table"><h3>Kandinsky Uplift</h3><small>Direct same-source preferences vs Lanczos (x2/x4) or native input (x1). Descriptive votes, not inferred statistical superiority.</small><table><thead><tr><th>Category</th><th>Generator</th><th>Input</th><th>Wins / ties / losses</th><th>Preference</th></tr></thead><tbody>{(view?.uplift??[]).map(u=><tr key={u.category+u.generator+u.native_size}><td>{u.category}</td><td>{u.generator}</td><td>{u.native_size}²</td><td>{u.wins} / {u.ties} / {u.losses}</td><td>{u.preference==null?"—":format(u.preference*100)+"%"}</td></tr>)}</tbody></table>{!view?.uplift?.length&&<p>No direct paired votes.</p>}</section>
    <section className="eff-table"><h3>Failure Gallery</h3><small>Observed same-source pairs where Kandinsky lost more votes than it won. Descriptive, not proof of a statistically significant regression.</small><div className="eff-failure-grid">{(view?.failures??[]).map(f=><article key={f.case+f.sr_pipeline+f.control_pipeline}><strong>{f.category} · {short(f.sr_pipeline)}</strong><small>{f.losses} losses / {f.wins} wins / {f.ties} ties</small><div className="eff-failure-pair">{[["Control",f.control_artifact_id],["Kandinsky",f.sr_artifact_id]].map(([label,id])=>{const row=run.rows.find(r=>r.artifact_id===id&&r.valid);return row?<button key={id} className="eff-preview" onClick={()=>onInspect?.({src:row.artifact_url,title:label,subtitle:row.prompt_id})}><img loading="lazy" src={row.artifact_url} alt={label}/><span>{label}</span></button>:<span key={label}>Image unavailable</span>;})}</div><details><summary>Prompt</summary><p>{f.prompt}</p></details></article>)}</div>{!view?.failures?.length&&<p>No observed negative preference pairs.</p>}<details><summary>Invalid final outputs · {(view?.generation_failures??[]).length}</summary>{(view?.generation_failures??[]).map(f=><p key={f.case+f.pipeline_id}>{short(f.pipeline_id)} · {f.category} · {f.reason}</p>)}</details></section>
    <details><summary>Methodology and limitations</summary>{report.limitations.map(t=><p key={t}>{t}</p>)}</details>
  </section>;
}
