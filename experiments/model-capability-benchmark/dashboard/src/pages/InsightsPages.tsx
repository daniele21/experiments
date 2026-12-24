import { useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine, ArrowUpRight, CheckCircle2, ChevronDown, Filter, Info, Search } from 'lucide-react';
import { useInsightScope } from '../InsightScope';
import { filterScope, type InsightFilters } from '../insightFilters';
import { InsightFilterBar } from '../components/InsightFilters';
import { ArchiveComparison, EvidenceArchive } from '../components/EvidenceArchive';
import { capabilityScope } from '../evidenceArchive';
import { rawOverview } from '../data';
import { AppLink } from '../components/Shell';
import { familyPresentation, configurationPresentation, evidenceHref, placeFrontierLabels } from '../modelPresentation';
import { paired, reasoningAudit } from '../comparisonScopes';
import type { ComparisonScope, DecisionModelSummary } from '../types';
import { AXES, CATEGORIES, SLA_SECONDS, capSummary, diagnosticSummary, finite, format, frontier, hardware, health, measures, modelPair, percent, type Axis, type Point } from '../insights';
import { capabilityLabel } from '../utils';
import './insights.css';

const label=(m:DecisionModelSummary)=>configurationPresentation(m).label;
const shortLabel=(m:DecisionModelSummary)=>{if(m.reasoning_budget!=null)return 'Qwen 3.8 · '+m.reasoning_budget+' (card)';const p=configurationPresentation(m);return p.name==='Qwen 3.5'?p.label:p.mode?p.name.replace('Muse Glimmer 1.5 30B','Muse')+' '+p.mode+(p.historical?' (legacy)':''):p.label;};
const color=(m:DecisionModelSummary)=>familyPresentation(m.family,m.model_key).color;
const capLabel=(c:string)=>c.startsWith('advanced-')?({'advanced-qa-abstention':'Grounded QA & Abstention','advanced-structured-output':'Structured Output','advanced-mathematical-reasoning':'Math & Logic','advanced-intent-classification':'Fine-grained Intent','advanced-oos-calibration':'Near-domain OOS'}[c]??capabilityLabel(c)):capabilityLabel(c);
const valueWith=(n:unknown,unit:string,digits=1)=>finite(n)?format(n,digits)+' '+unit:'—';
const download=(filename:string,content:string,type:string)=>{const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
const csv=(rows:Array<Array<unknown>>)=>rows.map(row=>row.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(',')).join('\n');
function Head({title,description,actions}:{title:string;description:string;actions?:ReactNode}){
  return <header className="ins-head"><div><h1>{title}</h1><p>{description}</p></div>{actions&&<div>{actions}</div>}</header>;
}
function Panel({title,description,actions,children}:{title:string;description?:string;actions?:ReactNode;children:ReactNode}){
  return <section className="ins-panel"><div className="ins-panel-head"><div><h2>{title}</h2>{description&&<p>{description}</p>}</div>{actions}</div>{children}</section>;
}
function Empty({children}:{children:ReactNode}){return <div className="ins-empty"><Info size={20}/><div>{children}</div></div>;}
function Note({children}:{children:ReactNode}){return <div className="ins-note"><Info size={15}/><span>{children}</span></div>;}
function Select({name,value,onChange,options}:{name:string;value:string;onChange:(v:string)=>void;options:Array<{value:string;label:string}>}){
  return <label className="ins-select"><span>{name}</span><select value={value} onChange={e=>onChange(e.target.value)}>{options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select></label>;
}
function CapSelect({scope,cap,setCap,all=true}:{scope:ComparisonScope;cap:string;setCap:(v:string)=>void;all?:boolean}){
  return <Select name="Capability" value={cap} onChange={setCap} options={[...(all?[{value:'all',label:'Overall'}]:[]),...Object.keys(scope.expected_cases).map(value=>({value,label:capLabel(value)}))]}/>;
}
function ModelSelect({name,models,value,onChange}:{name:string;models:DecisionModelSummary[];value:string;onChange:(v:string)=>void}){
  return <Select name={name} value={value} onChange={onChange} options={models.map(m=>({value:m.model_signature,label:label(m)}))}/>;
}
function useModels(scope:ComparisonScope){
  return useMemo(()=>[...scope.decision.model_summaries].sort((a,b)=>(b.overall_quality_score??-1)-(a.overall_quality_score??-1)),[scope]);
}
function EvidenceStatus({scope}:{scope:ComparisonScope}){
  return scope.legacy_snapshot?<Note>Aggregate snapshot · case-level diagnostics unlock after reprojecting the original runs. Historical scores are unchanged.</Note>:
    scope.decision.model_summaries.some(m=>m.source_model_signature)?<Note>Matched Advanced tasks and cases. Model-card budget configurations are distinct measured settings; comparisons with legacy sampling are observational, not controlled changes in budget alone.</Note>:null;
}
function ParetoPlot({points,axis,selected,onSelect,log,svgRef}:{points:Point[];axis:Axis;selected:string|null;onSelect:(s:string)=>void;log:boolean;svgRef:React.RefObject<SVGSVGElement|null>}){
  if(!points.length)return <Empty>No models with measured quality and {AXES[axis].label.toLowerCase()} match the filters.</Empty>;
  const w=900,h=388,left=58,right=865,top=27,bottom=338;
  const minPositive=Math.min(...points.filter(p=>p.x>0).map(p=>p.x));
  const transform=(x:number)=>log?Math.log10(Math.max(x,minPositive/10)):x;
  const xs=points.map(p=>transform(p.x));
  const minX=log?Math.floor(Math.min(...xs)):0,maxX0=log?Math.ceil(Math.max(...xs)):Math.max(...xs)*1.07,maxX=maxX0>minX?maxX0:minX+1;
  const low=Math.max(0,Math.floor(Math.min(...points.map(p=>p.quality))/10)*10-5),high=100;
  const px=(v:number)=>left+(transform(v)-minX)/(maxX-minX)*(right-left);
  const py=(v:number)=>bottom-(v-low)/(high-low)*(bottom-top);
  const front=points.filter(p=>p.isFrontier).sort((a,b)=>a.x-b.x||a.quality-b.quality);
  const coords=points.map(p=>({id:p.model.model_signature,x:px(p.x),y:py(p.quality),label:shortLabel(p.model),priority:p.model.model_signature===selected?10000:p.isFrontier?100:0}));
  const labels=placeFrontierLabels(coords.filter(p=>p.priority>0),{left,right,top,bottom},[],coords);
  const ticks=Array.from({length:6},(_,i)=>minX+(maxX-minX)*i/5);
  return <svg ref={svgRef} className="ins-plot" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Observed quality versus selected resource, non-dominated frontier">
    <rect width={w} height={h} fill="#ffffff"/>
    {Array.from({length:6},(_,i)=>low+(high-low)*i/5).map(v=><g key={v}><line x1={left} x2={right} y1={py(v)} y2={py(v)} stroke="#e9edf0" strokeDasharray="4 4"/><text x={left-11} y={py(v)+4} textAnchor="end" fill="#637687" fontSize="11">{format(v,0)}</text></g>)}
    {ticks.map(v=><g key={v}><line x1={left+(v-minX)/(maxX-minX)*(right-left)} x2={left+(v-minX)/(maxX-minX)*(right-left)} y1={top} y2={bottom} stroke="#eef0f2"/><text x={left+(v-minX)/(maxX-minX)*(right-left)} y={bottom+21} textAnchor="middle" fill="#637687" fontSize="11">{format(log?10**v:v,axis==='cost'?2:1)}</text></g>)}
    <path d={`M${left} ${top}V${bottom}H${right}`} fill="none" stroke="#afbcc5"/>
    <text transform="translate(15 178) rotate(-90)" textAnchor="middle" fill="#526578" fontSize="12">Quality / 100</text>
    <text x={(left+right)/2} y={h-7} textAnchor="middle" fill="#526578" fontSize="12">{AXES[axis].label} ({AXES[axis].unit}){log?' · log scale':''}</text>
    {front.length>1&&<polyline points={front.map(p=>`${px(p.x)},${py(p.quality)}`).join(' ')} fill="none" stroke="#46685c" strokeWidth="2" strokeDasharray="5 5"/>}
    {points.map(p=><g key={p.model.model_signature} role="button" tabIndex={0} aria-label={label(p.model)+' '+format(p.quality)+' quality, '+format(p.x)+' '+AXES[axis].unit} onClick={()=>onSelect(p.model.model_signature)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onSelect(p.model.model_signature);}}}>
      <title>{label(p.model)} · {format(p.quality)} quality · {format(p.x)} {AXES[axis].unit}{p.isFrontier?' · Pareto':''}</title>
      {selected===p.model.model_signature&&<circle cx={px(p.x)} cy={py(p.quality)} r={13} fill="none" stroke={color(p.model)} strokeWidth="2" opacity=".65"/>}
      <circle cx={px(p.x)} cy={py(p.quality)} r={p.isFrontier?7:5.5} fill={color(p.model)} stroke="#fff" strokeWidth="1.5" opacity={p.isFrontier||selected===p.model.model_signature?1:.48}/>
    </g>)}
    {coords.map(p=>{const loc=labels.get(p.id);return loc?<text key={p.id} x={loc.x} y={loc.y} textAnchor={loc.anchor} fill="#354758" fontWeight={p.id===selected?700:500} fontSize="11" pointerEvents="none">{p.label}</text>:null;})}
  </svg>;
}
function Landscape({scope,archiveScope,filters,caseSlice}:{scope:ComparisonScope;archiveScope:ComparisonScope;filters:InsightFilters;caseSlice:boolean}){
  const cap='all';
  const [axis,setAxis]=useState<Axis>('p50'),[device,setDevice]=useState('all'),[deployment,setDeployment]=useState('all');
  const models=useModels(scope);
  const [minQuality,setMinQuality]=useState(''),[maxMemory,setMaxMemory]=useState(''),[maxLatency,setMaxLatency]=useState(''),[log,setLog]=useState(false),[selected,setSelected]=useState<string|null>(null),[search,setSearch]=useState('');
  const [frontOnly,setFrontOnly]=useState(false);
  const svgRef=useRef<SVGSVGElement>(null);
  const filtered=models.filter(m=> (device==='all'||!models.some(x=>hardware(x)===device)||hardware(m)===device)&&(deployment==='all'||m.deployment===deployment)&&(!search||label(m).toLowerCase().includes(search.toLowerCase()))).filter(m=>{
    const v=measures(scope,m,cap);
    return (minQuality===''||finite(v.quality)&&v.quality>=Number(minQuality))&&(maxMemory===''||finite(v.memory)&&v.memory<=Number(maxMemory))&&(maxLatency===''||finite(v.p95)&&v.p95<=Number(maxLatency));
  });
  const points=frontier(filtered.flatMap(m=>{const v=measures(scope,m,cap);return finite(v.quality)&&finite(v[axis])&&(!log||v[axis]!>0)?[{model:m,quality:v.quality,x:v[axis]!}]:[];}));
  const displayed=frontOnly?points.filter(p=>p.isFrontier):points;
  const active=displayed.find(p=>p.model.model_signature===selected)??[...displayed].sort((a,b)=>b.quality-a.quality||a.x-b.x)[0];
  const better=active?points.filter(p=>p.model.model_signature!==active.model.model_signature&&p.x<=active.x&&p.quality>=active.quality&&(p.x<active.x||p.quality>active.quality)).sort((a,b)=>a.x-b.x)[0]:undefined;
  const best=[...points].sort((a,b)=>b.quality-a.quality||a.x-b.x)[0];
  const lowest=[...points].sort((a,b)=>a.x-b.x||b.quality-a.quality)[0];
  const exportRows=()=>download(`mcb-${scope.scope}-${axis}.csv`,csv([['suite','capabilities','difficulty','datasets','case types','quality policy','cases','model','analysis identity','source model signature','configuration id','sampling policy','requested reasoning budget','quality','axis',AXES[axis].unit,'pareto','recorded hardware','runtime'],...displayed.map(p=>[scope.scope,Object.keys(scope.expected_cases).join(';'),filters.difficulties.join(';'),filters.datasets.join(';'),filters.caseTypes.join(';'),caseSlice?'diagnostic case accuracy':p.model.quality_policy_id,p.model.observed_case_count,label(p.model),p.model.model_signature,p.model.source_model_signature??p.model.model_signature,p.model.configuration_id,p.model.sampling_policy??'legacy / recorded',p.model.reasoning_budget,p.quality,axis,p.x,p.isFrontier,hardware(p.model),p.model.runtime_key])]),'text/csv');
  return <>
    <Head title="Model Landscape" description="Find the best observed trade-off for your workload and deployment constraints." actions={<button className="ins-btn" onClick={exportRows} disabled={!displayed.length}><ArrowDownToLine size={16}/> Export CSV</button>}/>
    <EvidenceStatus scope={scope}/>
    <div className="ins-filters"><Select name="Deployment" value={deployment} onChange={setDeployment} options={['local','api','all'].map(value=>({value,label:value==='all'?'Local + API':value==='local'?'Local':'API'}))}/><Select name="Recorded hardware" value={device} onChange={setDevice} options={[{value:'all',label:'All environments'},...Array.from(new Set(models.map(hardware))).sort().map(value=>({value,label:value}))]}/>
      <details className="ins-constraints"><summary><Filter size={15}/> Constraints <ChevronDown size={14}/></summary><div className="ins-constraint-body"><label>Minimum quality<input type="number" min="0" max="100" placeholder="Any" value={minQuality} onChange={e=>setMinQuality(e.target.value)}/></label><label>Max P95 (s)<input type="number" min="0" placeholder="Any" value={maxLatency} onChange={e=>setMaxLatency(e.target.value)}/></label><label>Max peak RSS (GiB)<input type="number" min="0" placeholder="Any" value={maxMemory} onChange={e=>setMaxMemory(e.target.value)}/></label><button className="ins-btn" onClick={()=>{setMinQuality('');setMaxLatency('');setMaxMemory('')}}>Reset</button></div></details>
    </div>
    <Panel title="Pareto Frontier · aligned cohort" description={`${caseSlice?'Diagnostic accuracy · ':''}${points.length} measured configurations · ${points.filter(p=>p.isFrontier).length} non-dominated · ${filtered.length-points.length} excluded from plot (missing measure / log scale)`} actions={<div className="ins-actions"><button className="ins-btn" disabled={!points.length} onClick={()=>{if(svgRef.current)download(`mcb-${scope.scope}-${axis}.svg`,new XMLSerializer().serializeToString(svgRef.current),'image/svg+xml')}}><ArrowDownToLine size={15}/> SVG</button><AppLink href={'/frontier?scope='+scope.scope} className="ins-btn">Full-suite presentation <ArrowUpRight size={14}/></AppLink></div>}>
      <div className="ins-plot-controls"><div className="ins-segment" role="group" aria-label="Pareto axis">{(Object.keys(AXES) as Axis[]).map(a=><button key={a} aria-pressed={axis===a} onClick={()=>setAxis(a)}>{a==='p50'?'P50 latency':a==='p95'?'P95 latency':a==='weights'?'Weights':a==='memory'?'Memory':'API cost'}</button>)}</div><label className="ins-check"><input type="checkbox" checked={log} onChange={e=>setLog(e.target.checked)}/> Log scale</label><label className="ins-check"><input type="checkbox" checked={frontOnly} onChange={e=>setFrontOnly(e.target.checked)}/> Frontier only</label></div>
      <div className="ins-plot-viewport"><ParetoPlot points={displayed} axis={axis} selected={active?.model.model_signature??null} onSelect={setSelected} log={log} svgRef={svgRef}/></div>
      <div className="ins-legend">{Array.from(new Set(displayed.map(p=>p.model.family??'unknown'))).map(f=><span key={f}><i style={{background:familyPresentation(f,f).color}}/>{familyPresentation(f,f).name}</span>)}<span><i className="ins-dash"/> Non-dominated</span></div>
      <div className="ins-three">{best&&<div><small>Highest observed quality</small><strong>{format(best.quality,2)}</strong><span>{label(best.model)}</span></div>}{lowest&&<div><small>Lowest {AXES[axis].label.toLowerCase()}</small><strong>{valueWith(lowest.x,AXES[axis].unit,axis==='cost'?2:1)}</strong><span>{label(lowest.model)}</span></div>}{active&&<div className="ins-focus"><small>Selected configuration</small><strong>{active.isFrontier?'Non-dominated':'Dominated'}</strong><span>{label(active.model)}{better?' · '+shortLabel(better.model)+' is no worse on both axes':''}</span><AppLink href={evidenceHref(active.model)}>Model evidence →</AppLink></div>}</div>
      <p className="ins-footnote">Frontier is recomputed for the current selection. Quality requires complete aligned coverage of the selected benchmarks; pooled latency requires case evidence for multi-capability subsets; hardware describes recorded execution, not a normalization; legacy summaries show their latest environment only. Peak RSS is process memory, not total unified memory. API cost requires complete pricing.</p>
    </Panel>
    <Panel title="Comparable configuration results" description={`Ordered by quality · ${displayed.length} plotted · ${filtered.length} matching`} actions={<label className="ins-search"><Search size={15}/><input aria-label="Filter models" placeholder="Search models" value={search} onChange={e=>setSearch(e.target.value)}/></label>}>
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Configuration</th><th>Quality</th><th>P50</th><th>P95</th><th>Weights</th><th>Peak RSS</th><th>Frontier</th></tr></thead><tbody>{[...filtered].sort((a,b)=>(measures(scope,b,cap).quality??-1)-(measures(scope,a,cap).quality??-1)).filter(m=>!frontOnly||displayed.some(p=>p.model.model_signature===m.model_signature)).map(m=>{const v=measures(scope,m,cap);const p=points.find(p=>p.model.model_signature===m.model_signature);return <tr key={m.model_signature} className={p&&p===active?'selected':''}><td><button className="ins-model-link" onClick={()=>setSelected(m.model_signature)}><i style={{background:color(m)}}/>{label(m)}</button><small>{hardware(m)} · {m.runtime_key}</small></td><td>{format(v.quality,2)}</td><td>{valueWith(v.p50,'s')}</td><td>{valueWith(v.p95,'s')}</td><td>{valueWith(v.weights,'GiB')}</td><td>{valueWith(v.memory,'GiB')}</td><td>{p?.isFrontier?<span className="ins-positive"><CheckCircle2 size={14}/> Yes</span>:'—'}</td></tr>;})}</tbody></table></div>
      {!displayed.length&&<Empty>No configuration is plottable on this axis. Matching scores remain in the table when available.</Empty>}
    </Panel>
    <EvidenceArchive scope={archiveScope}/><AppLink href="/benchmarks">View coverage audit →</AppLink>
  </>;
}

