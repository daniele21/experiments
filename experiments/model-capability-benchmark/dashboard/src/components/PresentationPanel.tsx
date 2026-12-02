import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { DecisionModelSummary, DecisionDatasetSummary } from '../types';
import { bytes, capabilityLabel, milliseconds, percent, score } from '../utils';
import { cockpitDatasets, cockpitMetricValue, type CockpitModels } from './compareCockpitLogic';
import { getHardwareComparability, peakAttribution } from './hardwareEvidence';
import { activeKeys, plotPoints, togglePinned, type PlotMetric } from './presentationLogic';
import './presentation.css';

export const PRESENTATION_VIEWS = ['latency','memory','capabilities','metrics','resources','evidence'] as const;
export type PresentationView = typeof PRESENTATION_VIEWS[number];
export function presentationView(value: string | null): PresentationView | null {
  return PRESENTATION_VIEWS.find(v => v === value) ?? null;
}
const COLORS = ['#818cf8','#39bfa3','#f6b85f'];
const modelColor = (model: DecisionModelSummary, selected: CockpitModels) => COLORS[selected.findIndex(m => m.model_signature === model.model_signature)] ?? '#a1afc0';
const display = (model: DecisionModelSummary, metric: 'quality'|'speed'|'memory'|'reliability') => {
  const value = cockpitMetricValue(model, metric);
  return value == null ? '—' : metric === 'quality' ? score(value) : metric === 'speed' ? milliseconds(value) : metric === 'memory' ? bytes(value) : percent(value);
};

