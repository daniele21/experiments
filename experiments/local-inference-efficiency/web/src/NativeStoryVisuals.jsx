import React, { useState } from 'react';
import evidence from './native-evidence.json';
import { f, ratio, comparison } from './NativeOverview.jsx';

export const baseline = evidence.comparisons.find(c=>c.id===evidence.executive.baselineComparison);
export const pairs = baseline.pairs;
export const before = pairs.map(p=>p[0]);
export const after = pairs.map(p=>p[1]);
export const mean = xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
export const median = xs=>{const s=[...xs].sort((a,b)=>a-b);return (s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2};
export const change = (rows,i)=>median(rows.map(p=>p[i+1]/p[i]))-1;
export const signed = (r,d=2)=>(r>=0?'+':'−')+f(Math.abs(r)*100,d)+'%';
const slow = xs=>xs.filter(x=>x<15).length;
const range = xs=>f(Math.min(...xs))+'–'+f(Math.max(...xs));

function MetricBar({label,value,max=22,kind}) {
  return <div className="story-bar-row"><div><span>{label}</span><strong>{f(value)} tok/s</strong></div><div className="story-track"><span className={kind} style={{width:100*value/max+'%'}}/></div></div>;
}

export function SpeedProof(){
 return <figure className="story-proof" aria-labelledby="speed-title">
  <div className="speed-proof-main">
   <div><p className="story-label" id="speed-title">Mean generation speed</p><div className="story-number">{f(mean(after))}<span> tok/s</span></div><p className="story-gain">{signed(mean(after)/mean(before)-1,1)} <span>vs frozen DwarfStar</span></p></div>
   <div className="speed-bars"><MetricBar label="DwarfStar" value={mean(before)} kind="reference"/><MetricBar label="Korgis Native" value={mean(after)} kind="candidate"/></div>
  </div>
  <div className="proof-secondary">
   <div><strong>{signed(change(pairs,0))}</strong><span>Median paired decode gain</span></div>
   <div><strong>{slow(before)}/6 <span className="story-arrow">→</span> {slow(after)}/6</strong><span>Trials below 15 tok/s</span></div>
   <div><strong>{signed(change(pairs,2))}</strong><span>Median paired prefill gain</span></div>
  </div>
  <figcaption>The mean includes two slow DwarfStar trials; the paired median is the more conservative comparison. Six matched pairs on the same checkpoint and workload.</figcaption>
 </figure>;
}

const xmin=10,xmax=22;
const xPosition=v=>100*(v-xmin)/(xmax-xmin)+'%';
export function TrialPlot(){
 const offsets=[[0,0,-12,12,0,24],[-25,-15,-5,5,15,25]];
 return <figure className="story-trial-figure" aria-labelledby="trial-heading">
  <div className="story-figure-title"><h3 id="trial-heading">Every trial, on the same scale</h3><span>Decode tok/s</span></div>
  <div className="trial-legend"><span><i className="legend-dot reference"/>DwarfStar</span><span><i className="legend-dot candidate"/>Korgis Native</span><span><i className="legend-slow"/>Below 15 tok/s</span></div>
  <div className="trial-plot" role="img" aria-label={'DwarfStar six trials: '+before.map(v=>f(v)).join(', ')+'. Korgis six trials: '+after.map(v=>f(v)).join(', ')+'. Units tokens per second. Two DwarfStar trials below 15, none Korgis.'}>
   <div className="trial-labels" aria-hidden="true"><span>DwarfStar</span><span>Korgis</span></div>
   <div className="trial-axis" aria-hidden="true">
    <div className="trial-slow" style={{width:xPosition(15)}}/>
    {[10,12,14,16,18,20,22].map(t=><div className="trial-tick" key={t} style={{left:xPosition(t)}}><span>{t}</span></div>)}
    <div className="trial-threshold" style={{left:xPosition(15)}}/>
    {[before,after].map((xs,i)=><div className="trial-band" style={{top:i?'75%':'25%'}} key={i}>{xs.map((v,j)=><span key={j} className={'trial-point '+(i?'candidate':'reference')} style={{left:xPosition(v),transform:'translate(-50%, calc(-50% + '+offsets[i][j]+'px))'}}/>)}</div>)}
   </div>
  </div>
  <div className="trial-ranges"><div><span>DwarfStar range</span><strong>{range(before)}</strong></div><div><span>Korgis range</span><strong className="story-blue">{range(after)}</strong></div></div>
  <figcaption>All 12 measurements are shown. Vertical offsets only separate overlapping points; they do not represent another metric. This is observed consistency, not a guarantee of future stability.</figcaption>
 </figure>;
}

export function PhaseDiagram(){
 return <div className="phase-diagram" role="img" aria-label="DwarfStar static cache target 2 GiB in prefill and decode. Korgis target 1 GiB in prefill and 2 GiB in decode.">
  <div className="phase-grid" aria-hidden="true"><span/><span>Prefill</span><span>Decode</span>{[['DwarfStar',2,2],['Korgis',1,2]].map(([label,p,d],i)=><React.Fragment key={label}><strong>{label}</strong>{[p,d].map((v,j)=><div key={j} className="phase-cell"><div className={i?'candidate':'reference'} style={{height:50*v+'%'}}/><b>{v} GiB</b></div>)}</React.Fragment>)}</div>
 </div>;
}
export function LookupDiagram(){
 return <div className="lookup-diagram" role="img" aria-label="Conceptual illustration: the original resident lookup scans entries; the ordered bitmap indexes the resident set and preserves victim order. Not to scale.">
  <div aria-hidden="true"><span>DwarfStar · resident scan</span><div className="lookup-cells">{Array.from({length:12},(_,i)=><i key={i} className={i===9?'candidate':i<9?'reference':'unused'}/>)}</div><div className="lookup-path"><span>Scan entries</span><span>→ match</span></div></div>
  <div aria-hidden="true"><span>Korgis · ordered bitmap</span><div className="lookup-cells">{Array.from({length:12},(_,i)=><i key={i} className={i===9?'candidate':'unused'}/>)}</div><div className="lookup-path indexed"><span>Indexed lookup</span><span>↑</span></div></div>
 </div>;
}
export function WorkerDiagram(){
 return <div className="worker-diagram" role="img" aria-label="DwarfStar 9 I/O workers, default QoS. Korgis 4 persistent I/O workers, explicit Utility QoS. No physical core affinity.">
  {[['DwarfStar',9,'Default QoS'],['Korgis',4,'Utility QoS']].map(([label,n,q],i)=><div key={label} aria-hidden="true"><div className="worker-label"><strong>{label}</strong><span>{q}</span></div><div className="worker-cells">{Array.from({length:9},(_,j)=><i key={j} className={j<n?(i?'candidate':'reference'):'unused'}/>)}</div><b>{n} workers</b></div>)}
 </div>;
}

const cache=evidence.cache;
const recommendation={2:'Reference profile: best supported speed / memory trade-off.',4:'Resource candidate: fewer reads, no material decode improvement.',6:'More cache, slower decode in all four pairs.',8:'Diagnostic profile: useful to reduce I/O during GPU profiling.',12:'Same read count as 8 GiB; no additional benefit on this fixture.'};
export function CacheTradeoff(){
 const [gib,setGib]=useState(2);
 const r=cache.find(c=>c.gib===gib);
 const speed=r.comparison?ratio(comparison(r.comparison))-1:0;
 const readDelta=r.reads/cache[0].reads-1;
 return <figure className="story-tradeoff" aria-labelledby="cache-visual-title">
  <div className="story-figure-title"><h3 id="cache-visual-title">Expert reads vs cache capacity</h3><span>Logical GB / 256 decode tokens</span></div>
  <div className="cache-selector" role="group" aria-label="Select cache capacity">
   {cache.map(c=><button type="button" className={'cache-column '+(gib===c.gib?'is-selected':'')} aria-pressed={gib===c.gib} key={c.gib} onClick={()=>setGib(c.gib)}><span className="cache-amount">{f(c.reads/1e9,1)}</span><span className="cache-track" aria-hidden="true"><i style={{height:c.reads/cache[0].reads*100+'%'}}/></span><strong>{c.gib} GiB</strong></button>)}
  </div>
  <div className="cache-selection" aria-live="polite">
   <div><span>Logical reads vs 2 GiB</span><strong>{gib===2?'Reference':signed(readDelta,1)}</strong><small>{f(r.reads/1e9)} GB</small></div>
   <div><span>Median paired decode change</span><strong className={speed<0?'story-warn':''}>{gib===2?'Reference':signed(speed)}</strong><small>{gib===2?'2 GiB control':gib+' vs 2 GiB'}</small></div>
  </div>
  <p className="story-decision" aria-live="polite">{recommendation[gib]}</p>
  <figcaption>Each larger-cache speed comparison uses its own 2 GiB control. Logical pread bytes are not measured SSD traffic. Select a capacity to explore the trade-off.</figcaption>
 </figure>;
}
export function GpuProof(){
 const p=evidence.profile,gemv=p.kernels[0][1],share=gemv/p.rawMs;
 const head=evidence.roofline.find(x=>x[0]==='Output head')[4].at(-1);
 return <figure className="story-gpu" aria-labelledby="gpu-title">
  <div className="story-figure-title"><h3 id="gpu-title">Where the observed GPU time goes</h3><span>{f(p.rawMs)} ms/token</span></div>
  <div className="gpu-share" role="img" aria-label={f(share*100,1)+' percent Multi GEMV, remaining observed kernel durations '+f((1-share)*100,1)+' percent'}><div style={{width:share*100+'%'}}/><span/></div>
  <div className="gpu-legend"><div><span>Multi GEMV</span><strong className="story-blue">{f(share*100,1)}%</strong></div><div><span>Other kernels</span><strong>{f((1-share)*100,1)}%</strong></div></div>
  <div className="gpu-read"><div><span>Output head · BF16</span><strong>{f(head[2],1)} <small>GB/s</small></strong></div><div><span>Read-only reference</span><strong>{f(head[3],1)} <small>GB/s</small></strong></div></div>
  <figcaption>Two fast 8 GiB diagnostic profiles; isolated real-weight read comparison. The rates are logical, not physical DRAM counters or GPU occupancy.</figcaption>
 </figure>;
}