function Comparison({scope,caseSlice}:{scope:ComparisonScope;caseSlice:boolean}){
  const models=useModels(scope);
  const params=new URLSearchParams(location.search||location.hash.split('?')[1]||'');
  const fromQuery=(key:string,index:number)=>{const v=params.get(key);return models.find(m=>m.model_key===v||m.model_signature===v)?.model_signature??models[index]?.model_signature??models[0]?.model_signature??'';};
  const [requestedA,setA]=useState(()=>fromQuery('modelA',0)),[requestedB,setB]=useState(()=>fromQuery('modelB',1)),[requestedCap,setCap]=useState('all');
  const a=models.find(m=>m.model_signature===requestedA)?.model_signature??models[0]?.model_signature??'';
  const b=models.find(m=>m.model_signature===requestedB)?.model_signature??models.find(m=>m.model_signature!==a)?.model_signature??a;
  const cap=Object.hasOwn(scope.expected_cases,requestedCap)?requestedCap:'all';
  const [scaleAxis,setScaleAxis]=useState<'tokens'|'latency'|'weights'>('tokens');
  const A=models.find(m=>m.model_signature===a),B=models.find(m=>m.model_signature===b);
  if(!A||!B)return <><Head title="Model Comparison" description="Compare aligned configurations on the same benchmark cases."/><Empty>No comparable configurations in this suite yet.</Empty></>;
  const pair=modelPair(scope,a,b,cap);
  const av=measures(scope,A,cap),bv=measures(scope,B,cap);
  const diagnosticsA=diagnosticSummary(scope,a,cap),diagnosticsB=diagnosticSummary(scope,b,cap);
  const variants=models.filter(m=>m.model_id===A.model_id&&m.runtime_key===A.runtime_key&&hardware(m)===hardware(A));
  const variantPoints=variants.flatMap(m=>{const v=measures(scope,m,cap),d=diagnosticSummary(scope,m.model_signature,cap);const x=scaleAxis==='tokens'?(d&&d.output_tokens_total!=null?d.output_tokens_total/d.n:v.recordedTokens!=null&&v.n?v.recordedTokens/v.n:null):scaleAxis==='latency'?v.p50:v.weights;return finite(x)&&finite(v.quality)?[{m,x,q:v.quality}]:[];}).sort((l,r)=>l.x-r.x);
  const maxX=Math.max(...variantPoints.map(p=>p.x),1)*1.1,minQ=Math.max(0,Math.floor(Math.min(...variantPoints.map(p=>p.q),100)/5)*5-5);
  const rows=Object.keys(scope.expected_cases).filter(c=>cap==='all'||c===cap);
  const scaleCoords=variantPoints.map(p=>({id:p.m.model_signature,x:52+773*p.x/maxX,y:190-(p.q-minQ)/(100-minQ)*161,label:shortLabel(p.m),priority:p.m.model_signature===b?10:1}));
  const scaleLabels=placeFrontierLabels(scaleCoords,{left:52,right:825,top:15,bottom:190});
  const difficultyRows=rows.flatMap(c=>{const l=scope.binary_evidence.find(e=>e.capability_id===c&&e.model_signature===a),r=scope.binary_evidence.find(e=>e.capability_id===c&&e.model_signature===b);if(!l||!r)return [];return l.difficulty.map(d=>({cap:c,d,l:d,r:r.difficulty.find(x=>x.difficulty===d.difficulty)}));});
  const audit=(caseSlice?[]:reasoningAudit(scope)).filter(w=>w.a===A.model_key||w.b===A.model_key||w.a===B.model_key||w.b===B.model_key);
  function avgTokens(v:ReturnType<typeof measures>,d:ReturnType<typeof diagnosticSummary>){
    return d&&d.output_tokens_total!=null?format(d.output_tokens_total/d.n):v.recordedTokens!=null&&v.n?format(v.recordedTokens/v.n)+'*':'—';
  }
  return <>
    <Head title="Model Comparison" description="Look beyond the aggregate score: strengths, trade-offs and matched-case outcomes."/>
    <EvidenceStatus scope={scope}/>
    <div className="ins-filters ins-compare-filter"><ModelSelect name="Model A" models={models} value={a} onChange={setA}/><ModelSelect name="Model B" models={models} value={b} onChange={setB}/><CapSelect scope={scope} cap={cap} setCap={setCap}/></div>
    {models.length>2&&<Panel title="Selected configuration comparison" description="All configurations in the shared selection; choose two using Model A / Model B for paired statistics.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Configuration</th><th>Quality</th>{rows.map(c=><th key={c}>{capLabel(c)}</th>)}<th>P50</th><th>P95</th></tr></thead><tbody>{models.map(m=>{const v=measures(scope,m,cap);return <tr key={m.model_signature}><td>{label(m)}<small>{m.runtime_key}</small></td><td>{format(v.quality,2)}</td>{rows.map(c=><td key={c}>{format(capSummary(scope,m.model_signature,c)?.normalized_quality_score,2)}</td>)}<td>{valueWith(v.p50,'s')}</td><td>{valueWith(v.p95,'s')}</td></tr>})}</tbody></table></div>
    </Panel>}
    {a===b&&<Note>Select two different configurations for paired statistics.</Note>}
    <div className="ins-comparison-tiles">{[A,B].map((m,i)=>{const v=measures(scope,m,cap);return <section className="ins-model-card" key={i}><div className="ins-model-tag"><i style={{background:color(m)}}/>{i===0?'MODEL A':'MODEL B'}</div><h2>{label(m)}</h2><p>{hardware(m)} · {m.runtime_key}</p><div className="ins-three"><div><small>Quality</small><strong>{format(v.quality,2)}</strong></div><div><small>P50</small><strong>{valueWith(v.p50,'s')}</strong></div><div><small>P95</small><strong>{valueWith(v.p95,'s')}</strong></div></div></section>})}</div>
    {a!==b&&finite(av.quality)&&finite(bv.quality)&&<div className="ins-three ins-comparison-delta">
      <div><small>B − A {caseSlice?'diagnostic accuracy':'quality'}</small><strong>{bv.quality-av.quality>0?'+':''}{format(bv.quality-av.quality,2)} pp</strong><span>Descriptive difference, not a significance claim</span></div>
      <div><small>B − A observed tail latency</small><strong>{finite(av.p95)&&av.p95>0&&finite(bv.p95)?(bv.p95>=av.p95?'+':'')+format((bv.p95/av.p95-1)*100,1)+'%':'—'}</strong><span>P95, relative to A</span></div>
      <div><small>B − A output tokens / case</small><strong>{diagnosticsA?.output_tokens_total!=null&&diagnosticsA.output_tokens_total>0&&diagnosticsB?.output_tokens_total!=null?format((diagnosticsB.output_tokens_total/diagnosticsB.n/(diagnosticsA.output_tokens_total/diagnosticsA.n)-1)*100,1)+'%':'—'}</strong><span>Only complete token counters; not reasoning-only</span></div>
    </div>}
    <Panel title="Capability fingerprint" description={caseSlice?"Diagnostic accuracy on selected matched cases.":"Official capability scores · paired diagnostic delta only when original same-case evidence is present."}>
      <div className="ins-table-scroll"><table className="ins-table ins-fingerprint"><thead><tr><th>Capability</th><th>Model A</th><th>Model B</th><th>Paired Δ B−A (95% CI)</th></tr></thead><tbody>{rows.map(c=>{
        const l=capSummary(scope,a,c),r=capSummary(scope,b,c);
        const lb=scope.binary_evidence.find(x=>x.model_signature===a&&x.capability_id===c),rb=scope.binary_evidence.find(x=>x.model_signature===b&&x.capability_id===c);
        const p=lb&&rb&&a!==b?paired(lb,rb):null;
        return <tr key={c}><td><AppLink href={'/capabilities/'+c}>{capLabel(c)}</AppLink><small>{scope.expected_cases[c]} cases</small></td>{[l,r].map((x,i)=><td key={i}><div className="ins-scorebar"><i style={{width:(x?.normalized_quality_score??0)+'%',background:i===0?'#3776a0':'#359178'}}/><span>{format(x?.normalized_quality_score,2)}</span></div></td>)}<td>{p?<>{(p.delta>0?'+':'')+format(p.delta*100,1)} pp <small>[{format(p.low*100,1)}, {format(p.high*100,1)}] · n={p.n} {lb?.metric_matches_primary?'':'· diagnostic'}</small></>:'—'}</td></tr>;
      })}</tbody></table></div>
    </Panel>
    {difficultyRows.length>0&&<Panel title="Difficulty sensitivity" description="Diagnostic metric by assigned difficulty, with sample counts."><div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Capability / difficulty</th><th>A</th><th>B</th></tr></thead><tbody>{difficultyRows.map(({cap:c,d,l,r})=><tr key={c+d.difficulty}><td>{capLabel(c)} · {d.difficulty}</td><td>{percent(l.score)} · n={l.n}</td><td>{r?percent(r.score)+' · n='+r.n:'—'}</td></tr>)}</tbody></table></div></Panel>}
    <Panel title="Complementarity" description="Diagnostic correctness on exactly the same planned cases; invalid responses never count as correct.">
      {pair?<><div className="ins-stacked">{[pair.both,pair.aOnly,pair.bOnly,pair.neither].map((n,i)=><i key={i} style={{width:n/pair.n*100+'%',background:['#29947a','#3776a0','#a65f90','#d4dce4'][i]}} title={String(n)}/>)}</div><div className="ins-four">{[['Both correct',pair.both],['Only A',pair.aOnly],['Only B',pair.bOnly],['Neither',pair.neither]].map(([k,v])=><div key={k}><small>{k}</small><strong>{v}</strong></div>)}</div><Note>Oracle upper bound: {percent(pair.oracle)} · {pair.n} cases. This assumes a perfect selector and is not an achievable ensemble measurement.{pair.extraTokensOnBoth!=null?' On '+pair.extraTokenN+' cases both solved, B used '+format(pair.extraTokensOnBoth)+' additional output tokens on average.':''}</Note></>:<Empty>Reproject both configurations’ matching case evidence to calculate overlap and an oracle upper bound.</Empty>}
    </Panel>
    <Panel title="Generation & efficiency" description="Compare observed outputs. Reasoning counters are shown only when explicitly reported by a provider.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Metric</th><th>A</th><th>B</th></tr></thead><tbody>
      {[['Output tokens / case',avgTokens(av,diagnosticsA),avgTokens(bv,diagnosticsB)],['Reasoning tokens / reported case',diagnosticsA?.reasoning_tokens_mean_observed==null?'—':format(diagnosticsA.reasoning_tokens_mean_observed)+' ('+diagnosticsA.reasoning_tokens_observed+'/'+diagnosticsA.n+')',diagnosticsB?.reasoning_tokens_mean_observed==null?'—':format(diagnosticsB.reasoning_tokens_mean_observed)+' ('+diagnosticsB.reasoning_tokens_observed+'/'+diagnosticsB.n+')'],['Output tokens / correct task',format(diagnosticsA?.output_tokens_per_correct),format(diagnosticsB?.output_tokens_per_correct)],['Correct tasks / inference hour',format(diagnosticsA?.correct_per_hour),format(diagnosticsB?.correct_per_hour)],['Seconds / correct task',format(diagnosticsA?.seconds_per_correct),format(diagnosticsB?.seconds_per_correct)],['Invalid or failed evaluations',String(av.invalid??'—'),String(bv.invalid??'—')]].map(([k,l,r])=><tr key={k}><td>{k}</td><td>{l}</td><td>{r}</td></tr>)}</tbody></table></div>
      <p className="ins-footnote">* Legacy recorded output token total divided by observed cases; counter coverage was not recorded. Tokenizers may differ across model families. Latest-attempt diagnostic efficiency excludes retry and idle time.</p>
    </Panel>
    <Panel title="Configuration scaling" description="Related variants of Model A on the same reported hardware and runtime. These are observational results, not necessarily a controlled one-parameter sweep." actions={<AppLink className="ins-btn" href="/sensitivity">Sweep archive <ArrowUpRight size={14}/></AppLink>}>
      {variantPoints.length>1&&<><div className="ins-segment" role="group" aria-label="Scaling measure">{(['tokens','latency','weights'] as const).map(x=><button key={x} aria-pressed={scaleAxis===x} onClick={()=>setScaleAxis(x)}>{x==='tokens'?'Output tokens / case':x==='latency'?'P50 latency':'Weights (GiB)'}</button>)}</div>
      <div className="ins-plot-viewport"><svg className="ins-plot" viewBox="0 0 850 236" role="img" aria-label="Observed configuration scaling">
        {[minQ,(minQ+100)/2,100].map(y=><g key={y}><line x1="52" x2="825" y1={190-(y-minQ)/(100-minQ)*161} y2={190-(y-minQ)/(100-minQ)*161} stroke="#e5ebee"/><text x="44" y={194-(y-minQ)/(100-minQ)*161} textAnchor="end" fill="#6a7c87" fontSize="11">{format(y,0)}</text></g>)}
        {[0,.25,.5,.75,1].map(f=><text key={f} x={52+773*f} y="211" textAnchor="middle" fill="#6a7c87" fontSize="11">{format(maxX*f,scaleAxis==='tokens'?0:1)}</text>)}
        {variantPoints.map(p=><g key={p.m.model_signature} tabIndex={0} role="button" onClick={()=>setB(p.m.model_signature)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setB(p.m.model_signature)}}} aria-label={label(p.m)+' '+format(p.q,2)}>
          <title>{label(p.m)} · {format(p.q,2)} quality · {format(p.x)}</title><circle cx={52+773*p.x/maxX} cy={190-(p.q-minQ)/(100-minQ)*161} r={8} fill={color(p.m)} stroke={p.m.model_signature===b?'#162c35':'white'} strokeWidth={2}/></g>)}
        {scaleCoords.map(p=>{const loc=scaleLabels.get(p.id);return loc?<text key={p.id} x={loc.x} y={loc.y} textAnchor={loc.anchor} fill="#365561" fontSize="10" pointerEvents="none">{p.label}</text>:null;})}
        <text x="430" y="233" textAnchor="middle" fontSize="11" fill="#526578">{scaleAxis==='tokens'?'Recorded output tokens / case':scaleAxis==='latency'?'Response time P50 (s)':'Model weights (GiB)'}</text>
      </svg></div></>}
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Variant</th><th>Quantization</th><th>Quality</th><th>P50</th><th>P95</th><th>Output tokens / case</th></tr></thead><tbody>{variants.map(m=>{const v=measures(scope,m,cap);return <tr key={m.model_signature}><td><button className="ins-model-link" onClick={()=>setB(m.model_signature)}>{label(m)}</button></td><td>{m.quantization??'—'}</td><td>{format(v.quality,2)}</td><td>{valueWith(v.p50,'s')}</td><td>{valueWith(v.p95,'s')}</td><td>{avgTokens(v,diagnosticSummary(scope,m.model_signature,cap))}</td></tr>})}</tbody></table></div>
      {audit.length>0&&<Note>{audit.map(w=>w.aLabel+' and '+w.bLabel+' have identical token totals and scores across the benchmark.').join(' ')} Check effective reasoning controls before drawing conclusions.</Note>}
    </Panel>
  </>;
}

