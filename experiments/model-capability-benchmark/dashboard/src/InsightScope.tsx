import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import { comparisonScopes } from './data';
import type { ScopeId } from './insights';
import { emptyFilters, type InsightFilters } from './insightFilters';

const ScopeContext=createContext<{scopeId:ScopeId;setScopeId:(v:ScopeId)=>void;filters:InsightFilters;setFilters:(v:InsightFilters)=>void}>({scopeId:'core',setScopeId:()=>{},filters:emptyFilters(),setFilters:()=>{}});
export function InsightScopeProvider({children}:{children:ReactNode}){
  const [scopeId,setScopeId]=useState<ScopeId>(()=>{
    const requested=new URLSearchParams(location.search||location.hash.split('?')[1]||'').get('scope');
    if(requested==='core'||requested==='advanced'||requested==='advanced-v2'||requested==='advanced-v2-extended')return requested;
    try{const saved=sessionStorage.getItem('mcb-suite');return saved==='advanced'||saved==='advanced-v2'||saved==='advanced-v2-extended'?saved:'core'}catch{return 'core'}
  });
  const [bySuite,setBySuite]=useState<Record<ScopeId,InsightFilters>>({core:emptyFilters(),advanced:emptyFilters(),"advanced-v2":emptyFilters(),"advanced-v2-extended":emptyFilters()});
  useEffect(()=>{try{sessionStorage.setItem('mcb-suite',scopeId)}catch{/* file/private browsing */}},[scopeId]);
  return <ScopeContext.Provider value={{scopeId,setScopeId,filters:bySuite[scopeId],setFilters:v=>setBySuite(prev=>({...prev,[scopeId]:v}))}}>{children}</ScopeContext.Provider>;
}
export function useInsightScope(){
  const {scopeId,setScopeId,filters,setFilters}=useContext(ScopeContext);
  return {scopeId,setScopeId,scope:comparisonScopes[scopeId],filters,setFilters};
}
/** Deep links (?model=, ?cap=) may target the other suite: switch to it once, then render. */
export function useScopeFromQuery():{ready:boolean;scopeId:ScopeId}{
  const {scopeId,setScopeId}=useInsightScope();
  const [target]=useState<ScopeId|null>(()=>{
    const q=new URLSearchParams(location.search||location.hash.split('?')[1]||'');
    const model=q.get('model'),cap=q.get('cap');
    const owns=(id:ScopeId)=>{const s=comparisonScopes[id];return (!model||s.decision.model_summaries.some(m=>m.model_signature===model||m.model_key===model))&&(!cap||Object.hasOwn(s.expected_cases,cap));};
    if(!model&&!cap||owns(scopeId))return null;
    return (['core','advanced','advanced-v2','advanced-v2-extended'] as const).find(owns)??null;
  });
  useEffect(()=>{if(target&&target!==scopeId)setScopeId(target);},[target,scopeId,setScopeId]);
  return {ready:!target||target===scopeId,scopeId};
}
export function SuiteSelector(){
  const {scopeId,setScopeId,scope}=useInsightScope();
  return <div className="ins-suite"><div className="ins-suite-switch" role="group" aria-label="Benchmark suite">
    {(['core','advanced','advanced-v2','advanced-v2-extended'] as const).map(s=><button type="button" key={s} aria-pressed={scopeId===s} onClick={()=>setScopeId(s)}>{s==='core'?'Core':'Advanced'} <span>{s==='core'?'v3':s==='advanced-v2'?'v2':s==='advanced-v2-extended'?'v2 XL':'v1'}</span></button>)}
  </div><span className="ins-suite-meta">{Object.values(scope.expected_cases).reduce((a,b)=>a+b,0)} cases / configuration · {scope.decision.model_summaries.length} comparable</span></div>;
}
