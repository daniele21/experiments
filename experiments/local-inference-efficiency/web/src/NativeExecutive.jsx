import React from 'react';
import evidence from './native-evidence.json';
import { f, Table, PairChart, Configuration, Cache, source } from './NativeOverview.jsx';
import { Graph, Bandwidth, Ledger } from './NativeDiagnostics.jsx';
import { baseline, pairs, before, after, mean, median, change, signed, SpeedProof, TrialPlot, PhaseDiagram, LookupDiagram, WorkerDiagram, CacheTradeoff, GpuProof } from './NativeStoryVisuals.jsx';
import './native-executive.css';

const latency=evidence.executive.estimatedLatencyPairsMs;
const register=source+'/docs/research/EVIDENCE-REGISTER.md';
const changes=[
 {id:'phase',title:'Memory follows the workload.',label:'01 / Cache management',value:'−50%',unit:'prefill cache target',description:'DwarfStar uses a static 2 GiB target. Korgis reduces it during prompt processing and restores it for generation.',Visual:PhaseDiagram,detail:'The phase-aware policy admits 94 expert slots in prefill and 701 in decode. The budget includes staging. This is a cache target, not a 50% reduction in total RAM. Earlier Wave 0–1 screens found a prefill/decode trade-off, not an isolated contribution to the consolidated speed gain.',link:register},
 {id:'bitmap',title:'Find resident experts with less work.',label:'02 / Expert lookup',value:'−98.3%',unit:'scan entries · earlier screen',description:'An ordered bitmap replaces resident-entry scanning while preserving victim order.',Visual:LookupDiagram,detail:'The earlier Wave 3B report recorded approximately 98.3% fewer scan entries and 81.7% lower scan duration. The isolated throughput comparison was confounded by scheduling regimes. The diagram is conceptual, not a measured trace or literal bitmap layout.',link:register},
 {id:'workers',title:'Use fewer, explicitly prioritized workers.',label:'03 / I/O scheduling',value:'9 → 4',unit:'persistent I/O workers',description:'Four persistent workers with explicit Utility QoS replace the nine-worker default policy.',Visual:WorkerDiagram,detail:'Wave 8 Utility vs User Initiated median paired decode ratio was 1.001747. Utility passed a bounded noninferiority screen, but the root cause of spontaneous slow regimes remains open. QoS is not permanent physical core affinity. The combined P0-1 benefit is not attributable to this change alone.',link:source+'/docs/research/2026-12-11-wave8-phase-pool-gpu.md'}
];
const avg=(rows,i,scale=1)=>mean(rows.map(p=>p[i]))/scale;
const range=xs=>f(Math.min(...xs))+'–'+f(Math.max(...xs));