function Reliability({scope}:{scope:ComparisonScope}){
  const models=useModels(scope);
  const [requestedCap,setCap]=useState('all'),[limit,setLimit]=useState('20'),[selected,setSelected]=useState<string[]|null>(null);
  const cap=Object.hasOwn(scope.expected_cases,requestedCap)?requestedCap:'all';
  const modelSelection=selected?.filter(id=>models.some(m=>m.model_signature===id))??models.slice(0,4).map(m=>m.model_signature);
  const rows=models.map(m=>({m,v:measures(scope,m,cap),d:diagnosticSummary(scope,m.model_signature,cap)}));
  const curves=rows.filter(r=>modelSelection.includes(r.m.model_signature)&&r.d&&Object.keys(r.d.sla).length>0);
  const colors=['#3776a0','#29947a','#a65f90','#d7a24a','#6876b1','#657483'];
  const px=(s:number)=>52+(Math.log10(s)/Math.log10(600))*780,py=(p:number)=>245-p*210;
  return <>
    <Head title="Reliability & Efficiency" description="Measure useful work, tail latency and failure composition—not just score."/>
    <EvidenceStatus scope={scope}/>
    <div className="ins-filters"><CapSelect scope={scope} cap={cap} setCap={setCap}/><Select name="Latency SLA" value={limit} onChange={setLimit} options={SLA_SECONDS.map(s=>({value:String(s),label:s+' s'}))}/></div>
    <Panel title="Quality under an SLA" description="Fraction of all completed benchmark cases with a correct result within each recorded inference duration. Log time axis.">
      <div className="ins-model-choices">{rows.map(r=><label key={r.m.model_signature} className="ins-check"><input type="checkbox" checked={modelSelection.includes(r.m.model_signature)} disabled={!modelSelection.includes(r.m.model_signature)&&modelSelection.length>=6} onChange={e=>setSelected(e.target.checked?[...modelSelection,r.m.model_signature]:modelSelection.filter(x=>x!==r.m.model_signature))}/> {shortLabel(r.m)}</label>)}</div>
      {curves.length?<><div className="ins-plot-viewport"><svg className="ins-plot" viewBox="0 0 865 282" role="img" aria-label="Correct responses under latency budgets">
        {Array.from({length:5},(_,i)=>i/4).map(y=><g key={y}><line x1="52" x2="832" y1={py(y)} y2={py(y)} stroke="#e3e8ec"/><text x="43" y={py(y)+4} textAnchor="end" fontSize="11" fill="#657483">{Math.round(y*100)}%</text></g>)}
        {[1,5,20,60,120,600].map(x=><text x={px(x)} y="264" fontSize="11" textAnchor="middle" fill="#657483" key={x}>{x}s</text>)}
        <line x1={px(Number(limit))} x2={px(Number(limit))} y1="35" y2="245" stroke="#8495a4" strokeDasharray="4 4"/>
        {curves.map((r,i)=><polyline key={r.m.model_signature} fill="none" stroke={colors[i]} strokeWidth="2.5" points={SLA_SECONDS.map(s=>`${px(s)},${py(r.d!.sla[String(s)])}`).join(' ')} />)}
      </svg></div><div className="ins-legend">{curves.map((r,i)=><span key={r.m.model_signature}><i style={{background:colors[i]}}/>{shortLabel(r.m)} · {percent(r.d!.sla[limit])} @ {limit}s</span>)}</div></>:<Empty>Case-level latency and correctness are required. Select configurations with complete latency evidence after reprojection.</Empty>}
    </Panel>
    <Panel title="Useful work and tail latency" description="Goodput is correct tasks divided by summed latest-attempt inference latency; missing timing or token counters produce no rate.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Configuration</th><th>Correct / hour</th><th>Correct ≤ {limit}s</th><th>Seconds / correct</th><th>Tokens / correct</th><th>P50</th><th>P95</th><th>P99*</th><th>Invalid</th></tr></thead><tbody>{[...rows].sort((a,b)=>(b.d?.correct_per_hour??-1)-(a.d?.correct_per_hour??-1)|| (b.v.quality??-1)-(a.v.quality??-1)).map(r=><tr key={r.m.model_signature}><td><AppLink href={evidenceHref(r.m)}>{label(r.m)}</AppLink><small>{hardware(r.m)}</small></td><td>{format(r.d?.correct_per_hour)}</td><td>{percent(r.d?.sla[limit])}</td><td>{format(r.d?.seconds_per_correct)}</td><td>{format(r.d?.output_tokens_per_correct,0)}</td><td>{valueWith(r.v.p50,'s')}</td><td>{valueWith(r.v.p95,'s')}</td><td>{valueWith(r.d?.latency_p99_ms_observed==null?null:r.d.latency_p99_ms_observed/1000,'s')}</td><td>{r.v.invalid??'—'} / {r.v.n}</td></tr>)}</tbody></table></div>
      {!rows.length&&<Empty>No configurations match this suite and family.</Empty>}<p className="ins-footnote">* P99 over reported positive inference durations; missing timings are not imputed.</p>
    </Panel>
    <Panel title="Failure composition" description="Mutually exclusive correctness and failure categories, based on recorded evaluation validity and typed inference errors.">
      {rows.some(r=>r.d)?<><div className="ins-legend">{CATEGORIES.map(([key,name,c])=><span key={key}><i style={{background:c}}/>{name}</span>)}</div><div className="ins-bar-list">{rows.filter(r=>r.d).map(r=><div key={r.m.model_signature}><div className="ins-bar-label"><span>{shortLabel(r.m)}</span><strong>{r.d!.correct}/{r.d!.n}</strong></div><div className="ins-stacked">{CATEGORIES.map(([key,name,c])=><i key={key} style={{width:(r.d!.error_counts[key]??0)/r.d!.n*100+'%',background:c}} title={name+': '+(r.d!.error_counts[key]??0)}/>)}</div></div>)}</div></>:<Empty>Historical aggregate invalid counts are visible above. Exact timeout, truncation and semantic-error categories require the case evidence.</Empty>}
      <p className="ins-footnote">Diagnostic accuracy counts all invalid responses as incorrect, including the historical Core OOS metric. It is not a replacement for the official score.</p>
    </Panel>
    {cap!=='all'&&rows.some(r=>r.d&&Object.keys(r.d.secondary_metrics??{}).length>0)&&<Panel title="Capability diagnostics" description="Task-specific secondary metrics from saved evaluator records; denominators are shown for each measurement.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Configuration</th>{Array.from(new Set(rows.flatMap(r=>Object.keys(r.d?.secondary_metrics??{})))).map(k=><th key={k}>{k.replaceAll('_',' ')}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.m.model_signature}><td>{shortLabel(r.m)}</td>{Array.from(new Set(rows.flatMap(r=>Object.keys(r.d?.secondary_metrics??{})))).map(k=>{const v=r.d?.secondary_metrics?.[k];return <td key={k}>{v?format(v.mean,3)+' · n='+v.n:'—'}</td>})}</tr>)}</tbody></table></div>
    </Panel>}
    {cap!=='all'&&rows.some(r=>r.d?.risk_coverage?.length)&&<Panel title="Confidence and selective risk" description="Top-label error among accepted valid predictions, as the reported confidence threshold rises. Coverage uses all cases; unreported confidence never becomes an accepted prediction.">
      <div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Configuration</th><th>Reported confidence</th>{[0,.5,.7,.8,.9,.95,1].map(v=><th key={v}>≥{percent(v)}</th>)}</tr></thead><tbody>{rows.filter(r=>r.d?.risk_coverage?.length).map(r=><tr key={r.m.model_signature}><td>{shortLabel(r.m)}</td><td>{r.d?.confidence_observed}/{r.d?.n}</td>{r.d?.risk_coverage?.map(p=><td key={p.threshold}>{percent(p.coverage)} coverage<small>{p.risk==null?'No accepted cases':percent(p.risk)+' risk'}</small></td>)}</tr>)}</tbody></table></div>
    </Panel>}
  </>;
}

