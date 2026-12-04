import type { DecisionModelSummary } from '../types';
import { cockpitMetricValue, type CockpitModels } from './compareCockpitLogic';
import { milliseconds, score } from '../utils';
import { observedDifferences, presentationName, presentationPair, contextStatus, contextDominator, contextNeighbor, chartLabel, type ContextEvidence, type PlotMetric } from './presentationLogic';

const signed=(value:number|null,digits=1,suffix='')=>value==null?'—':(Math.abs(value)<.5*10**-digits?'':value>0?'+':'')+(Math.abs(value)<.5*10**-digits?0:value).toFixed(digits)+suffix;
const measured=(m:DecisionModelSummary,metric:'quality'|'speed'|'memory')=>{
  const v=cockpitMetricValue(m,metric);
  return v==null?'—':metric==='quality'?score(v):metric==='speed'?milliseconds(v):(v/1024**3).toFixed(1)+' GiB';
};
const delta=(m:DecisionModelSummary,r:DecisionModelSummary,metric:PlotMetric)=>{
  const d=observedDifferences(m,r);
  return metric==='speed'?signed(d.latencyPercent,1,'%'):signed(d.memoryGiB,1,' GiB');
};
export function CleanScatterDetails({shown,selected,metric,color,context=null,revealed=false}:{
  shown:DecisionModelSummary[];selected:CockpitModels;metric:PlotMetric;color:(model:DecisionModelSummary)=>string;context?:ContextEvidence|null;revealed?:boolean;
}){
  const single=shown.length===1;
  const model=shown[0];
  const neighbor=revealed&&context?contextNeighbor(context,selected[1].model_signature,'lower'):undefined;
  const label=(m:DecisionModelSummary)=>{const slot=selected.findIndex(s=>s.model_signature===m.model_signature);return (slot>=0?['A','B','C'][slot]+' · ':neighbor?.model.model_signature===m.model_signature?'Adjacent · ':'')+presentationName(m)};
  const isNeighbor=single&&neighbor?.model.model_signature===model.model_signature&&!selected.some(m=>m.model_signature===model.model_signature);
  const pair=isNeighbor?{reference:selected[1],compared:model}:presentationPair(selected,shown);
  const reference=pair?.reference;
  const compared=pair?.compared;
  const differences=reference&&compared?observedDifferences(compared,reference):null;
  const absoluteLatency=differences?.latencyMs==null?'—':(differences.latencyMs<0?'−':differences.latencyMs>0?'+':'')+milliseconds(Math.abs(differences.latencyMs));
  const metricLabel=metric==='speed'?'Observed P50':'Peak process RSS';
  const otherMetric=metric==='speed'?'memory':'speed';
  const otherLabel=metric==='speed'?'Peak process RSS':'Observed P50';
  const status=(m:DecisionModelSummary)=>context?contextStatus(context,m.model_signature):'unavailable';
  const dominator=single&&revealed&&context?contextDominator(context,model.model_signature):undefined;
  const next=single&&revealed&&context?contextNeighbor(context,model.model_signature,'lower'):undefined;
  const nextDelta=next?observedDifferences(next.model,model):null;
  const bothEfficient=Boolean(revealed&&context&&selected.length===2&&selected.every(m=>contextStatus(context,m.model_signature)==='efficient'));
  const stateLabel=(m:DecisionModelSummary)=>status(m)==='efficient'?'Non-dominated':status(m)==='dominated'?'Dominated':'Unclassified';
  return <section className={'mp-clean-details '+(single?'single':'comparison')+(context?' mp-context-details':'')} data-testid="scatter-focus-details" aria-live="polite">
    {single?<div className="mp-clean-single" data-testid={'scatter-focus-'+model.model_signature}>
      <div className="mp-clean-model-title" title={model.model_key}><i style={{background:color(model)}}/><strong data-director-fit="scatter-model-name">{label(model)}</strong></div>
      <div className="mp-clean-kpis"><div><span>Quality score</span><b>{measured(model,'quality')}</b></div><div><span>{metricLabel}</span><b>{measured(model,metric)}</b></div></div>
      {reference&&compared?<div className="mp-clean-delta"><strong>{delta(compared,reference,metric)}</strong><span>{metricLabel} · {presentationName(compared)} vs {presentationName(reference)}{metric==='speed'?' · '+absoluteLatency:''}<br/>Quality difference: {signed(differences?.qualityPoints??null,1,' pts')}</span></div>:<div className="mp-clean-delta"><strong>{measured(model,otherMetric)}</strong><span>{otherLabel}</span></div>}
      <div className="mp-clean-meta"><span>{otherLabel} <b>{measured(model,otherMetric)}</b></span><span>{model.observed_case_count} cases · {model.quality_coverage_datasets}/{model.quality_total_datasets} observed dataset IDs</span>{context&&<span>{[model.quantization,model.runtime_key].filter(Boolean).join(' · ')||'Configuration metadata unavailable'}{revealed?' · '+stateLabel(model):''}</span>}{dominator&&<span>Dominating config: {chartLabel(dominator.model)}</span>}{next&&nextDelta&&!isNeighbor&&<span>Next lower {metric==='speed'?'P50':'RSS'}: {chartLabel(next.model)} · {metric==='speed'?signed(nextDelta.latencyPercent,1,'%'):signed(nextDelta.memoryGiB,1,' GiB')} · {signed(nextDelta.qualityPoints,1,' pts')}</span>}</div>
    </div>:<>
      <div className="mp-clean-comparison-grid" style={{gridTemplateColumns:'repeat('+shown.length+', minmax(0,1fr))'}}>
        {shown.map(m=><div key={m.model_signature} data-testid={'scatter-focus-'+m.model_signature} className="mp-clean-model-column">
          <div className="mp-clean-model-title" title={m.model_key}><i style={{background:color(m)}}/><strong data-director-fit="scatter-model-name">{label(m)}</strong></div>
          <div className="mp-clean-column-value"><span>Quality score</span><b>{measured(m,'quality')}</b></div>
          <div className="mp-clean-column-value"><span>{metricLabel}</span><b>{measured(m,metric)}</b></div>
          <div className="mp-clean-column-meta">{otherLabel} · {measured(m,otherMetric)}<br/>{m.observed_case_count} cases · {m.quality_coverage_datasets}/{m.quality_total_datasets} dataset IDs{revealed&&<><br/><b>{stateLabel(m)}</b></>}</div>
        </div>)}
      </div>
      {reference&&compared&&differences?<div className="mp-clean-delta"><strong>{delta(compared,reference,metric)}</strong><span>{metricLabel} · {presentationName(compared)} vs {presentationName(reference)}{metric==='speed'?' · '+absoluteLatency:''}<br/>Quality difference: {signed(differences.qualityPoints,1,' pts')}{revealed&&context&&<><br/>{bothEfficient?'Both selected models are non-dominated.':context.efficient.length+'/'+context.points.length+' non-dominated in observed cohort'}</>}</span></div>:null}
    </>}
  </section>;
}