function Disclosure({id,title,description,children}){
 return <details className="story-disclosure" id={id}><summary><span><strong>{title}</strong>{description&&<small>{description}</small>}</span><span className="disclosure-plus" aria-hidden="true"/></summary><div className="story-disclosure-content">{children}</div></details>;
}
function SectionHeading({kicker,title,description}){
 return <div className="story-heading"><p className="ne-kicker">{kicker}</p><h2>{title}</h2>{description&&<p>{description}</p>}</div>;
}
function PerformanceDetail(){
 const [metric,setMetric]=React.useState('decode');
 const measurements=[
 ['Decode',f(avg(pairs,0))+' tok/s',f(avg(pairs,1))+' tok/s',signed(change(pairs,0))],
 ['Prefill',f(avg(pairs,2),1)+' tok/s',f(avg(pairs,3),1)+' tok/s',signed(change(pairs,2))],
 ['First token (estimated)',f(avg(latency,0,1000))+' s',f(avg(latency,1,1000))+' s',signed(change(latency,0))],
 ['Complete inference (estimated)',f(avg(latency,2,1000))+' s',f(avg(latency,3,1000))+' s',signed(change(latency,2))],
 ['Peak RSS (median)',f(evidence.executive.peakRssMedianGiB[0])+' GiB',f(evidence.executive.peakRssMedianGiB[1])+' GiB','≈ unchanged']
 ];
 return <>
  <div className="story-scorecard" aria-label="Measured workload comparison">
   <div className="story-score-head"><span>Metric</span><span>DwarfStar</span><span>Korgis</span><span>Median paired change</span></div>
   {measurements.map(([label,a,b,d])=><div className="story-score-row" key={label}><strong>{label}</strong><span><small>DwarfStar</small>{a}</span><span><small>Korgis</small>{b}</span><span><small>Paired change</small>{d}</span></div>)}
  </div>
  <p className="story-note">Throughput and latency columns are arithmetic means; RSS is median. Paired changes use the median of within-pair ratios, not a ratio of means. Latencies are native estimates, excluding startup and HTTP. No individual-patch attribution.</p>
  <div className="ne-switch" role="group" aria-label="Individual trial metric"><button type="button" aria-pressed={metric==='decode'} onClick={()=>setMetric('decode')}>Decode</button><button type="button" aria-pressed={metric==='prefill'} onClick={()=>setMetric('prefill')}>Prefill</button></div>
  <PairChart comparison={baseline} metric={metric}/>
  <div className="story-scroll" tabIndex={0} aria-label="Individual estimated latency measurements"><Table headers={['Pair','DwarfStar first token (s)','Korgis first token (s)','DwarfStar inference (s)','Korgis inference (s)']} rows={latency.map((p,i)=>[i+1,...p.map(x=>f(x/1000))])}/></div>
 </>;
}
export default function NativeExecutive(){
 const {fixture}=evidence;
 return <main className="native-evidence executive story" id="main">
  <header className="story-header" id="overview">
   <p className="ne-kicker">Korgis Native · Inference research</p>
   <h1>Faster Qwen4 inference.<br className="story-desktop-break"/> Same model, same Mac.</h1>
   <p className="story-lead">Optimizing the DwarfStar runtime on Apple Silicon — improving observed throughput and consistency without further quantizing the checkpoint.</p>
   <div className="story-context"><span><strong>{fixture.hardware}</strong> · {fixture.memoryGiB} GiB unified memory</span><span>{fixture.model} · {f(fixture.modelGiB)} GiB GGUF</span><span>Exploratory physical evidence · 11 Dec 2026</span></div>
  </header>
  <section className="story-opening" aria-label="Executive results">
   <SpeedProof/>
   <div className="story-takeaways">
    <article><strong>More consistent generation</strong><p>All six Korgis trials stayed near 20 tok/s; two DwarfStar trials slowed below 15.</p></article>
    <article><strong>Memory follows the phase</strong><p>Half the cache target during prefill, with the original 2 GiB target restored for decode.</p></article>
    <article><strong>Know where to stop</strong><p>Major BF16 projections already approach a read-only reference. Bigger caches do not improve decode here.</p></article>
   </div>
   <a className="story-action" href="#changes">Explore what changed <span aria-hidden="true">↓</span></a>
  </section>
  <section className="story-section" id="evidence" aria-labelledby="stability-heading">
   <p className="ne-kicker">Performance evidence</p>
   <h2 id="stability-heading">The improvement is not just the average.</h2>
   <p className="story-intro">The candidate held a much narrower observed range: {range(after)} tok/s, versus {range(before)} for the frozen reference.</p>
   <TrialPlot/>
   <Disclosure id="deep-pairs" title="Inspect performance measurements" description="Individual pairs, prefill, estimated latency and memory"><PerformanceDetail/></Disclosure>
  </section>
  <section className="story-section" id="changes">
   <SectionHeading kicker="Runtime changes" title="Three targeted changes. No new weights." description="A single combined configuration, with local mechanisms explained separately. The observed end-to-end benefit cannot be assigned to any one patch."/>
   <div className="story-changes">
    {changes.map(({id,title,label,value,unit,description,Visual,detail,link})=><article className="story-change" key={id}>
     <div className="change-copy"><p className="ne-kicker">{label}</p><h3>{title}</h3><div className="change-stat"><strong>{value}</strong><span>{unit}</span></div><p>{description}</p></div>
     <div className="change-visual"><Visual/></div>
     <Disclosure id={'detail-'+id} title="Implementation & evidence"><p>{detail}</p><a href={link}>Research notes and source</a></Disclosure>
    </article>)}
   </div>
  </section>
  <section className="story-section" id="findings">
   <SectionHeading kicker="What the experiments revealed" title="Not every optimization makes inference faster." description="The research narrowed the useful changes and identified where the remaining cost sits."/>
   <article className="story-finding">
    <div className="finding-copy"><p className="ne-kicker">01 / Memory trade-off</p><h3>More cache. Less I/O. Not more speed.</h3><div className="change-stat"><strong>{signed(evidence.cache[3].reads/evidence.cache[0].reads-1,1)}</strong><span>logical expert reads at 8 GiB vs 2 GiB</span></div><p>Increasing capacity to 8 GiB removed most logical reads, but decode was slightly slower in the paired test. At 12 GiB the read count did not improve further.</p></div>
    <CacheTradeoff/>
    <Disclosure id="deep-cache" title="Explore the full capacity evidence" description="Hit rate, resident experts, memory, first 16 tokens and paired speed"><Cache/></Disclosure>
   </article>
   <article className="story-finding">
    <div className="finding-copy"><p className="ne-kicker">02 / GPU bottleneck</p><h3>BF16 projections are already efficient.</h3><div className="change-stat"><strong>~99%</strong><span>output head: paired read/GEMV time ratio</span></div><p>Multi GEMV dominates observed encoder durations. The output head achieves almost the same logical read rate as the read-only reference, suggesting limited return from generic geometry tuning.</p></div>
    <GpuProof/>
    <Disclosure id="deep-gpu" title="Inspect GPU profiling and real-weight benchmarks" description="Kernel/stage breakdown, eight tensor families, rotating matrix pools"><Graph/><Bandwidth/></Disclosure>
   </article>
  </section>
  <section className="story-section" id="status">
   <SectionHeading kicker="Decision" title="Keep the 1 → 2 GiB reference profile." description="Keep the original checkpoint, four Utility workers, ordered bitmap, chunk 128 and original GEMV / MoE / GDN kernels."/>
   <div className="story-decision-profile"><div><span className="story-label">Reference profile</span><strong>1 → 2 GiB</strong><p>Prefill → decode cache target</p></div><div><h3>Use the larger profiles selectively</h3><p><strong>4 GiB</strong> — resource candidate, fewer logical reads without a material speed gain.<br/><strong>8 GiB</strong> — diagnostic profile for GPU research only.</p></div></div>
   <Disclosure id="deep-config" title="Configuration and candidates not promoted" description="MoE Down, GDN fusion and full settings"><Configuration/></Disclosure>
   <p className="story-note">Research configuration, not a production default. Next: broader workload confirmation, synchronization and cache-population analysis. No further quantization.</p>
   <Disclosure id="deep-ledger" title="Method, complete experiment record and reproducibility" description="76 full inference trials · 20 canaries · 240 isolated GPU measurements"><p>Same physical Mac, original mixed GGUF, 512 input tokens, 256 teacher-forced decode steps, context 2048, chunk 128, MTP disabled. Six matched pairs for the headline; 16-token bitwise canaries do not establish general task quality. Other campaigns and isolated microbenchmarks are not interchangeable with that comparison.</p><Ledger/></Disclosure>
  </section>
  <footer className="story-footer"><p>One physical machine, one controlled fixture. No general serving, quality or hardware saturation claim.</p><a href={source+'/docs/INDEX.md'}>Research documentation</a><a href="https://daniele21.github.io/korgis">Related project: Korgis</a></footer>
 </main>
}
