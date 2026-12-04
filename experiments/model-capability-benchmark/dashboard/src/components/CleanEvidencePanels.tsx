import { useState } from 'react';
import type { DecisionModelSummary, DecisionDatasetSummary } from '../types';
import { cockpitDatasets, cockpitMetricValue, type CockpitModels } from './compareCockpitLogic';
import { observedDifferences, presentationName, presentationPage, editorialTasks, taskPresentationLabel } from './presentationLogic';
import { peakAttribution, getHardwareComparability } from './hardwareEvidence';
import { milliseconds, percent, score } from '../utils';

type CleanView='capabilities'|'metrics'|'resources'|'evidence';
const colors=['#818cf8','#39bfa3','#f6b85f'];
const letters=['A','B','C'];
const metricValue=(m:DecisionModelSummary,key:'quality'|'speed'|'memory'|'reliability')=>{
  const v=cockpitMetricValue(m,key);
  return v==null?'—':key==='quality'?score(v):key==='speed'?milliseconds(v):key==='reliability'?percent(v):(v/1024**3).toFixed(1)+' GiB';
};
const signed=(v:number|null,unit:string)=>v==null?'—':(v>0?'+':'')+v.toFixed(1)+unit;
export function CleanModelLegend({selected}:{selected:CockpitModels}){
  return <div className="mp-clean-legend">{selected.map((m,i)=><div key={m.model_signature} title={m.model_key}><i style={{background:colors[i]}}/><span data-director-fit="legend-model-name">{letters[i]} · {presentationName(m)}</span></div>)}</div>;
}

