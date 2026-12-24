import { useState } from 'react';
import { rawOverview } from '../data';
import { PageHeader, AppLink } from '../components/Shell';
import type { CodingRow } from '../types';
import './coding.css';

const families = [['code-generation','Generation'],['algorithmic-reasoning','Algorithms'],['bug-fixing','Bug fixing'],['practical-programming','Practical']] as const;
const dimensions = ['design','maintainability','robustness','requirements','readability','simplicity'];
const axes = [['latency_p50_ms','Inference latency','ms'],['peak_rss_bytes','Peak process RSS','GB'],['artifact_size_bytes','Model size','GB']] as const;
type Axis = typeof axes[number][0];
const pct = (n: number | null | undefined) => n == null ? '—' : (n * 100).toFixed(1)+'%';
const amount = (n: number | null, axis:Axis) => n==null ? '—' : axis==='latency_p50_ms' ? Math.round(n).toLocaleString()+' ms' : (n/1e9).toFixed(2)+' GB';
const colors=['#2563eb','#0d9488','#d97706','#8b5cf6','#db2777','#64748b'];

function Scatter({rows,axis,math=false}:{rows:CodingRow[];axis:Axis;math?:boolean}){
  const valid=rows.filter(r=>r.eligible&&r.functional_score!=null&&(math?r.advanced_math_score!=null:r[axis]!=null&&r[axis]!>0));
  const x = (r:CodingRow) => math ? r.advanced_math_score!*100 : r[axis]!;
  const maximum=math?100:Math.max(...valid.map(x),1)*1.12;
  const px=(v:number)=>52+v/maximum*420;
  const py=(v:number)=>235-v*205;
  const frontier=math?[]:valid.filter(r=>!valid.some(s=>s!==r&&x(s)<=x(r)&&s.functional_score!>=r.functional_score!&&(x(s)<x(r)||s.functional_score!>r.functional_score!))).sort((a,b)=>x(a)-x(b));
  if(!valid.length)return <p className="coding-empty">No aligned measured points for this axis.</p>;
  return <div className="coding-plot"><svg viewBox="0 0 510 285" role="img" aria-label={math?'Advanced math versus coding':'Functional score versus resource metric'}>
    {[0,.25,.5,.75,1].map(t=><g key={t}><line x1="52" x2="472" y1={py(t)} y2={py(t)} stroke="currentColor" opacity=".14"/><text x="44" y={py(t)+4} textAnchor="end" fill="currentColor" fontSize="11">{Math.round(t*100)}%</text></g>)}
    {[0,.25,.5,.75,1].map(t=><text key={t} x={px(maximum*t)} y="252" fill="currentColor" fontSize="11" textAnchor="middle">{math?Math.round(t*100)+'%':axis==='latency_p50_ms'?Math.round(maximum*t).toLocaleString():(maximum*t/1e9).toFixed(1)}</text>)}
    {frontier.length>1&&<path d={frontier.map((r,i)=>(i?'L':'M')+px(x(r))+' '+py(r.functional_score!)).join(' ')} stroke="#0d9488" strokeWidth="2" fill="none" strokeDasharray="5 4"/>}
    {valid.map((r,i)=><g key={r.run_id+r.model_signature}><circle cx={px(x(r))} cy={py(r.functional_score!)} r={7} fill={colors[i%colors.length]} stroke="white" strokeWidth="1.5"><title>{r.model_key}: {pct(r.functional_score)}, {math?pct(r.advanced_math_score):amount(r[axis],axis)}</title></circle></g>)}
    <text x="262" y="275" textAnchor="middle" fill="currentColor" fontSize="12">{math?'Advanced v1 math score':axes.find(a=>a[0]===axis)?.[1]+' ('+axes.find(a=>a[0]===axis)?.[2]+')'}</text>
    <text x="13" y="130" transform="rotate(-90 13 130)" textAnchor="middle" fill="currentColor" fontSize="12">Functional score</text>
  </svg><div className="coding-legend">{valid.map((r,i)=><span key={r.run_id+r.model_signature}><i style={{background:colors[i%colors.length]}}/>{r.model_key}</span>)}</div></div>;
}

