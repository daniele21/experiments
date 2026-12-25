import { useMemo, useState } from 'react';
import { comparisonScopes } from '../data';
import { AppLink, PageHeader } from '../components/Shell';
import { capabilityLabel, milliseconds, percent, points, score } from '../utils';
import { paired, reasoningAudit } from '../comparisonScopes';
import { configurationPresentation, evidenceHref } from '../modelPresentation';
import type { ComparisonScope } from '../types';
import './methodology.css';

const WHY:Record<string,string>={
  missing_or_different_lineage:'Missing or different lineage',
  incomplete_cases:'Incomplete case coverage',
  incomplete_or_duplicate_evidence:'Incomplete or duplicate evidence',
  mixed_generation:'Mixed generation budgets',
  sample_identity_mismatch:'Different sample identities',
  missing_or_inconsistent_metric_evidence:'Missing or inconsistent primary metric evidence',
  unverified_v2_evidence:'Unverified v2 sample identities or technical failure',
  unverified_configuration_evidence:'Unverified configuration evidence or technical failure',
  reproject_required:'Reprojection required for comparable aggregate',
};

function ScopeEvidence({scope}:{scope:ComparisonScope}){
  const models=scope.decision.model_summaries;
  const ranked=[...models].sort((a,b)=>(b.overall_quality_score??-1)-(a.overall_quality_score??-1));
  const [a,setA]=useState(ranked[0]?.model_signature??'');
  const [b,setB]=useState(ranked[1]?.model_signature??'');
  const [showExcluded,setShowExcluded]=useState(false);
  const capabilities=Object.keys(scope.expected_cases);
  const comparisons=useMemo(()=>capabilities.map(cap=>{
    const left=scope.binary_evidence.find(e=>e.capability_id===cap&&e.model_signature===a);
    const right=scope.binary_evidence.find(e=>e.capability_id===cap&&e.model_signature===b);
    return {cap,left,right,result:left&&right&&a!==b?paired(left,right):null};
  }),[scope,a,b]);
  const excluded=scope.coverage.filter(c=>!c.eligible);
  const audit=reasoningAudit(scope);
  return <>
    <section className="analysis-card cohort-card">
      <div className="cohort-kpis">
        <div><small>Comparable configurations</small><strong>{ranked.length}</strong></div>
        <div><small>Excluded from ranking</small><strong>{excluded.length}</strong></div>
        <div><small>Cases per model</small><strong>{Object.values(scope.expected_cases).reduce((a,b)=>a+b,0)}</strong></div>
      </div>
      {scope.legacy_snapshot&&<p className="cohort-note">Published aggregate only. Reproject original runs to verify sample identities and unlock case-level confidence intervals.</p>}
      {ranked.some(m=>m.source_model_signature)&&<p className="cohort-note">Same Advanced workload and sample IDs. Requested reasoning budgets and publisher sampling are shown separately; cross-policy comparisons are observational.</p>}
      <h2>Aligned quality and latency</h2>
      <p>Only complete configurations on the fixed benchmark signatures and profile. No score is pooled across suites. Latency reflects the recorded hardware and runtime; it is not a hardware-normalized model speed.</p>
      {ranked.length?<div className="cohort-table"><table><thead><tr><th>Model</th><th>Quality / 100</th><th>P50</th><th>P95</th><th>Cases</th></tr></thead>
        <tbody>{ranked.map(m=><tr key={m.model_signature}><td><AppLink href={evidenceHref(m)}>{configurationPresentation(m).label}</AppLink></td>
          <td>{score(m.overall_quality_score)}</td><td>{milliseconds(m.latency_p50_ms)}</td><td>{milliseconds(m.latency_p95_ms)}</td><td>{m.observed_case_count}</td></tr>)}</tbody></table></div>
        :<div className="empty-visual">No complete {scope.scope} evidence yet. Run the fixed profile and publish to populate this view.</div>}
      <AppLink href={'/frontier?scope='+scope.scope}>View this suite’s Pareto frontier →</AppLink>
    </section>
    {!!excluded.length&&<section className="analysis-card cohort-card">
      <button type="button" className="cohort-button" onClick={()=>setShowExcluded(!showExcluded)}>{showExcluded?'Hide':'Show'} excluded configurations ({excluded.length})</button>
      {showExcluded&&<div className="cohort-table"><table><thead><tr><th>Model</th><th>Aligned capabilities</th><th>Why excluded</th></tr></thead>
        <tbody>{excluded.map(c=><tr key={c.model_signature}><td><AppLink href={evidenceHref(c)}>{configurationPresentation(c).label}</AppLink></td><td>{c.matched_capabilities}/{c.expected_capabilities}</td>
          <td>{c.issues.map(i=>capabilityLabel(i.capability_id)+': '+(WHY[i.reason]??i.reason)+(i.observed!=null?' ('+i.observed+'/'+i.expected+')':'')).join('; ')}</td></tr>)}</tbody></table></div>}
    </section>}
    {!!audit.length&&<section className="analysis-card cohort-card"><h2>Reasoning control audit</h2>
      <p>These requested thinking levels have identical quality and generated-token totals on every capability. This is not proof of a runtime bug; inspect the effective backend controls before interpreting the configurations as different reasoning budgets.</p>
      {audit.map(w=><p key={w.aLabel+w.bLabel}>{w.aLabel} ↔ {w.bLabel} · {w.cases} cases</p>)}
    </section>}
    <section className="analysis-card cohort-card">
      <h2>Paired evidence and difficulty</h2>
      <p>Same sample IDs only. 95% Wilson intervals describe binary case scores; paired bootstrap (2,000 resamples) and exact McNemar compare two models. Score intervals on the Landscape use an Agresti–Coull variance per capability, combined with equal capability weights (conservative for non-binary metrics). These are exploratory intervals that cover case sampling only, not run-to-run variance, and are not a population-wide guarantee.</p>
      <div className="cohort-selects">
        <label>Model A <select value={a} onChange={e=>setA(e.target.value)}><option value="">Select</option>{ranked.map(m=><option key={m.model_signature} value={m.model_signature}>{configurationPresentation(m).label}</option>)}</select></label>
        <label>Model B <select value={b} onChange={e=>setB(e.target.value)}><option value="">Select</option>{ranked.map(m=><option key={m.model_signature} value={m.model_signature}>{configurationPresentation(m).label}</option>)}</select></label>
      </div>
      {!comparisons.some(c=>c.result)?<div className="empty-visual">Select two different configurations with complete paired case-level evidence. Legacy aggregates do not provide this evidence.</div>:
        <div className="cohort-table"><table><thead><tr><th>Capability / metric</th><th>A (95% CI)</th><th>B (95% CI)</th><th>Delta B−A (95% CI)</th><th>A only / ties / B only</th><th>McNemar p</th></tr></thead>
          <tbody>{comparisons.map(({cap,left,right,result})=><tr key={cap}>
            <td>{capabilityLabel(cap)}<small>{left?.metric??'—'}{left&&!left.metric_matches_primary?' · diagnostic metric':''}</small></td>
            <td>{left?.ci95?percent(Object.values(left.outcomes).reduce((s,x)=>s+x,0)/Object.keys(left.outcomes).length)+' ['+left.ci95.map(percent).join(', ')+']':'—'}</td>
            <td>{right?.ci95?percent(Object.values(right.outcomes).reduce((s,x)=>s+x,0)/Object.keys(right.outcomes).length)+' ['+right.ci95.map(percent).join(', ')+']':'—'}</td>
            <td>{result?points(result.delta)+' ['+points(result.low)+', '+points(result.high)+']':'—'}</td>
            <td>{result?result.aOnly+' / '+result.ties+' / '+result.bOnly:'—'}</td><td>{result?result.p.toPrecision(3):'—'}</td>
          </tr>)}</tbody></table></div>}
      {!!comparisons.some(c=>c.left?.difficulty.length||c.right?.difficulty.length)&&<div className="cohort-table"><table>
        <thead><tr><th>Capability</th><th>Difficulty</th><th>Model A</th><th>Model B</th></tr></thead>
        <tbody>{comparisons.flatMap(({cap,left,right})=>[...new Set([...(left?.difficulty??[]),...(right?.difficulty??[])].map(d=>d.difficulty))]
          .map(d=>{const x=left?.difficulty.find(v=>v.difficulty===d),y=right?.difficulty.find(v=>v.difficulty===d);return <tr key={cap+d}><td>{capabilityLabel(cap)}</td><td>{d}</td>
            <td>{x?percent(x.score)+' · n='+x.n:'—'}</td><td>{y?percent(y.score)+' · n='+y.n:'—'}</td></tr>}))}</tbody></table></div>}
    </section>
    <section className="analysis-card cohort-card"><h2>Benchmark lineages</h2><p>Core and Advanced are independent. Core uses its historical OOS aggregate unchanged; the paired OOS diagnostic and Advanced primary score count invalid outputs as incorrect. Difficulty labels are provisional until calibrated on real models.</p>
      <div className="cohort-table"><table><thead><tr><th>Capability</th><th>Cases</th><th>Benchmark signature</th></tr></thead>
        <tbody>{capabilities.map(cap=><tr key={cap}><td><AppLink href={'/capabilities/'+cap}>{capabilityLabel(cap)}</AppLink></td><td>{scope.expected_cases[cap]}</td><td className="cohort-signature" title={scope.benchmark_signatures[cap]}>{scope.benchmark_signatures[cap]??'Not published'}</td></tr>)}</tbody></table></div></section>
  </>;
}

