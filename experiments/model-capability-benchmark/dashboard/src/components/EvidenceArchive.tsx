import { useState } from 'react';
import { archiveConfigurations, archivedRuns } from '../data';
import { archiveStatus, matchesArchive, sameRecordedCohort, type ArchiveFilter } from '../evidenceArchive';
import type { CapabilityCell, ComparisonScope } from '../types';
import { AppLink } from './Shell';
import { modelDisplayLabel, matchesThinking, type ThinkingFilter as ThinkingMode } from '../modelPresentation';
import { ThinkingFilter } from './ThinkingFilter';
import { capabilityLabel, milliseconds, percent, score } from '../utils';

const filters: Array<{id: ArchiveFilter; label: string}> = [
  {id:'all',label:'All experiments'}, {id:'comparable',label:'Comparable only'},
  {id:'historical',label:'Historical / other lineage'}, {id:'partial',label:'Partial evidence'},
];
export function EvidenceArchive({scope}: {scope: ComparisonScope}) {
  const [filter,setFilter]=useState<ArchiveFilter>('all');
  const [thinking,setThinking]=useState<ThinkingMode>('all');
  const [search,setSearch]=useState('');
  const [cap,setCap]=useState('all');
  const rows=archiveConfigurations.filter(r=>matchesArchive(r,scope,filter) && matchesThinking(r.model.model_key,thinking) &&
    (r.model.model_key+' '+r.model.runtime_key+' '+r.model.model_signature).toLowerCase().includes(search.toLowerCase()) &&
    (cap==='all'||r.cells.some(c=>c.capability_id===cap)));
  const caps=[...new Set(archiveConfigurations.flatMap(r=>r.cells.map(c=>c.capability_id)))].sort();
  return <section className="ins-panel">
    <div className="ins-panel-head"><div><h2>All experiment evidence</h2><p>{archiveConfigurations.length} published configurations · {archivedRuns.length} published runs. Scores outside the aligned cohort are descriptive, never used for overall ranking.</p></div><AppLink href="/runs" className="ins-btn">Run archive</AppLink></div>
    <ThinkingFilter value={thinking} onChange={setThinking}/><div className="ins-filters"><label className="ins-select"><span>Evidence</span><select value={filter} onChange={e=>setFilter(e.target.value as ArchiveFilter)}>{filters.map(f=><option key={f.id} value={f.id}>{f.label}</option>)}</select></label>
    <label className="ins-select"><span>Capability</span><select value={cap} onChange={e=>setCap(e.target.value)}><option value="all">All capabilities</option>{caps.map(c=><option key={c} value={c}>{capabilityLabel(c)}</option>)}</select></label>
    <label className="ins-search"><input aria-label="Search archive" placeholder="Search configurations" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
    <p className="ins-footnote">{rows.length} of {archiveConfigurations.length} configurations · comparability is relative to the selected {scope.scope.toUpperCase()} suite.</p>
    <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Configuration</th><th>Evidence status</th><th>{cap==='all'?'Recorded aggregate':'Recorded result'}</th><th>Recorded P50</th><th>Results</th></tr></thead><tbody>
    {rows.map(r=>{const s=archiveStatus(r,scope);const m=r.model;const cells=cap==='all'?r.cells:r.cells.filter(c=>c.capability_id===cap);return <tr key={m.model_signature}>
      <td><AppLink href={'/models/'+encodeURIComponent(m.model_signature)}>{modelDisplayLabel(m.model_key)}</AppLink><small>{m.runtime_key} · {m.model_signature.slice(-10)}</small></td>
      <td>{s.comparable?'Aligned':s.partial?'Partial':s.hasScope?'Other lineage / unverified':'Other suite'}{s.coverage&&<small>{s.coverage.matched_capabilities}/{s.coverage.expected_capabilities} aligned capabilities</small>}</td>
      <td>{cap==='all'?<>{score(r.summary?.overall_quality_score)}<small>{r.summary?.quality_policy_id??'No aggregate'} · {r.summary?.observed_case_count??'—'} cases</small></>:<>{percent(cells[0]?.primary_value)}<small>{cells[0]?.profile} · {cells[0]?.sample_count} cases · latest recorded</small></>}</td>
      <td>{milliseconds(r.summary?.latency_p50_ms)}</td>
      <td><details><summary>{cells.length} result{cells.length===1?'':'s'}</summary>{cells.map((c,i)=><div key={i}><AppLink href={'/runs/'+encodeURIComponent(c.run_id)}>{capabilityLabel(c.capability_id)} · {percent(c.primary_value)}</AppLink><small>{c.profile} · n={c.sample_count} · {c.result_state??c.status??'Recorded'} · {c.benchmark_signature.slice(-12)}</small></div>)}</details></td>
    </tr>})}
    </tbody></table></div>{!rows.length&&<p>No evidence matches these filters.</p>}
  </section>;
}
const cellLabel=(c:CapabilityCell)=>capabilityLabel(c.capability_id)+' · '+c.profile+' · n='+c.sample_count+' · '+c.benchmark_signature.slice(-10)+' · '+c.run_id;
export function ArchiveComparison() {
  const [a,setA]=useState(archiveConfigurations[0]?.model.model_signature??'');
  const [b,setB]=useState(archiveConfigurations[1]?.model.model_signature??'');
  const [ai,setAi]=useState('0'),[bi,setBi]=useState('0');
  const A=archiveConfigurations.find(r=>r.model.model_signature===a),B=archiveConfigurations.find(r=>r.model.model_signature===b);
  const x=A?.cells[Number(ai)],y=B?.cells[Number(bi)];
  return <section className="ins-panel"><div className="ins-panel-head"><div><h2>Compare archived results</h2><p>Choose any published configuration and execution, including partial and historical data. No pooled rank or significance claim is inferred.</p></div></div>
    <div className="ins-filters ins-compare-filter">{([['A',a,setA,A,ai,setAi],['B',b,setB,B,bi,setBi]] as const).map(([name,value,setModel,row,index,setIndex])=><div key={name}>
      <label className="ins-select"><span>Model {name}</span><select value={value} onChange={e=>{setModel(e.target.value);setIndex('0')}}>{archiveConfigurations.map(r=><option key={r.model.model_signature} value={r.model.model_signature}>{modelDisplayLabel(r.model.model_key)} · {r.model.model_signature.slice(-8)}</option>)}</select></label>
      <label className="ins-select"><span>Result {name}</span><select value={index} onChange={e=>setIndex(e.target.value)}>{row?.cells.length?row.cells.map((c,i)=><option value={String(i)} key={i}>{cellLabel(c)}</option>):<option value="0">No recorded result</option>}</select></label></div>)}</div>
    <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Recorded metric</th><th>Model A</th><th>Model B</th></tr></thead><tbody>
    <tr><td>Primary score</td><td>{percent(x?.primary_value)}</td><td>{percent(y?.primary_value)}</td></tr>
    <tr><td>Metric</td><td>{x?.primary_metric??'—'}</td><td>{y?.primary_metric??'—'}</td></tr>
    <tr><td>Cases</td><td>{x?.sample_count??'—'}</td><td>{y?.sample_count??'—'}</td></tr>
    <tr><td>Benchmark lineage</td><td>{x?.benchmark_signature.slice(-12)??'—'}</td><td>{y?.benchmark_signature.slice(-12)??'—'}</td></tr>
    <tr><td>Failures</td><td>{x?.failure_count??'—'}</td><td>{y?.failure_count??'—'}</td></tr>
    </tbody></table></div>
    <p className="ins-note">{x&&y&&sameRecordedCohort(x,y)?'Same recorded lineage, profile, metric and case count. Case identities are not verified here; use the aligned comparison for statistical inference.':'Different or unavailable benchmark evidence; scores are shown independently, not as a performance delta.'}</p>
  </section>;
}