export function CodingPage(){
  const data=rawOverview.coding;
  const [profile,setProfile]=useState('advanced');
  const [axis,setAxis]=useState<Axis>('latency_p50_ms');
  const [hidden,setHidden]=useState<string[]>([]);
  const rows=(data?.rows??[]).filter(r=>r.profile===profile);
  const aligned=rows.filter(r=>r.eligible);
  const shown=aligned.filter(r=>!hidden.includes(r.model_signature));
  return <>
    <PageHeader title="Coding capability" description="Objective Python execution, static diagnostics and a blinded, independently versioned code review. Separate from the 300-case Advanced v1 score."/>
    <div className="coding-page">
      <section className="coding-controls">
        <label>Profile <select value={profile} onChange={e=>{setProfile(e.target.value);setHidden([])}}><option value="advanced">Full · 60 cases</option><option value="smoke">Smoke · 12 cases (diagnostic)</option></select></label>
        <span>{shown.length} aligned configurations · {rows.length-aligned.length} non-aligned</span>
      </section>
      {!aligned.length?<section className="coding-panel"><h2>No aligned coding results yet</h2><p>Prepare the pinned public datasets, validate the sandbox and run the coding companion. No mock scores, no missing values replaced by zero.</p><AppLink href="/benchmarks">Advanced v1 methodology</AppLink></section>:<>
        <section className="coding-panel"><h2>Outcome and engineering quality</h2><p>Pass@1 is primary. Engineering means apply only to reviewed code; qualified rate is unavailable if any otherwise-correct solution lacks a review.</p>
          <div className="coding-select">{aligned.map(r=><label key={r.model_signature}><input type="checkbox" checked={!hidden.includes(r.model_signature)} onChange={()=>setHidden(old=>old.includes(r.model_signature)?old.filter(x=>x!==r.model_signature):[...old,r.model_signature])}/>{r.model_key}</label>)}</div>
          <div className="coding-table"><table><thead><tr><th>Model / configuration</th><th>Pass@1</th><th>Engineering</th><th>Qualified</th><th>Reviewed / eligible</th><th>Inference p50</th></tr></thead><tbody>
            {shown.map(r=><tr key={r.model_signature}><td><AppLink href={'/runs/'+encodeURIComponent(r.run_id)}>{r.model_key}</AppLink><small>{r.quantization??''} · {r.evaluated}/{r.planned} cases</small></td><td><strong>{pct(r.functional_score)}</strong>{r.ci95&&<small>95% CI {pct(r.ci95[0])}–{pct(r.ci95[1])}</small>}</td><td>{pct(r.engineering_score)}</td><td>{pct(r.qualified_rate)}<small>{r.qualified_known}/{r.evaluated} known</small></td><td>{r.reviewed}/{r.judge_eligible}</td><td>{amount(r.latency_p50_ms,'latency_p50_ms')}</td></tr>)}
          </tbody></table></div>
        </section>
        <section className="coding-grid">
          <div className="coding-panel"><h2>Functional matrix</h2><div className="coding-table"><table><thead><tr><th>Model</th>{families.map(([k,label])=><th key={k}>{label}</th>)}</tr></thead><tbody>{shown.map(r=><tr key={r.model_signature}><td>{r.model_key}</td>{families.map(([k])=><td key={k} style={{background:r.families[k]?.score==null?'transparent':'color-mix(in srgb, #16a34a '+Math.round(r.families[k].score!*45)+'%, transparent)'}}>{pct(r.families[k]?.score)}<small>n={r.families[k]?.n??0}</small></td>)}</tr>)}</tbody></table></div></div>
          <div className="coding-panel"><h2>Difficulty and failures</h2><div className="coding-table"><table><thead><tr><th>Model</th><th>Medium</th><th>Hard</th><th>Challenge</th><th>Syntax</th><th>Runtime error</th><th>Timeout</th></tr></thead><tbody>{shown.map(r=><tr key={r.model_signature}><td>{r.model_key}</td>{['medium','hard','challenge'].map(d=><td key={d}>{pct(r.difficulties[d]?.score)}</td>)}<td>{pct(r.syntax_valid_rate)}</td><td>{pct(r.runtime_error_rate)}</td><td>{pct(r.timeout_rate)}</td></tr>)}</tbody></table></div></div>
          <div className="coding-panel"><h2>Quality × resources</h2><label>Horizontal axis <select value={axis} onChange={e=>setAxis(e.target.value as Axis)}>{axes.map(([k,label])=><option key={k} value={k}>{label}</option>)}</select></label><p>Dashed line: nondominated configurations within the visible cohort. Resource observations may span hosts; latency and RSS are not controlled hardware comparisons.</p><Scatter rows={shown} axis={axis}/></div>
          <div className="coding-panel"><h2>Coding × Advanced math</h2><p>Only exact model identities with an aligned Advanced v1 math score. Observational; different workloads.</p><Scatter rows={shown} axis={axis} math/></div>
        </section>
        <section className="coding-panel"><h2>Review rubric and static diagnostics</h2><p>Judge: {data?.judge_model} · {data?.rubric} · qualification threshold {pct(data?.qualified_threshold)} and no blocking issue. Scores reflect reviewed samples only.</p><div className="coding-table"><table><thead><tr><th>Model</th>{dimensions.map(d=><th key={d}>{d}</th>)}<th>Complexity</th><th>Static risk flags</th></tr></thead><tbody>{shown.map(r=><tr key={r.model_signature}><td>{r.model_key}<small>{r.reviewed} reviews</small></td>{dimensions.map(d=><td key={d}>{pct(r.dimensions[d])}</td>)}<td>{r.complexity?.toFixed(1)??'—'}</td><td>{r.static_risk_count?.toFixed(1)??'—'}</td></tr>)}</tbody></table></div><p>Static flags are heuristic diagnostics, not a security certification. Judge token usage and latency are tracked separately from candidate inference.</p></section>
      </>}
      {rows.some(r=>!r.eligible)&&<section className="coding-panel"><h2>Non-aligned evidence</h2><p>Different configuration, incomplete evidence or mixed generations. Excluded from the comparisons above.</p><div className="coding-table"><table><thead><tr><th>Model</th><th>Run</th><th>Cases</th><th>Observed Pass@1</th></tr></thead><tbody>{rows.filter(r=>!r.eligible).map(r=><tr key={r.run_id+r.model_signature}><td>{r.model_key}</td><td><AppLink href={'/runs/'+encodeURIComponent(r.run_id)}>{r.run_id}</AppLink></td><td>{r.evaluated}/{r.planned??'—'}</td><td>{pct(r.functional_score)}</td></tr>)}</tbody></table></div></section>}
      <section className="coding-panel"><h2>Dataset lineage</h2><p>40 selected public tasks (HumanEval+ / MBPP+, LiveCodeBench, BigCodeBench) and 20 MCB-authored tasks. These are adapted pilot slices, not official upstream leaderboard scores. Difficulty is provisional.</p><p><strong>Advanced v1 stays unchanged.</strong> Coding has independent benchmark signatures and coverage. Promotion to Advanced v2 requires reference validation and judge calibration.</p></section>
    </div>
  </>;
}