export function InteractiveScatter({ selected, field, metric }: { selected: CockpitModels; field: DecisionModelSummary[]; metric: PlotMetric }) {
  const points = plotPoints(field,metric);
  const [hovered,setHovered] = useState<string|null>(null);
  const [pinned,setPinned] = useState<string[]>([]);
  const active = activeKeys(hovered,pinned,points.map(p=>p.model.model_signature));
  const shown = active.length ? active.map(key=>points.find(p=>p.model.model_signature===key)!.model) : selected;
  const xs=points.map(p=>p.x);
  const lo=metric==='memory'?0:Math.min(...xs);
  const hi=Math.max(...xs);
  const span=Math.max(.15,hi-lo);
  const min=metric==='memory'?0:lo-span*.1,max=hi+span*.15;
  const x=(value:number)=>74+(value-min)/Math.max(.01,max-min)*542;
  const y=(quality:number)=>294-quality/100*260;
  const ordered=[...points].sort((a,b)=>Number(selected.some(m=>m.model_signature===a.model.model_signature))-Number(selected.some(m=>m.model_signature===b.model.model_signature)));
  const toggle=(key:string,multi:boolean)=>setPinned(previous=>togglePinned(previous,key,multi));
  return <div className="mcb-presentation-plot" data-testid={'presentation-scatter-'+metric}>
    <div className="mp-plot-heading"><div><h3>{metric==='speed'?'Quality × Latency':'Quality × Peak process RSS'}</h3><p>{metric==='speed'?'Observed P50 · logarithmic scale':'Sampled process memory · GiB'}</p></div><button type="button" className="mp-reset" onClick={()=>{setPinned([]);setHovered(null)}}>Reset focus</button></div>
    {points.length<2?<p className="mp-empty">Not enough measured points.</p>:<svg className="mp-scatter" viewBox="0 0 640 352" role="group" aria-label="Interactive model scatterplot">
      {[0,25,50,75,100].map(v=><g key={v}><line x1="74" x2="616" y1={y(v)} y2={y(v)} className="mp-grid"/><text x="64" y={y(v)+5} textAnchor="end">{v}</text></g>)}
      {[0,1,2,3,4].map(i=>{const v=min+(max-min)*i/4;return <g key={i}><line x1={x(v)} x2={x(v)} y1="34" y2="294" className="mp-grid"/><text x={x(v)} y="316" textAnchor="middle">{metric==='speed'?milliseconds(10**v):v.toFixed(1)}</text></g>})}
      <path d="M74 34V294H616" className="mp-axis"/>
      <text x="345" y="344" textAnchor="middle">{metric==='speed'?'Observed P50 latency →':'Peak process RSS (GiB) →'}</text>
      <text transform="translate(18 164) rotate(-90)" textAnchor="middle">Quality score ↑</text>
      {ordered.map(p=>{
        const m=p.model,key=m.model_signature,focused=active.includes(key),slot=selected.findIndex(s=>s.model_signature===key),chosen=slot>=0,c=modelColor(m,selected);
        return <g key={key} role="button" tabIndex={0} aria-label={'Inspect '+m.model_key} aria-pressed={pinned.includes(key)}
          onPointerEnter={()=>setHovered(key)} onPointerLeave={()=>setHovered(null)} onFocus={()=>setHovered(key)} onBlur={()=>setHovered(null)}
          onClick={e=>toggle(key,e.ctrlKey||e.metaKey||e.shiftKey)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle(key,e.ctrlKey||e.metaKey||e.shiftKey)} if(e.key==='Escape'){setHovered(null);setPinned([])}}}>
          {focused&&<><line x1={x(p.x)} x2={x(p.x)} y1={y(p.quality)} y2="294" stroke={c} strokeDasharray="4 5" pointerEvents="none"/><circle cx={x(p.x)} cy={y(p.quality)} r="15" fill={c} opacity=".2" pointerEvents="none"/></>}
          <circle cx={x(p.x)} cy={y(p.quality)} r={focused?8:chosen?7:4} fill={c} opacity={active.length && !focused ? .28 : chosen || focused ? 1 : .6} stroke={focused?'#fff':'none'} strokeWidth="2" pointerEvents="none"/>
          <circle cx={x(p.x)} cy={y(p.quality)} r="13" fill="transparent" pointerEvents="all" data-testid={'scatter-point-'+key} data-model-key={m.model_key} data-selected-slot={chosen?['A','B','C'][slot]:undefined}/>
        </g>
      })}
    </svg>}
    <div className="mp-focus-details" aria-live="polite" data-testid="scatter-focus-details">
      {shown.map(m=><div key={m.model_signature} data-testid={'scatter-focus-'+m.model_signature} className="mp-focus-model" style={{'--mp-model':modelColor(m,selected)} as CSSProperties}>
        <strong>{m.model_key}</strong>
        <div className="mp-metric-line"><span>Quality <b>{display(m,'quality')}</b></span><span>P50 <b>{display(m,'speed')}</b></span><span>Peak RSS <b>{display(m,'memory')}</b></span></div>
        <small>{m.quality_coverage_datasets}/{m.quality_total_datasets} scored datasets · {m.observed_case_count} observed cases</small>
      </div>)}
    </div>
    <div className="mp-point-shortcuts" aria-label="Selected model focus">{selected.map(m=>{const key=m.model_signature,available=points.some(p=>p.model.model_signature===key);return <button key={key} type="button" disabled={!available} aria-pressed={pinned.includes(key)} style={{borderColor:modelColor(m,selected)}} onPointerEnter={()=>available&&setHovered(key)} onPointerLeave={()=>setHovered(null)} onFocus={()=>available&&setHovered(key)} onBlur={()=>setHovered(null)} onClick={e=>toggle(key,e.ctrlKey||e.metaKey||e.shiftKey)}>{m.model_key}</button>})}</div>
    <p className="mp-foot">Hover or keyboard focus to inspect. Click to pin; Ctrl/⌘/Shift-click to compare up to three. Latency and RSS are observational, not hardware-normalized.</p>
  </div>;
}

