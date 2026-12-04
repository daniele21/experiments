import { useEffect, useId, useState } from 'react';
import type { CSSProperties } from 'react';
import type { DecisionModelSummary, DecisionDatasetSummary } from '../types';
import { bytes, capabilityLabel, milliseconds, percent, score } from '../utils';
import { cockpitDatasets, cockpitMetricValue, type CockpitModels } from './compareCockpitLogic';
import { getHardwareComparability, peakAttribution } from './hardwareEvidence';
import { FittedHeadline } from './FittedHeadline';
import { CleanEvidencePanels } from './CleanEvidencePanels';
import { CleanScatterDetails } from './CleanScatterDetails';
import { activeKeys, chartLabel, plotPoints, togglePinned, scatterContext, contextStatus, contextNeighbor, scatterDomain, taskPresentationHeadline, type PlotMetric } from './presentationLogic';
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

export function InteractiveScatter({ selected, field, metric, clean=false, contextMode=false, showFrontier=false, frontierPointsOnly=false, zoomRegion=false }: { selected: CockpitModels; field: DecisionModelSummary[]; metric: PlotMetric; clean?:boolean; contextMode?:boolean; showFrontier?:boolean; frontierPointsOnly?:boolean; zoomRegion?:boolean }) {
  const context=contextMode?scatterContext(field,selected,metric):null;
  const points = context?.points??plotPoints(field,metric);
  const revealed=Boolean(context?.eligible&&showFrontier);
  const lineVisible=revealed&&!frontierPointsOnly;
  const lowerNeighbor=context?contextNeighbor(context,selected[1].model_signature,'lower'):undefined;
  const neighbor=lineVisible?lowerNeighbor:undefined;
  const clipId=useId();
  const [hovered,setHovered] = useState<string|null>(null);
  const [pinned,setPinned] = useState<string[]>([]);
  // Reveal the comparison without rebuilding the chart or changing the axes.
  useEffect(()=>{setHovered(null);setPinned([])},[contextMode,showFrontier,frontierPointsOnly,zoomRegion]);
  const focusPoints=zoomRegion&&contextMode?points.filter(p=>selected.some(m=>m.model_signature===p.model.model_signature)||p.model.model_signature===lowerNeighbor?.model.model_signature):[];
  const domain=scatterDomain(points,metric,focusPoints);
  const visiblePoints=points.filter(p=>p.x>=domain.minX&&p.x<=domain.maxX&&p.quality>=domain.minY&&p.quality<=domain.maxY);
  const active = activeKeys(hovered,pinned,visiblePoints.map(p=>p.model.model_signature));
  const shown = active.length ? active.map(key=>points.find(p=>p.model.model_signature===key)!.model) : selected;
  const min=domain.minX,max=domain.maxX;
  const x=(value:number)=>74+(value-min)/Math.max(Number.EPSILON,max-min)*542;
  const y=(quality:number)=>294-(quality-domain.minY)/Math.max(Number.EPSILON,domain.maxY-domain.minY)*260;
  const ordered=[...visiblePoints].sort((a,b)=>Number(selected.some(m=>m.model_signature===a.model.model_signature))-Number(selected.some(m=>m.model_signature===b.model.model_signature)));
  const toggle=(key:string,multi:boolean)=>setPinned(previous=>togglePinned(previous,key,multi));
  const cross=active.length===1?points.find(p=>p.model.model_signature===active[0]):undefined;
  const colorFor=(m:DecisionModelSummary)=>neighbor?.model.model_signature===m.model_signature&&!selected.some(s=>s.model_signature===m.model_signature)?'#f6b85f':modelColor(m,selected);
  const crossColor=cross?colorFor(cross.model):'#fff';
  const reset=()=>{setPinned([]);setHovered(null)};
  const xBadge=cross?Math.max(112,Math.min(570,x(cross.x))):0;
  // Place short labels in deterministic, non-overlapping slots, leaving hit
  // circles untouched. When no slot fits, keep the letter and full detail.
  const labelRects:{x:number;y:number;w:number;h:number}[]=[];
  const labelModels=neighbor&&!selected.some(m=>m.model_signature===neighbor.model.model_signature)?[...selected,neighbor.model]:selected;
  const labels=clean?labelModels.flatMap<{model:DecisionModelSummary;box:{x:number;y:number;w:number;h:number}|null;cx:number;cy:number;label:string;index:number}>((m,index)=>{
    const point=points.find(p=>p.model.model_signature===m.model_signature);
    if(!point)return [];
    const cx=x(point.x),cy=y(point.quality),label=chartLabel(m),w=label.length*8.6+10,h=21;
    const boxes=[{x:cx-w/2,y:cy-35},{x:cx-w/2,y:cy+16},{x:cx-w-16,y:cy-10},{x:cx+16,y:cy-10},
      ...[cy+42,cy-62,cy+74,cy-94].flatMap(yy=>[Math.max(76,Math.min(626-w,cx-w/2)),Math.max(76,cx-w-35),Math.min(626-w,cx+35)].map(xx=>({x:xx,y:yy})))].map(r=>({...r,w,h}));
    const box=boxes.find(r=>r.x>=76&&r.x+r.w<=626&&r.y>=(context?35:4)&&r.y+r.h<=291&&
      labelRects.every(b=>r.x+r.w+3<=b.x||b.x+b.w+3<=r.x||r.y+r.h+3<=b.y||b.y+b.h+3<=r.y)&&
      visiblePoints.every(p=>x(p.x)<r.x-10||x(p.x)>r.x+r.w+10||y(p.quality)<r.y-10||y(p.quality)>r.y+r.h+10));
    if(!box){
      // A dense chart may have no safe inline slot. The permanent legend
      // still names every protagonist and draws a leader to that actual point.
      if(index<selected.length&&context)return [{model:m,box:null,cx,cy,label,index}];
      return [];
    }
    labelRects.push(box);return [{model:m,box,cx,cy,label,index}];
  }):[];
  return <div className={"mcb-presentation-plot"+(clean?" mp-clean-plot":"")} data-testid={'presentation-scatter-'+metric} data-context-eligible={context?String(context.eligible):undefined} data-frontier-visible={String(revealed)} data-frontier-line-visible={String(lineVisible)} data-cohort-size={points.length} data-visible-points={visiblePoints.length} data-zoom-region={String(Boolean(zoomRegion&&contextMode))} onKeyDown={e=>{if(e.key==="Escape")reset()}}>
    <div className="mp-plot-heading"><div>{!clean&&<h3>{metric==='speed'?'Quality × Latency':'Quality × Peak process RSS'}</h3>}<p>{context?(zoomRegion?visiblePoints.length+'/'+points.length+' points shown · zoom · full cohort retained':points.length+' points · one per measured '+(context.eligible?'local configuration':'configuration · frontier unavailable'))+' · '+(metric==='speed'?'log P50':'RSS GiB'):metric==='speed'?'Observed P50 · logarithmic scale':'Sampled process memory · GiB'}</p></div>{!clean&&<button type="button" className="mp-reset" onClick={reset}>Reset focus</button>}</div>
    {points.length<2?<p className="mp-empty">Not enough measured points.</p>:<svg className="mp-scatter" viewBox="0 0 640 352" role="group" aria-label="Interactive model scatterplot">
      <defs><clipPath id={clipId}><rect x="74" y="34" width="542" height="260"/></clipPath></defs>
      {[0,1,2,3,4].map(i=>domain.minY+(domain.maxY-domain.minY)*i/4).map(v=><g key={v}><line x1="74" x2="616" y1={y(v)} y2={y(v)} className="mp-grid"/>{(!clean||!cross||Math.abs(y(v)-y(cross.quality))>18)&&<text x="64" y={y(v)+5} textAnchor="end">{zoomRegion?Number(v.toFixed(1)):v}</text>}</g>)}
      {[0,1,2,3,4].map(i=>{const v=min+(max-min)*i/4;return <g key={i}><line x1={x(v)} x2={x(v)} y1="34" y2="294" className="mp-grid"/>{(!clean||!cross||Math.abs(x(v)-xBadge)>65)&&<text x={x(v)} y="316" textAnchor="middle">{metric==='speed'?milliseconds(10**v):v.toFixed(1)}</text>}</g>})}
      <path d="M74 34V294H616" className="mp-axis"/>
      {context&&<g className="mp-context-legend" pointerEvents="none">
        {selected.map((m,i)=><g key={m.model_signature} transform={'translate('+(76+i*(selected.length===3?178:210))+' 14)'}><circle r="5" fill={modelColor(m,selected)}/><text x="10" y="4" style={{fill:modelColor(m,selected)}}>{['A','B','C'][i]} · {chartLabel(m)}</text></g>)}
        {selected.length===2&&<text x="616" y="18" textAnchor="end">{revealed?'Ring = non-dominated':'Gray = others'}</text>}
      </g>}
      {lineVisible&&context&&context.efficient.length>1&&<polyline data-testid="context-frontier-line" clipPath={"url(#"+clipId+")"} points={context.efficient.map(p=>x(p.x)+','+y(p.quality)).join(' ')} stroke="#b8c5d6" strokeWidth="2" strokeDasharray="5 5" fill="none" pointerEvents="none"/>}
      {clean&&cross&&<g pointerEvents="none"><path d={"M74 "+y(cross.quality)+"H"+x(cross.x)+"V294"} stroke={crossColor} strokeDasharray="4 5" fill="none"/><rect x="26" y={y(cross.quality)-11} width="46" height="22" rx="4" fill={crossColor}/><text x="49" y={y(cross.quality)+5} textAnchor="middle" className="mp-axis-badge">{score(cross.quality)}</text><rect x={xBadge-45} y="300" width="90" height="22" rx="4" fill={crossColor}/><text x={xBadge} y="316" textAnchor="middle" className="mp-axis-badge">{metric==="speed"?milliseconds(cross.value):cross.x.toFixed(1)+" GiB"}</text></g>}
      <text x="345" y="344" textAnchor="middle">{metric==='speed'?'Observed P50 latency →':'Peak process RSS (GiB) →'}</text>
      <text transform="translate(18 164) rotate(-90)" textAnchor="middle">Quality score ↑</text>
      {ordered.map(p=>{
        const m=p.model,key=m.model_signature,focused=active.includes(key),slot=selected.findIndex(s=>s.model_signature===key),chosen=slot>=0,c=modelColor(m,selected);
        const status=revealed&&context?contextStatus(context,key):null;
        const adjacent=neighbor?.model.model_signature===key;
        const pointColor=colorFor(m);
        return <g key={key} role="button" tabIndex={0} aria-label={'Inspect '+m.model_key} aria-pressed={pinned.includes(key)}
          onPointerEnter={()=>setHovered(key)} onPointerLeave={()=>{if(!clean)setHovered(null)}} onFocus={()=>setHovered(key)} onBlur={()=>{if(!clean)setHovered(null)}}
          onClick={e=>toggle(key,e.ctrlKey||e.metaKey||e.shiftKey)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle(key,e.ctrlKey||e.metaKey||e.shiftKey)} if(e.key==='Escape'){setHovered(null);setPinned([])}}}>
          {focused&&<>{!clean&&<line x1={x(p.x)} x2={x(p.x)} y1={y(p.quality)} y2="294" stroke={c} strokeDasharray="4 5" pointerEvents="none"/>}<circle cx={x(p.x)} cy={y(p.quality)} r="15" fill={c} opacity=".2" pointerEvents="none"/></>}
          {status==='efficient'&&<circle cx={x(p.x)} cy={y(p.quality)} r={chosen?14:9} stroke="#b8c5d6" strokeWidth="1.5" fill="none" pointerEvents="none"/>}
          <circle cx={x(p.x)} cy={y(p.quality)} r={clean&&chosen?10:adjacent?7:focused?8:chosen?7:4} fill={pointColor} opacity={contextMode?(chosen||focused||adjacent?1:status==="efficient" ? .9 : .45):active.length && !focused ? .28 : chosen || focused ? 1 : .6} stroke={focused?'#fff':'none'} strokeWidth="2" pointerEvents="none"/>
          {clean&&chosen&&<text x={x(p.x)} y={y(p.quality)+4} textAnchor="middle" className="mp-point-letter" pointerEvents="none">{["A","B","C"][slot]}</text>}
          <circle cx={x(p.x)} cy={y(p.quality)} r="13" fill="transparent" pointerEvents="all" data-testid={'scatter-point-'+key} data-model-key={m.model_key} data-context-status={status??undefined} data-context-neighbor={adjacent?"lower":undefined} data-selected-slot={chosen?['A','B','C'][slot]:undefined}/>
        </g>
      })}
      {labels.map(({model,box,cx,cy,label,index})=>{
        const color=neighbor?.model.model_signature===model.model_signature&&!selected.some(m=>m.model_signature===model.model_signature)?'#f6b85f':modelColor(model,selected);
        return box?<g key={model.model_signature} data-testid={'scatter-label-'+model.model_signature} pointerEvents="none"><line x1={cx} y1={cy} x2={box.x+box.w/2} y2={box.y+box.h/2} stroke={color} opacity=".7"/><rect x={box.x} y={box.y} width={box.w} height={box.h} rx="4" fill="#111820" stroke={color} opacity=".95"/><text x={box.x+box.w/2} y={box.y+15} textAnchor="middle" className="mp-selected-label" style={{fill:color}}>{label}</text></g>
          :<path key={model.model_signature} data-testid={'scatter-label-'+model.model_signature} d={'M'+(76+index*(selected.length===3?178:210))+' 21 L'+cx+' '+cy} stroke={color} opacity=".65" strokeDasharray="3 4" fill="none" pointerEvents="none"/>;
      })}
    </svg>}
    {clean?<CleanScatterDetails shown={shown} selected={selected} metric={metric} color={colorFor} context={context} revealed={revealed}/>:<><div className="mp-focus-details" aria-live="polite" data-testid="scatter-focus-details">
      {shown.map(m=><div key={m.model_signature} data-testid={'scatter-focus-'+m.model_signature} className="mp-focus-model" style={{'--mp-model':modelColor(m,selected)} as CSSProperties}>
        <strong>{m.model_key}</strong>
        <div className="mp-metric-line"><span>Quality <b>{display(m,'quality')}</b></span><span>P50 <b>{display(m,'speed')}</b></span><span>Peak RSS <b>{display(m,'memory')}</b></span></div>
        <small>{m.quality_coverage_datasets}/{m.quality_total_datasets} observed dataset IDs · {m.observed_case_count} observed cases</small>
      </div>)}
    </div>
    <div className="mp-point-shortcuts" aria-label="Selected model focus">{selected.map(m=>{const key=m.model_signature,available=points.some(p=>p.model.model_signature===key);return <button key={key} type="button" disabled={!available} aria-pressed={pinned.includes(key)} style={{borderColor:modelColor(m,selected)}} onPointerEnter={()=>available&&setHovered(key)} onPointerLeave={()=>setHovered(null)} onFocus={()=>available&&setHovered(key)} onBlur={()=>setHovered(null)} onClick={e=>toggle(key,e.ctrlKey||e.metaKey||e.shiftKey)}>{m.model_key}</button>})}</div>
    <p className="mp-foot">Hover or keyboard focus to inspect. Click to pin; Ctrl/⌘/Shift-click to compare up to three. Latency and RSS are observational, not hardware-normalized.</p></>}
  </div>;
}

