import React from 'react';
import evidence from './native-evidence.json';
import { f, Track, Table, Overview, Configuration, Cache, source } from './NativeOverview.jsx';
import { Graph, Bandwidth, Ledger } from './NativeDiagnostics.jsx';
import './native-executive.css';

const pairs=evidence.comparisons.find(x=>x.id===evidence.executive.baselineComparison).pairs;
const latency=evidence.executive.estimatedLatencyPairsMs;
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const median=xs=>{const s=[...xs].sort((a,b)=>a-b);return (s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2};
const change=(rows,i)=>median(rows.map(p=>p[i+1]/p[i]))-1;
const sign=x=>(x>=0?'+':'−')+f(Math.abs(x)*100,1)+'%';
const avg=(rows,i,scale=1)=>mean(rows.map(p=>p[i]))/scale;
const a=pairs.map(p=>p[0]),b=pairs.map(p=>p[1]);
const slow=xs=>xs.filter(x=>x<15).length;
const register=source+'/docs/research/EVIDENCE-REGISTER.md';
const changes=[
  {name:'Phase-aware expert cache',area:'Memory',before:'Static 2 GiB target',after:'1 GiB prefill → 2 GiB decode',benefit:'50% lower cache target during prefill; 94 → 701 admitted expert slots at decode.',proof:'94 → 701 admitted expert slots; exact canaries. Earlier capacity trade-off, not a standalone P0-1 speed attribution.',link:register},
  {name:'Ordered resident bitmap',area:'Cache lookup',before:'Scan resident entries',after:'Indexed resident set, same victim order',benefit:'~98% fewer scan entries',proof:'Wave 3B prior report: ~98.3% fewer entries, ~81.7% lower scan duration. Isolated throughput effect confounded by regimes; not re-audited here.',link:register},
  {name:'Persistent I/O worker policy',area:'Scheduling',before:'9 workers, default QoS',after:'4 workers, explicit Utility QoS',benefit:'56% fewer I/O workers; consistent fast regime in the combined profile.',proof:'Wave 8 Utility vs Initiated median paired decode ratio 1.001747. No individual contribution to P0-1 established, no affinity guarantee.',link:source+'/docs/research/2026-12-11-wave8-phase-pool-gpu.md'}
];

function ComparisonRow({label,before,after,unit,delta,description}){return <div className="ex-score-row"><div className="ex-score-label"><strong>{label}</strong><small>{description}</small></div><div className="ex-score-value"><span>{before}</span>{unit&&<small>{unit}</small>}</div><div className="ex-score-value after"><strong>{after}</strong>{unit&&<small>{unit}</small>}</div><div className="ex-score-delta">{delta}</div></div>}
function Disclosure({id,title,subtitle,children}){return <details className="ex-disclosure" id={id}><summary><div><h3>{title}</h3><span>{subtitle}</span></div><span className="ex-chevron" aria-hidden="true">⌄</span></summary><div className="ex-disclosure-body">{children}</div></details>}

export default function NativeExecutive(){
 const {fixture}=evidence;
 const cache2=evidence.cache[0],cache4=evidence.cache[1];
 const readsSaved=1-cache4.reads/cache2.reads;
 return <main className="native-evidence executive">
  <header className="ex-header">
   <div className="ne-kicker">Korgis Native <span className="ex-slash">/</span> Experimental benchmark <span className="ex-slash">/</span> {evidence.date}</div>
   <h1>Faster Qwen4 inference.<br className="ex-desktop-break"/> Same model, same Mac.</h1>
   <p className="subtitle">Three runtime changes deliver a more consistent decode regime versus frozen DwarfStar, without further quantizing the checkpoint.</p>
   <div className="ex-hardware"><strong>{fixture.hardware} · 32 GiB unified memory</strong><span>{fixture.model} · 61.70 GiB GGUF · original weights</span></div>
  </header>
  <section className="ex-first" aria-label="Executive comparison">
   <div className="ex-hero">
    <article className="ex-headline">
     <span className="ex-label">Mean generation speed</span>
     <div className="ex-big">{f(mean(b))}<small> tok/s</small></div>
     <div className="ex-gain">{sign(mean(b)/mean(a)-1)} <span>vs frozen DwarfStar</span></div>
     <div className="ex-hero-bars">
      <div><span>DwarfStar</span><strong>{f(mean(a))}</strong></div><Track value={mean(a)} max={22} color="control"/>
      <div><span>Korgis Native</span><strong>{f(mean(b))}</strong></div><Track value={mean(b)} max={22}/>
     </div>
    </article>
    <div className="ex-side">
     <article><span className="ex-label">Typical paired gain</span><strong>{sign(change(pairs,0))}</strong><small>Median of 6 paired speed ratios</small></article>
     <article><span className="ex-label">Slow runs below 15 tok/s</span><strong>{slow(a)}/6 <span className="ex-arrow">→</span> {slow(b)}/6</strong><small>All trials retained; not a stability guarantee</small></article>
     <article><span className="ex-label">Prompt processing</span><strong>{sign(change(pairs,2))}</strong><small>Median paired prefill gain</small></article>
    </div>
   </div>
   <div className="ex-footnote"><strong>Why two speed figures?</strong> The average includes two slow DwarfStar trials; the paired median is the conservative estimate. The six Korgis trials range from {f(Math.min(...b))} to {f(Math.max(...b))} tok/s.</div>

  </section>
  <section className="ex-changes" aria-labelledby="ex-changes-title">
   <div className="ex-section-title"><div><div className="ne-kicker">What changed</div><h2 id="ex-changes-title">Three changes in the reference candidate</h2></div><span className="ex-tag">Same-weight runtime</span></div>
   <div className="ex-change-grid">{changes.map((c,i)=><article className="ex-change" key={c.name}>
    <div className="ex-change-top"><span className="ex-number">0{i+1}</span><span className="ex-label">{c.area}</span></div><h3>{c.name}</h3>
    <div className="ex-before"><small>DwarfStar</small><span>{c.before}</span></div>
    <div className="ex-after"><small>Korgis</small><strong>{c.after}</strong></div>
    <p className="ex-benefit">{c.benefit}</p>
    <details><summary>Evidence &amp; limits</summary><p>{c.proof}</p><a href={c.link}>Research notes</a></details>
   </article>)}</div>
   <p className="ex-footnote">The measured speed and stability benefit above belongs to the three changes together. Local metrics such as scan counts cannot be added up into a speedup.</p>
  </section>
  <section className="ex-impact" aria-label="Measured workload impact">
   <div className="ex-scorecard">
    <div className="ex-score-heading"><h2>Impact on the same workload</h2><span>6 matched pairs · P0-1</span></div>
    <div className="ex-score-row ex-score-columns"><span>Metric</span><span>DwarfStar</span><span>Korgis</span><span>Paired median</span></div>
    <ComparisonRow label="Prefill" before={f(avg(pairs,2),1)} after={f(avg(pairs,3),1)} unit="tok/s" delta={sign(change(pairs,2))} description="Mean input throughput"/>
    <ComparisonRow label="First token" before={f(avg(latency,0,1000))} after={f(avg(latency,1,1000))} unit="s" delta={sign(change(latency,0))} description="Mean estimated native latency"/>
    <ComparisonRow label="Complete inference" before={f(avg(latency,2,1000))} after={f(avg(latency,3,1000))} unit="s" delta={sign(change(latency,2))} description="Mean estimated prefill + decode"/>
    <ComparisonRow label="Peak RSS" before={f(evidence.executive.peakRssMedianGiB[0])} after={f(evidence.executive.peakRssMedianGiB[1])} unit="GiB" delta="≈ unchanged" description="Median process resident memory"/>
    <div className="ex-scope"><span>Same GGUF</span><span>Bitwise canary passed</span><span>512 input / 256 decode</span><span>Chunk 128 · MTP off</span></div>
    <p className="ne-note">Latency is estimated from native benchmark throughput and first-step timing, not HTTP TTFT or startup time. The combined comparison does not isolate individual patches.</p>
   </div>
  </section>
  <section className="ex-decisions" aria-labelledby="ex-decisions-title">
   <div className="ex-section-title"><div><div className="ne-kicker">What to keep</div><h2 id="ex-decisions-title">Recommended research configuration</h2></div></div>
   <div className="ex-recommend">
    <div><span className="ex-label">Reference profile</span><h3>1 → 2 GiB</h3><p>Phase-aware cache · 4 Utility workers · ordered bitmap · chunk 128.</p><small>Original BF16 projections, output head and MoE kernels. Not a release default.</small></div>
    <div className="ex-alternatives"><div><strong>4 GiB decode</strong><span>{f(readsSaved*100,1)}% fewer logical reads vs 2 GiB; no material speed gain. Resource candidate.</span></div><div><strong>8 GiB decode</strong><span>Low-I/O profiling only. 12 GiB adds no benefit on this fixture.</span></div></div>
   </div>
   <div className="ex-insights"><article><h3>Why stop at 2 GiB?</h3><p>More resident experts reduce I/O, but measured decode does not become faster.</p><a href="#deep-cache" onClick={()=>{document.getElementById('deep-cache').open=true}}>Explore cache trade-offs ↓</a></article><article><h3>Why retain original kernels?</h3><p>Multi GEMV accounts for 67.6% of observed GPU encoder duration. Major BF16 projections approach the read-only reference.</p><a href="#deep-gpu" onClick={()=>{document.getElementById('deep-gpu').open=true}}>Explore GPU evidence ↓</a></article><article><h3>What was not promoted?</h3><p>MoE Down and GDN pairing passed bounded canaries but showed marginal or confounded whole-model gains.</p><a href="#deep-config" onClick={()=>{document.getElementById('deep-config').open=true}}>Review decisions ↓</a></article></div>
  </section>
  <section className="ex-depth" aria-label="Technical evidence">
   <div className="ex-section-title"><div><div className="ne-kicker">Progressive disclosure</div><h2>Technical evidence</h2></div><span>Open only what you need</span></div>
   <Disclosure id="deep-pairs" title="Matched benchmark runs" subtitle="6 individual pairs · decode and prefill"><Overview/><Table headers={['Pair','DwarfStar first token (s)','Korgis first token (s)','DwarfStar inference (s)','Korgis inference (s)']} rows={latency.map((p,i)=>[i+1,...p.map(x=>f(x/1000))])}/></Disclosure>
   <Disclosure id="deep-config" title="Runtime configuration and rejected candidates" subtitle="Research profiles, exact kernels and promotion decisions"><Configuration/></Disclosure>
   <Disclosure id="deep-cache" title="Expert cache capacity sweep" subtitle="2–12 GiB · logical reads, hit rate, memory and speed"><Cache/></Disclosure>
   <Disclosure id="deep-gpu" title="GPU anatomy and real-weight bandwidth" subtitle="Encoder attribution, Multi GEMV and 191 matrix checks"><Graph/><Bandwidth/></Disclosure>
   <Disclosure id="deep-ledger" title="Complete experiment record" subtitle="76 full inference trials · 20 canaries · 240 isolated GPU measurements"><Ledger/></Disclosure>
  </section>
  <footer className="ne-footer">One physical machine, one controlled inference fixture. No additional quantization, general quality, serving, or hardware saturation claim. <a href={source+'/docs/INDEX.md'}>Research documentation</a></footer>
 </main>
}
