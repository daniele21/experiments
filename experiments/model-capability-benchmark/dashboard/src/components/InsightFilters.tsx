import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react';
import type { ComparisonScope } from '../types';
import { caseOptions, emptyFilters, matches, type FilterResult, type InsightFilters } from '../insightFilters';
import { familyPresentation, configurationOptionLabel } from '../modelPresentation';
import { capabilityLabel } from '../utils';

export type Option={value:string;label:string};
export function MultiSelect({name,options,values,onChange,unavailable}:{name:string;options:Option[];values:string[];onChange:(v:string[])=>void;unavailable?:string}){
  const [open,setOpen]=useState(false),[query,setQuery]=useState('');
  const ref=useRef<HTMLDivElement>(null),button=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!open)return;
    const close=(e:PointerEvent)=>{if(!ref.current?.contains(e.target as Node))setOpen(false)};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){setOpen(false);button.current?.focus();}};
    document.addEventListener('pointerdown',close);document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape);};
  },[open]);
  const all=[...options,...values.filter(v=>!options.some(o=>o.value===v)).map(value=>({value,label:value+' (outside current scope)'}))];
  const shown=all.filter(o=>o.label.toLowerCase().includes(query.toLowerCase()));
  const active=values.length>0;
  return <div className="ins-multi" ref={ref}>
    <span className="ins-multi-label">{name}</span>
    <button ref={button} className={'ins-multi-trigger '+(active?'active':'')} aria-expanded={open} aria-label={name+': '+(active?values.length+' selected':'All')} disabled={!all.length} title={!all.length?unavailable:undefined} onClick={()=>{setOpen(!open);setQuery('')}}>
      <span>{active?values.length===1?all.find(o=>o.value===values[0])?.label:values.length+' selected':all.length?'All':'Unavailable'}</span><ChevronDown size={14}/>
    </button>
    {open&&<div className="ins-multi-menu" role="group" aria-label={'Select '+name.toLowerCase()}>
      {all.length>7&&<label className="ins-multi-search"><Search size={14}/><input autoFocus aria-label={'Search '+name.toLowerCase()} placeholder="Search..." value={query} onChange={e=>setQuery(e.target.value)}/></label>}
      <button className="ins-multi-all" aria-pressed={!active} onClick={()=>onChange([])}>All {name.toLowerCase()} <span>{!active?'✓':''}</span></button>
      <div className="ins-multi-options">{shown.map(o=><label key={o.value}><input type="checkbox" checked={values.includes(o.value)} onChange={e=>onChange(e.target.checked?[...values,o.value]:values.filter(v=>v!==o.value))}/><span>{o.label}</span></label>)}{!shown.length&&<small>No matches</small>}</div>
      <div className="ins-multi-footer"><small>Choose any combination</small><button onClick={()=>{setOpen(false);button.current?.focus()}}>Done</button></div>
    </div>}
  </div>;
}
export function InsightFilterBar({base,candidate,filters,setFilters,result}:{base:ComparisonScope;candidate:ComparisonScope;filters:InsightFilters;setFilters:(f:InsightFilters)=>void;result:FilterResult}){
  const models=candidate.decision.model_summaries;
  const families=[...new Set(models.map(m=>m.family??'unknown'))].sort().map(value=>({value,label:familyPresentation(value,value).name}));
  const availableModels=models.filter(m=>matches(filters.families,m.family??'unknown'));
  const modelOptions=availableModels.map(m=>({value:m.model_signature,label:configurationOptionLabel(m,availableModels)})).sort((a,b)=>a.label.localeCompare(b.label,undefined,{numeric:true}));
  const options=caseOptions(candidate,filters);
  const fields:Array<{key:keyof InsightFilters;name:string;options:Option[];unavailable?:string}>=[
    {key:'families',name:'Families',options:families},
    {key:'models',name:'Model configurations',options:modelOptions},
    {key:'capabilities',name:'Benchmark types',options:Object.keys(base.expected_cases).map(value=>({value,label:capabilityLabel(value)}))},
    {key:'difficulties',name:'Difficulty',options:options.difficulties.map(value=>({value,label:value})),unavailable:'Requires aligned case-level evidence'},
    {key:'datasets',name:'Datasets',options:options.datasets.map(value=>({value,label:value})),unavailable:'Requires aligned case-level evidence'},
    {key:'caseTypes',name:'Case types',options:options.caseTypes.map(value=>({value,label:value.replace('family:','Family · ').replace('challenge:','Challenge · ')})),unavailable:'Requires case metadata from updated projection'},
  ];
  const change=(key:keyof InsightFilters,values:string[])=>{
    const f={...filters,[key]:values};
    // Remove incompatible model selections when families change; no hidden selection outside the visible family.
    if(key==='families')f.models=f.models.filter(id=>models.some(m=>m.model_signature===id&&matches(values,m.family??'unknown')));
    setFilters(f);
  };
  const n=Object.values(result.scope.expected_cases).reduce((a,b)=>a+b,0);
  const count=Object.values(filters).reduce((a,v)=>a+v.length,0);
  const [open,setOpen]=useState(false);
  const ref=useRef<HTMLElement>(null);
  // The panel floats over the page: close it on outside click or Escape so the chart stays usable.
  useEffect(()=>{
    if(!open)return;
    const onDown=(e:MouseEvent)=>{if(ref.current&&!ref.current.contains(e.target as Node))setOpen(false);};
    const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape')setOpen(false);};
    document.addEventListener('mousedown',onDown);document.addEventListener('keydown',onKey);
    return ()=>{document.removeEventListener('mousedown',onDown);document.removeEventListener('keydown',onKey);};
  },[open]);
  return <section ref={ref} className={'ins-global-filter'+(open?' open':'')} aria-label="Shared analysis filters">
    <div className="ins-global-filter-head">
      <button className={'ins-filter-toggle'+(count?' active':'')} aria-expanded={open} onClick={()=>setOpen(!open)}><SlidersHorizontal size={14}/> Filters{count?` · ${count}`:''}<ChevronDown size={14} className={open?'flip':''}/></button>
      <div className="ins-filter-status"><strong>{result.scope.decision.model_summaries.length} configuration{result.scope.decision.model_summaries.length===1?'':'s'} · {n} cases each</strong><span>{result.caseSlice?'Diagnostic accuracy on matched selected cases (not the official suite score).':filters.capabilities.length?'Equal-weight score of the selected capabilities.':'Aligned suite scores (recorded sampling policies).'}{result.excluded?' '+result.excluded+' configurations lack complete matching evidence.':''}</span></div>
      {count>0&&<button className="ins-btn" onClick={()=>setFilters(emptyFilters())}>Reset</button>}
    </div>
    {count>0&&<div className="ins-filter-chips">{fields.flatMap(f=>filters[f.key].map(v=><button key={f.key+v} onClick={()=>change(f.key,filters[f.key].filter(x=>x!==v))} aria-label={'Remove '+(f.options.find(o=>o.value===v)?.label??v)}><span>{f.name}:</span> {f.options.find(o=>o.value===v)?.label??v}<X size={12}/></button>))}</div>}
    {result.issue&&<p className="ins-filter-warning" role="status">{result.issue}</p>}
    {open&&<div className="ins-filter-panel">
      <div className="ins-global-grid">{fields.map(f=><MultiSelect key={f.key} name={f.name} options={f.options} values={filters[f.key]} onChange={v=>change(f.key,v)} unavailable={f.unavailable}/>)}</div>
      {!options.difficulties.length&&<p className="ins-filter-warning">Difficulty and dataset filters require case-level evidence. Reproject saved runs to unlock them; historical results remain in the archive.</p>}
      {!!options.difficulties.length&&!options.caseTypes.length&&<p className="ins-filter-warning">Case types require updated metadata projection. Difficulty and dataset filtering are available.</p>}
      <div className="ins-filter-panel-foot"><span>Results update live behind this panel.</span><button className="ins-btn" onClick={()=>setOpen(false)}>Done</button></div>
    </div>}
  </section>;
}