export function MethodologyPage(){
  const [scope,setScope]=useState<'core'|'advanced'|'advanced-v2'|'advanced-v2-extended'>('core');
  return <><PageHeader title="Benchmark suites" description="Independent cohorts, coverage checks and statistical evidence."/>
    <div className="cohort-tabs" role="group" aria-label="Benchmark suite">
      <button type="button" aria-pressed={scope==='core'} onClick={()=>setScope('core')}>Core · 468 cases</button>
      <button type="button" aria-pressed={scope==='advanced'} onClick={()=>setScope('advanced')}>Advanced v1 · 300 cases</button>
      <button type="button" aria-pressed={scope==='advanced-v2'} onClick={()=>setScope('advanced-v2')}>Advanced v2 · 96 cases</button>
      <button type="button" aria-pressed={scope==='advanced-v2-extended'} onClick={()=>setScope('advanced-v2-extended')}>Advanced v2 Extended · 192 cases</button>
    </div>
    {scope==='advanced-v2'&&<p>Six equal-weight capabilities. Quick (48 cases) is a screening profile, excluded from the full leaderboard. Coding uses isolated deterministic functional tests, not an LLM judge. Difficulty is authored and pending empirical calibration.</p>}
    {scope==='advanced-v2-extended'&&<p>The 96 Advanced v2 cases plus 16 more per capability (32 each, 192 in total), with harder intent cases, eight more counterfactual OOS pairs, more abstention and evidence cases and more cross-format twins. Its own signatures and cohort: a full Extended run also contains every Advanced v2 case, but the two leaderboards are kept separate.</p>}
    <ScopeEvidence key={scope} scope={comparisonScopes[scope]}/>
  </>;
}
