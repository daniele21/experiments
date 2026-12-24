import { useState } from 'react';
import type { FrontierPoint } from '../types';
import { recalculateFrontier } from './frontierSelection';
import { configurationPresentation, familyPresentation } from '../modelPresentation';
import { familyLayout } from './frontierFamilyLayout';
import { FamilyCloudLayer, FamilyCloudTitles, familyColor } from './FrontierFamilyVisuals';
import { milliseconds, score } from '../utils';
import './presentation.css';

const chartLabel=(point:FrontierPoint)=>configurationPresentation(point).label;

export type CleanFrontierMetric='parameters_b'|'artifact_size_bytes'|'peak_rss_bytes'|'latency_p50_ms';
const metricLabels:Record<CleanFrontierMetric,string>={parameters_b:'Parameters',artifact_size_bytes:'Artifact size',peak_rss_bytes:'Peak process RSS',latency_p50_ms:'Response time (P50)'};
const flags:Record<CleanFrontierMetric,'pareto_parameters'|'pareto_artifact_size'|'pareto_peak_rss'|'pareto_latency'>={parameters_b:'pareto_parameters',artifact_size_bytes:'pareto_artifact_size',peak_rss_bytes:'pareto_peak_rss',latency_p50_ms:'pareto_latency'};
export function cleanFrontierMetric(value:string|null):CleanFrontierMetric|null {
  return value!==null&&Object.prototype.hasOwnProperty.call(metricLabels,value)?value as CleanFrontierMetric:null;
}
export function CleanFrontier({points,metric,fixture,cohort,headline,showClouds=true,focusedFamily=null}:{points:FrontierPoint[];metric:CleanFrontierMetric;fixture:boolean;cohort:string;headline?:string|null;showClouds?:boolean;focusedFamily?:string|null}){
  const valid=recalculateFrontier(points.filter(p=>typeof p[metric]==='number'&&Number.isFinite(p[metric])&&p[metric]!>0&&typeof p.quality==='number'&&Number.isFinite(p.quality)&&p.quality!>=0&&p.quality!<=100));
  const [focus,setFocus]=useState<string|null>(null);
  const active=valid.find(p=>p.model_signature===focus);
  const efficient=valid.filter(p=>p[flags[metric]]).sort((a,b)=>a[metric]!-b[metric]!||a.quality!-b.quality!);
  const unit=(v:number)=>metric==='parameters_b'?v.toFixed(v>=10?1:2)+'B':metric==='latency_p50_ms'?milliseconds(v):(v/1024**3).toFixed(1)+' GiB';
  const normalized=valid.length>0&&valid.every(p=>p.quality!<=1);
  const quality=(v:number)=>normalized?v.toFixed(2):score(v);
  // Same metric semantics as the analytical frontier: parameters are log-scaled,
  // other resource axes are linear. Pareto flags come from the filtered cohort.
  const transform=(v:number)=>metric==='parameters_b'?Math.log10(v):v;
  const inverse=(v:number)=>metric==='parameters_b'?10**v:v;
  const values=valid.map(p=>transform(p[metric]!));
  const min=values.length?Math.min(...values):0,max=values.length?Math.max(...values):1;
  const pad=max===min?Math.max(Math.abs(min)*.08,.01):(max-min)*.08;
  const lo=metric==='parameters_b'?min-pad:Math.max(0,min-pad),hi=max+pad;
  const x=(p:FrontierPoint)=>74+(transform(p[metric]!)-lo)/Math.max(Number.EPSILON,hi-lo)*542;
  const y=(p:FrontierPoint)=>294-p.quality!/(normalized?1:100)*260;
  const layout=familyLayout(valid.map(point=>({point,x:x(point),y:y(point)})),{left:74,right:630,top:14,bottom:290},showClouds,focusedFamily,focus,p=>p[flags[metric]]);
  return <section className="mcb-presentation mp-clean" data-testid="mcb-frontier-presentation" data-clean="true" data-metric={metric}>
    <header className="mp-clean-header"><small>{fixture?'FIXTURE PREVIEW · NOT MEASURED DATA':'MODEL CAPABILITY BENCHMARK · FRONTIER'}</small><h2>{headline?.trim().slice(0,56)||'Quality vs '+metricLabels[metric]}</h2>{fixture&&<span className="mp-warning" data-testid="presentation-fixture">Fixture preview</span>}</header>
    <div className="mcb-presentation-plot mp-clean-plot" onKeyDown={e=>{if(e.key==='Escape')setFocus(null)}}>
      <div className="mp-plot-heading"><p>{cohort} · {metric==='parameters_b'?'Log scale':'Linear scale'}</p></div>
      {valid.length?<svg className="mp-scatter" viewBox="0 0 640 352" role="group" aria-label="Interactive Pareto frontier">
        {[0,.25,.5,.75,1].map(t=><g key={t}><line x1="74" x2="616" y1={294-t*260} y2={294-t*260} className="mp-grid"/><text x="64" y={299-t*260} textAnchor="end">{quality(t*(normalized?1:100))}</text></g>)}
        {[0,1,2,3,4].map(t=><g key={t}><line x1={74+t*542/4} x2={74+t*542/4} y1="34" y2="294" className="mp-grid"/><text x={74+t*542/4} y="316" textAnchor="middle">{unit(inverse(lo+(hi-lo)*t/4))}</text></g>)}
        <path d="M74 34V294H616" className="mp-axis"/>
        <FamilyCloudLayer layout={layout} focus={focusedFamily}/>
        {efficient.length>1&&<polyline points={efficient.map(p=>x(p)+','+y(p)).join(' ')} stroke="#8190a3" strokeWidth="2" strokeDasharray="5 5" fill="none" pointerEvents="none"/>}
        {active&&<path d={'M74 '+y(active)+'H'+x(active)+'V294'} stroke="#f6b85f" strokeDasharray="4 5" fill="none" pointerEvents="none"/>}
        {valid.map(p=><g key={p.model_signature} role="button" tabIndex={0} aria-label={'Inspect '+chartLabel(p)} aria-pressed={p.model_signature===focus} opacity={focusedFamily!==null&&familyPresentation(p.family,p.model_key).id!==focusedFamily&&p!==active ? .22 : 1}
          onPointerEnter={()=>setFocus(p.model_signature)} onFocus={()=>setFocus(p.model_signature)} onClick={()=>setFocus(p.model_signature)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setFocus(p.model_signature)}if(e.key==='Escape')setFocus(null)}}>
          {p===active&&<circle cx={x(p)} cy={y(p)} r="16" fill="#f6b85f" opacity=".22" pointerEvents="none"/>}
          <circle cx={x(p)} cy={y(p)} r={p===active?9:p[flags[metric]]?7:4} fill={familyColor(p)} opacity={p===active||p[flags[metric]]||focusedFamily===familyPresentation(p.family,p.model_key).id?1:.55} pointerEvents="none"/>
          {layout.labels.get(p.model_signature)&&<text x={layout.labels.get(p.model_signature)!.x} y={layout.labels.get(p.model_signature)!.y} textAnchor={layout.labels.get(p.model_signature)!.anchor} className="mp-family-point-label" pointerEvents="none">{layout.names.get(p.model_signature)}</text>}
          <circle cx={x(p)} cy={y(p)} r="13" fill="transparent" pointerEvents="all" data-testid={'frontier-clean-point-'+p.model_signature} data-model-key={p.model_key}/>
        </g>)}
        <FamilyCloudTitles layout={layout} focus={focusedFamily}/>
        <text x="345" y="344" textAnchor="middle">{metricLabels[metric]} · lower is better →</text><text transform="translate(18 164) rotate(-90)" textAnchor="middle">Quality ↑</text>
      </svg>:<div className="mp-empty">No comparable measurements in this cohort.</div>}
      <section className="mp-clean-details single" data-testid="frontier-clean-details" aria-live="polite">
        {active?<div className="mp-clean-single" data-testid={'frontier-clean-focus-'+active.model_signature}>
          <div className="mp-clean-model-title" title={active.model_key}><i style={{background:'#f6b85f'}}/><strong>{chartLabel(active)}</strong></div>
          <div className="mp-clean-kpis"><div><span>Quality</span><b>{quality(active.quality!)}</b></div><div><span>{metricLabels[metric]}</span><b>{unit(active[metric]!)}</b></div></div>
          <div className="mp-clean-delta"><strong>{active[flags[metric]]?'Efficient':'Dominated'}</strong><span>Observed Pareto state within the selected cohort</span></div>
          <div className="mp-clean-meta"><span>{[active.quantization??'Quantization unknown',configurationPresentation(active).runtime,active.sampling_policy==='model-card'?'Model card sampling':null].filter(Boolean).join(' · ')}</span><span>{active.parameters_b==null?'Parameters unknown':active.parameters_b+'B parameters'}</span></div>
        </div>:<div className="mp-clean-single">
          <div className="mp-clean-model-title"><strong>Observed deployment trade-offs</strong></div>
          <div className="mp-clean-kpis"><div><span>Pareto-efficient</span><b>{efficient.length}</b></div><div><span>Measured configs</span><b>{valid.length}</b></div></div>
          <div className="mp-clean-delta"><strong style={{color:'#39bfa3'}}>Frontier</strong><span>Solid points: best measured trade-offs. Faded points: dominated. The dashed line connects efficient points.</span></div>
          <div className="mp-clean-meta"><span>No universal winner; focus on the resource and quality trade-off.</span></div>
        </div>}
      </section>
    </div>
    <footer className="mp-clean-footer"><b>{efficient.length}/{valid.length} efficient in this measured cohort</b><span>Missing measurements excluded. Observed quality and resources depend on coverage and execution context. Not hardware-normalized.</span></footer>
  </section>;
}