export function CleanEvidencePanels({selected,datasetRows,view,page,initialTask,spotlight=false,emphasis=null}:{
  selected:CockpitModels;datasetRows:DecisionDatasetSummary[];view:CleanView;page:string|null;initialTask:string|null;spotlight?:boolean;emphasis?:string|null;
}){
  const report=cockpitDatasets(selected,datasetRows);
  const perPage=4;
  const pageIndex=presentationPage(page,report.datasets.length,perPage);
  const visible=editorialTasks(report.datasets).slice(pageIndex*perPage,(pageIndex+1)*perPage);
  const [focus,setFocus]=useState<string|null>(initialTask);
  const active=visible.find(row=>row.key===focus);
  const pair=selected.length===2?observedDifferences(selected[1],selected[0]):null;
  const host=getHardwareComparability(selected);
  const samePolicy=selected.every(m=>m.quality_policy_id===selected[0].quality_policy_id);
  const sameCounts=report.sharedSameMetricEqualCounts;
  const task=spotlight&&view==='capabilities'?report.datasets.find(r=>r.key===initialTask):undefined;
  const accuracyCount=(v:number|null,count:number,metric:string|null)=>{const correct=v==null?NaN:v*count/100;return metric==='final_answer_accuracy'&&Number.isInteger(count)&&count>0&&Math.abs(correct-Math.round(correct))<1e-8?Math.round(correct):null};
  if(spotlight&&view==='capabilities')return <div className="mp-clean-spotlight" data-testid="clean-capabilities" data-spotlight="true">
    {task?<section data-testid={'clean-task-'+task.key} data-dataset-key={task.key} className="mp-spotlight-card">
      <div className="mp-spotlight-caption"><h3 data-director-fit="task-label">{taskPresentationLabel(task)}</h3><span data-director-fit="dataset-id">{task.dataset}</span></div>
      <div className="mp-spotlight-models" data-model-count={selected.length}>
        {selected.map((m,i)=><div className="mp-spotlight-model" key={m.model_signature} title={m.model_key}>
          <div className="mp-spotlight-model-heading"><strong data-director-fit="model-name" style={{color:colors[i]}}>{letters[i]} · {presentationName(m)}</strong><b data-director-fit="task-score" style={{color:colors[i]}}>{task.values[i]==null?'—':score(task.values[i])+(task.metrics[i]==='final_answer_accuracy'?'%':'')}</b></div>
          <div className="mp-spotlight-track"><i style={{background:colors[i],width:Math.max(0,Math.min(100,task.values[i]??0))+'%'}}/></div>
          <p data-director-fit="task-count">{accuracyCount(task.values[i],task.samples[i],task.metrics[i])!==null?accuracyCount(task.values[i],task.samples[i],task.metrics[i])+'/'+task.samples[i]+' correct':task.samples[i]+' cases · normalized score / 100'}</p>
        </div>)}
      </div>
      <div className="mp-spotlight-conclusion" data-emphasis={emphasis==='task_delta'?'true':undefined}><strong data-director-fit="task-delta">{selected.length===2&&task.sameMetric&&task.equalSampleCounts&&task.signatureAligned?'B − A: '+signed(task.values[1]!-task.values[0]!,' pts'):'Observed scores'}</strong><p data-director-fit="task-caveat">{task.sameMetric&&task.equalSampleCounts&&task.signatureAligned?'Same metric and case counts; matched case IDs not verified.':'Missing or mismatched evidence; compare cautiously.'}</p></div>
    </section>:<p data-testid="spotlight-unavailable">Requested task unavailable.</p>}
  </div>;
  return <div className={'mp-clean-evidence-body mp-clean-'+view} data-testid={'clean-'+view}>
    <CleanModelLegend selected={selected}/>
    {view==='capabilities'&&<>
      <div className="mp-clean-task-list" data-model-count={selected.length} role="group" aria-label="Dataset comparisons">
        {visible.map(row=><div key={row.key} className={'mp-clean-task'+(active?.key===row.key?' focused':'')} data-testid={'clean-task-'+row.key} data-dataset-key={row.key} data-same-metric={String(row.sameMetric)} data-equal-counts={String(row.equalSampleCounts)}
          role="button" tabIndex={0} aria-pressed={active?.key===row.key} aria-label={'Inspect '+taskPresentationLabel(row)+' · '+row.dataset}
          onPointerEnter={()=>setFocus(row.key)} onFocus={()=>setFocus(row.key)} onClick={()=>setFocus(row.key)}
          onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setFocus(row.key)}if(e.key==='Escape')setFocus(null)}}>
          <div className="mp-clean-task-heading"><strong>{taskPresentationLabel(row)}</strong><small>{row.dataset}</small></div>
          <div className="mp-clean-task-bars">{row.values.map((v,i)=><div key={i} className="mp-clean-bar-row"><span>{letters[i]}</span><div className="mp-clean-track"><i style={{background:colors[i],width:v==null?'0%':Math.max(0,Math.min(100,v))+'%'}}/></div><b>{v==null?'—':score(v)}</b></div>)}</div>
        </div>)}
        {!visible.length&&<p>No scored dataset evidence available.</p>}
      </div>
      <section className="mp-clean-task-detail" data-testid="clean-task-detail" aria-live="polite">
        {active?<><div className="mp-clean-task-caption"><b>{taskPresentationLabel(active)}</b><span>{active.dataset}</span></div>
          <div className="mp-clean-task-values" style={{gridTemplateColumns:'repeat('+selected.length+', minmax(0,1fr))'}}>{active.values.map((v,i)=><div key={i}><span>{letters[i]} · {active.samples[i]} cases</span><strong style={{color:colors[i]}}>{v==null?'—':score(v)}</strong></div>)}</div>
          <p>{selected.length===2&&active.sameMetric&&active.signatureAligned?'B − A: '+signed(active.values[1]!-active.values[0]!,' pts'):'Scores as reported; no matched metric delta'} · {!active.signatureAligned?'Selected cells include a different model signature.':active.sameMetric&&active.equalSampleCounts?'Same metric, equal counts; case IDs not verified.':'Missing scores, metric mismatch or unequal counts; compare cautiously.'}</p>
        </>:<><div className="mp-clean-task-caption"><b>{report.shared}/{report.union} shared scored task pairs</b><span>One task = capability × dataset. Stronger evidence first.</span></div><p>Page {pageIndex+1}/{Math.max(1,Math.ceil(report.datasets.length/perPage))} · {visible.length} displayed datasets · common 0–100 bar scale</p></>}
      </section>
    </>}
    {view==='metrics'&&<div className="mp-clean-metric-list">{(['quality','speed','reliability'] as const).map(metric=><section className="mp-clean-metric-section" key={metric} data-testid={'clean-metric-'+metric}><h3>{metric==='quality'?'Aggregate quality':metric==='speed'?'Observed P50 latency':'Observed failure rate'}</h3><div className="mp-clean-task-values" style={{gridTemplateColumns:'repeat('+selected.length+', minmax(0,1fr))'}}>{selected.map((m,i)=><div key={m.model_signature}><span>{letters[i]}</span><strong style={{color:colors[i]}}>{metricValue(m,metric)}</strong></div>)}</div>{pair&&metric!=='reliability'&&<p>B − A: {metric==='quality'?signed(pair.qualityPoints,' pts'):signed(pair.latencyPercent,'% relative to A')}</p>}</section>)}</div>}
    {view==='resources'&&<div className="mp-clean-resource-body">
      <section className="mp-clean-resource-values"><h3>Sampled peak process RSS</h3>{selected.map((m,i)=>{const v=cockpitMetricValue(m,'memory'),max=Math.max(1,...selected.map(s=>cockpitMetricValue(s,'memory')??0));return <div className="mp-clean-resource-row" key={m.model_signature}><div><span data-director-fit="resource-model-name" title={m.model_key}>{letters[i]} · {presentationName(m)}</span><strong style={{color:colors[i]}}>{metricValue(m,'memory')}</strong></div><div className="mp-clean-track"><i style={{background:colors[i],width:v==null?'0%':100*v/max+'%'}}/></div></div>})}{pair&&<p className={emphasis==='memory_difference'?'mp-rss-emphasis':undefined} data-director-fit="rss-delta">B − A: {signed(pair.memoryGiB,' GiB')}{emphasis==='memory_difference'&&cockpitMetricValue(selected[0],'memory')!=null&&cockpitMetricValue(selected[1],'memory')!=null?' · '+signed((cockpitMetricValue(selected[1],'memory')!/cockpitMetricValue(selected[0],'memory')!-1)*100,'%'):''}</p>}</section>
      <section className="mp-clean-hosts"><h3>Host & measurement scope</h3>{selected.map((m,i)=>{const at=peakAttribution(m);return <div key={m.model_signature}><b style={{color:colors[i]}}>{letters[i]} · {at.environment?.cpu_model??'Host unknown'}</b><span>{at.provenance} · {m.resource_summary?.scope??'Scope unknown'}</span></div>})}<p>{host.status==='matched'?'Reported peak-run host specifications match. Runtime and load may still differ.':host.status==='mismatch'?'Different reported peak-run hosts; descriptive comparison only.':'Peak-run hardware or measurement scope not fully comparable.'}</p></section>
    </div>}
    {view==='evidence'&&<div className="mp-clean-coverage-body">
      <section><strong>{report.shared}/{report.union}</strong><h3>Shared scored task pairs</h3><div className="mp-clean-coverage-track"><i style={{width:report.union?report.shared/report.union*100+'%':'0%'}}/></div><p>One task = capability × dataset. {sameCounts} pairs share the same metric and equal positive case counts; case IDs not verified.</p></section>
      <section><h3>Scored task pairs by model</h3>{selected.map((m,i)=><div className="mp-clean-coverage-row" key={m.model_signature}><span>{letters[i]} · {presentationName(m)}</span><b data-testid={"scored-task-count-"+i} style={{color:colors[i]}}>{report.scoredByModel[i]}/{report.union}</b><small>{m.quality_coverage_datasets}/{m.quality_total_datasets} observed dataset IDs · {m.observed_case_count} cases</small></div>)}</section>
      <p>{samePolicy?'Same reported quality policy.':'Different reported quality policies.'} {selected.every(m=>m.quality_coverage_complete)?'Complete capability score coverage.':'Incomplete capability score coverage.'} {report.signatureMismatchCount>0?report.signatureMismatchCount+' task pairs include a different model signature. ':''}No equivalence or universal winner is inferred.</p>
    </div>}
  </div>;
}