export function PresentationPanel({selected,field,datasetRows,view,fixture,clean=false,page=null,initialTask=null,headline=null,emphasis=null,contextMode=false,showFrontier=false,frontierPointsOnly=false,zoomRegion=false,spotlight=false}: {selected:CockpitModels;field:DecisionModelSummary[];datasetRows:DecisionDatasetSummary[];view:PresentationView;fixture:boolean;clean?:boolean;page?:string|null;initialTask?:string|null;headline?:string|null;emphasis?:string|null;contextMode?:boolean;showFrontier?:boolean;frontierPointsOnly?:boolean;zoomRegion?:boolean;spotlight?:boolean}) {
  const report=cockpitDatasets(selected,datasetRows);
  const hardware=getHardwareComparability(selected);
  const samePolicy=selected.every(m=>m.quality_policy_id===selected[0].quality_policy_id);
  const [focus,setFocus]=useState<string|null>(null);
  const rows=focus?report.datasets.filter(r=>r.key===focus):report.datasets;
  const metricRows = view==='resources'?(['memory'] as const):(['quality','speed','reliability'] as const);
  const contextual=clean&&contextMode&&(view==='latency'||view==='memory');
  const contextEvidence=contextual?scatterContext(field,selected,view==='memory'?'memory':'speed'):null;
  const bothOnFrontier=Boolean(contextEvidence?.eligible&&selected.length===2&&selected.every(m=>contextStatus(contextEvidence!,m.model_signature)==='efficient'));
  const spotlightTask=spotlight&&view==='capabilities'?report.datasets.find(r=>r.key===initialTask):undefined;
  if(clean)return <section className="mcb-presentation mp-clean" data-testid="mcb-presentation" data-view={view} data-clean="true" data-emphasis={emphasis??undefined} data-model-a={selected[0].model_key} data-model-b={selected[1].model_key} data-model-c={selected[2]?.model_key}>
    <header className="mp-clean-header"><small>{fixture?'FIXTURE PREVIEW · NOT MEASURED DATA':'MODEL CAPABILITY BENCHMARK · CURRENT'}</small><FittedHeadline text={headline?.trim().slice(0,80)||(spotlightTask?taskPresentationHeadline(spotlightTask,selected):null)||(contextual?(showFrontier&&contextEvidence?.eligible?(frontierPointsOnly?'Non-dominated configurations':bothOnFrontier?'Both models are on the frontier':'Observed Pareto frontier'):'Where do these models stand?'):null)||({latency:'Quality × Latency',memory:'Quality × Peak RSS',capabilities:'Task performance',metrics:'Measured trade-offs',resources:'Resource evidence',evidence:'Evidence coverage'})[view]}/>{fixture&&<span data-testid="presentation-fixture" className="mp-warning">Fixture preview</span>}</header>
    {view==='latency'||view==='memory'?<InteractiveScatter key={view} selected={selected} field={field} metric={view==='latency'?'speed':'memory'} clean contextMode={contextual} showFrontier={showFrontier} frontierPointsOnly={frontierPointsOnly} zoomRegion={zoomRegion}/>:<CleanEvidencePanels key={view+'|'+page+'|'+initialTask} selected={selected} datasetRows={datasetRows} view={view} page={page} initialTask={initialTask} spotlight={spotlight} emphasis={emphasis}/>}
    <footer className="mp-clean-footer"><b>{report.shared}/{report.union} shared scored task pairs · {samePolicy?'Same reported policy':'Different policies'}</b><span>{contextual?(contextEvidence?.eligible?'Same CURRENT snapshot and reported quality/result policy. Coverage and hardware may differ; frontier is descriptive.':'Frontier unavailable: selected models must have measured local results and the same reported quality/result policy.'):'Coverage and case counts may differ; scores are not equivalence evidence. Latency and RSS are observed, not hardware-normalized.'}</span></footer>
  </section>;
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
    {view==='evidence'&&<div className="mp-evidence"><strong>{report.shared}/{report.union}</strong><h3>Shared scored task pairs</h3><p>{samePolicy?'Same reported quality policy':'Different quality policies'}. {selected.every(m=>m.quality_coverage_complete)?'Complete reported coverage.':'Incomplete quality coverage.'}</p><p>{hardware.detail}</p><p>Equal sample counts alone do not prove matched case identities.</p></div>}
    <footer className="mp-footer">Observed results · {report.shared}/{report.union} shared scored task pairs · {samePolicy?'Same reported quality policy':'Different quality policies'}</footer>
  </section>;
}