function BenchmarkIntelligence({scope}:{scope:ComparisonScope}){
  const [requested,setSelected]=useState(Object.keys(scope.expected_cases)[0]??''),[filter,setFilter]=useState('mixed'),[query,setQuery]=useState('');
  const selected=Object.hasOwn(scope.expected_cases,requested)?requested:Object.keys(scope.expected_cases)[0]??'';
  const results=Object.keys(scope.expected_cases).map(cap=>({cap,h:health(scope,cap)}));
  const current=results.find(r=>r.cap===selected)?.h;
  const excluded=scope.coverage.filter(c=>!c.eligible);
  return <>
    <Head title="Benchmark Intelligence" description="Inspect how well the benchmark discriminates models and where more difficult or better-validated cases are needed." actions={<AppLink href="/benchmarks" className="ins-btn">Methodology & coverage <ArrowUpRight size={15}/></AppLink>}/>
    <EvidenceStatus scope={scope}/>
    <div className="ins-summary"><div><small>Comparable configurations</small><strong>{scope.decision.model_summaries.length}</strong></div><div><small>Excluded from aligned ranking</small><strong>{excluded.length}</strong></div><div><small>Planned cases per configuration</small><strong>{Object.values(scope.expected_cases).reduce((a,b)=>a+b,0)}</strong></div></div>
    <Panel title="Saturation by capability" description="Family-balanced difficulty from identical case IDs. Each family has equal weight regardless of its number of configurations.">
      {results.some(r=>r.h)?<><div className="ins-legend"><span><i style={{background:'#9cbdae'}}/> All solved</span><span><i style={{background:'#557fa8'}}/> Mixed outcomes</span><span><i style={{background:'#ca8181'}}/> All failed</span></div><div className="ins-bar-list">{results.map(({cap,h})=>h?<button key={cap} className={'ins-health-row '+(selected===cap?'active':'')} onClick={()=>setSelected(cap)}><div className="ins-bar-label"><strong>{capLabel(cap)}</strong><small>{h.families} families · {h.n} cases</small></div><div className="ins-stacked">{[h.allCorrect,h.mixed,h.allWrong].map((n,i)=><i key={i} style={{width:n/h.n*100+'%',background:['#9cbdae','#557fa8','#ca8181'][i]}} title={String(n)}/>)}</div><div className="ins-health-counts">{h.allCorrect} solved by all · {h.mixed} mixed · {h.allWrong} failed by all</div></button>:<Empty key={cap}>{capLabel(cap)}: no aligned case evidence.</Empty>)}</div></>:<Empty>No case-level outcomes in this snapshot. Reproject original runs to measure saturation; aggregate scores alone cannot reveal which cases all models solve.</Empty>}
    </Panel>
    <Panel title="Difficulty calibration" description="Compare assigned difficulty labels with observed family-balanced success. Advanced labels remain provisional." actions={<CapSelect scope={scope} cap={selected} setCap={setSelected} all={false}/>}>
      {current?<><div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Difficulty</th><th>Cases</th><th>Empirical success</th></tr></thead><tbody>{Array.from(new Set(current.items.map(i=>i.difficulty))).map(d=>{const rows=current.items.filter(i=>i.difficulty===d);return <tr key={d}><td>{d}</td><td>{rows.length}</td><td>{percent(rows.reduce((s,i)=>s+i.success,0)/rows.length)}</td></tr>})}</tbody></table></div><Note>{current.configs} configurations, {current.families} family buckets. {current.families<2?'Single-family pilot; cannot infer cross-family saturation. ':''}All-correct cases may still be useful as reliability checks; all-failed cases merit ground truth review.</Note></>:<Empty>No validated empirical difficulty for this capability yet.</Empty>}
    </Panel>
    <Panel title="Case discovery" description="Review sample IDs by difficulty and exploratory discrimination. Top−bottom contrast excludes the item itself when ordering families; fewer than four families or tied ability splits are not scored.">
      <div className="ins-filters"><Select name="Case outcome" value={filter} onChange={setFilter} options={[{value:'mixed',label:'Mixed outcomes'},{value:'failed',label:'All failed'},{value:'solved',label:'All solved'},{value:'all',label:'All cases'}]}/><label className="ins-search"><Search size={15}/><input aria-label="Search case ID" placeholder="Search case ID" value={query} onChange={e=>setQuery(e.target.value)}/></label></div>
      {current?<div className="ins-table-scroll"><table className="ins-table"><thead><tr><th>Case ID</th><th>Difficulty</th><th>Success</th><th>Discrimination Δ</th></tr></thead><tbody>{current.items.filter(i=>i.sample.toLowerCase().includes(query.toLowerCase())&&(filter==='all'||filter==='mixed'&&i.success>0&&i.success<1||filter==='failed'&&i.success===0||filter==='solved'&&i.success===1)).sort((a,b)=>(b.gap??-2)-(a.gap??-2)||a.success-b.success).map(i=><tr key={i.sample}><td>{i.sample}</td><td>{i.difficulty}</td><td>{percent(i.success)}</td><td>{i.gap==null?'—':format(i.gap*100,1)+' pp'}</td></tr>)}</tbody></table></div>:<Empty>No sample-level evidence.</Empty>}
      <AppLink href={'/capabilities/'+selected}>Capability and dataset evidence →</AppLink>
    </Panel>
    <details className="ins-evidence"><summary>Coverage audit: {excluded.length} excluded configurations</summary>{excluded.map(c=><p key={c.model_signature}><strong>{configurationPresentation(c).label}</strong> · {c.matched_capabilities}/{c.expected_capabilities} aligned capabilities · {c.issues.map(i=>i.reason.replaceAll('_',' ')).join(', ')}</p>)}</details>
  </>;
}

export function InsightsPage({view}:{view:'landscape'|'comparison'|'reliability'|'intelligence'}){
  const {scope:base,filters,setFilters}=useInsightScope();
  const candidate=useMemo(()=>filters.capabilities.length===1?capabilityScope(base,rawOverview,filters.capabilities[0]):base,[base,filters.capabilities]);
  const result=useMemo(()=>filterScope(candidate,filters),[candidate,filters]);
  const {scope}=result;
  // Preserve local plot controls while shared filters change; reset between distinct suites.
  return <div className="ins-page"><InsightFilterBar key={base.scope} base={base} candidate={candidate} filters={filters} setFilters={setFilters} result={result}/>
    <div className="ins-page" key={base.scope}>{view==='landscape'?<Landscape scope={scope} archiveScope={base} filters={filters} caseSlice={result.caseSlice}/>:view==='comparison'?<><Comparison scope={scope} caseSlice={result.caseSlice}/><ArchiveComparison/></>:view==='reliability'?<Reliability scope={scope}/>:<BenchmarkIntelligence scope={scope}/>}</div></div>;
}