export function PresentationPanel({selected,field,datasetRows,view,fixture}: {selected:CockpitModels;field:DecisionModelSummary[];datasetRows:DecisionDatasetSummary[];view:PresentationView;fixture:boolean}) {
  const report=cockpitDatasets(selected,datasetRows);
  const hardware=getHardwareComparability(selected);
  const samePolicy=selected.every(m=>m.quality_policy_id===selected[0].quality_policy_id);
  const [focus,setFocus]=useState<string|null>(null);
  const rows=focus?report.datasets.filter(r=>r.key===focus):report.datasets;
  const metricRows = view==='resources'?(['memory'] as const):(['quality','speed','reliability'] as const);
  return <section className="mcb-presentation" data-testid="mcb-presentation" data-view={view}>
    <header className="mp-header"><small>MODEL CAPABILITY BENCHMARK · CURRENT</small><h2>{({latency:'Quality and speed',memory:'Quality and memory',capabilities:'Different task strengths',metrics:'Measured trade-offs',resources:'Resource evidence',evidence:'Evidence coverage'})[view]}</h2></header>
    {fixture&&<div className="mp-warning" data-testid="presentation-fixture">Fixture preview · not measured data</div>}
    <div className="mp-legend">{selected.map((m,i)=><div key={m.model_signature}><i style={{background:COLORS[i]}}/><b>{["A","B","C"][i]}</b> {m.model_key}</div>)}</div>
    {(view==='latency'||view==='memory')?<InteractiveScatter key={view} selected={selected} field={field} metric={view==='latency'?'speed':'memory'}/>:null}
    {view==='capabilities'&&<div className="mp-datasets">
      <div className="mp-dataset-controls"><button type="button" onClick={()=>setFocus(null)}>All tasks</button><select aria-label="Focus dataset" value={focus??''} onChange={e=>setFocus(e.target.value||null)}><option value="">All tasks</option>{report.datasets.map(r=><option key={r.key} value={r.key}>{capabilityLabel(r.capability)} · {r.dataset}</option>)}</select></div>
      {rows.map(r=><article key={r.key} data-testid={'presentation-dataset-'+r.key}><h3>{capabilityLabel(r.capability)}</h3><small>{r.dataset}</small>{r.values.map((v,i)=><div className="mp-bar-line" key={i}><span>{['A','B','C'][i]}</span><div className="mp-bar"><i style={{background:COLORS[i],width:v==null?'0%':Math.max(0,Math.min(100,v))+'%'}}/></div><b>{v==null?'—':score(v)}</b><small>{r.samples[i]} cases</small></div>)}{(!r.shared||new Set(r.samples).size>1)&&<small className="mp-warning">Missing score or unequal case counts · compare cautiously</small>}</article>)}
    </div>}
    {(view==='metrics'||view==='resources')&&<div className="mp-measured">{metricRows.map(metric=><article key={metric}><h3>{({quality:'Aggregate quality',speed:'Observed P50 latency',memory:'Peak process RSS',reliability:'Observed failure rate'})[metric]}</h3>{selected.map((m,i)=><div className="mp-value-row" key={m.model_signature}><span style={{color:COLORS[i]}}>{m.model_key}</span><b>{display(m,metric)}</b>{metric==='memory'&&<small>{peakAttribution(m).environment?.cpu_model??'Host unknown'} · {peakAttribution(m).provenance}</small>}</div>)}</article>)}{view==='resources'&&<p className="mp-foot">{hardware.detail} RSS is sampled process memory, not total unified memory.</p>}</div>}
    {view==='evidence'&&<div className="mp-evidence"><strong>{report.shared}/{report.union}</strong><h3>Shared scored datasets</h3><p>{samePolicy?'Same reported quality policy':'Different quality policies'}. {selected.every(m=>m.quality_coverage_complete)?'Complete reported coverage.':'Incomplete quality coverage.'}</p><p>{hardware.detail}</p><p>Equal sample counts alone do not prove matched case identities.</p></div>}
    <footer className="mp-footer">Observed results · {report.shared}/{report.union} shared scored datasets · {samePolicy?'Same reported quality policy':'Different quality policies'}</footer>
  </section>;
}
