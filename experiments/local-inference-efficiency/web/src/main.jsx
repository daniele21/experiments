import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import history from '../../ui/history.json';
import './style.css';
import { Overview, Configuration, Cache, nav, source } from './NativeOverview.jsx';
import { Graph, Bandwidth, Ledger } from './NativeDiagnostics.jsx';
import evidence from './native-evidence.json';

const repository = 'https://github.com/daniele21/experiments/tree/main/experiments/local-inference-efficiency';
const campaign = history.filter(run => run.campaign === 'mac-mini-m6-qwen4');
const workloads = [
  { id: 'raw-greedy-64', title: 'Short prompt', metrics: [
    { key: 'ttft_s', label: 'Time to first token', unit: 's', direction: 'Lower is better' },
    { key: 'decode_tps', label: 'Generation speed', unit: 'tokens/s', direction: 'Higher is better' },
  ] },
  { id: 'document-chat-json', title: 'Document', metrics: [
    { key: 'ttft_s', label: 'Time to first token', unit: 's', direction: 'Lower is better' },
    { key: 'prefill_tps', label: 'Input processing speed', unit: 'tokens/s', direction: 'Higher is better' },
  ] },
];
const profiles = [
  { id: 'serial-1g', title: 'Serial reads' },
  { id: 'pipeline-2w', title: 'Two I/O workers' },
];

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const midpoint = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[midpoint] : (sorted[midpoint - 1] + sorted[midpoint]) / 2;
}

function format(value, unit) {
  if (!Number.isFinite(value)) return 'Unavailable';
  if (unit === 's' && value >= 60) {
    const seconds = Math.round(value);
    return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  }
  return `${value.toFixed(2)} ${unit}`;
}

function Metric({ metric, runs }) {
  const values = profiles.map(profile => ({
    ...profile,
    value: median(runs.filter(run => run.variant === profile.id).map(run => run.metrics[metric.key])),
  }));
  const max = Math.max(1, ...values.map(({ value }) => value ?? 0));
  return (
    <article className="metric">
      <h3>{metric.label}</h3>
      <p className="hint">{metric.direction}</p>
      {values.map(({ id, title, value }) => (
        <div className="measurement" key={id}>
          <div className="measurement-label"><span>{title}</span><strong>{format(value, metric.unit)}</strong></div>
          <div className="track" aria-hidden="true">
            <div className={id} style={{ width: `${(value ?? 0) / max * 100}%` }} />
          </div>
        </div>
      ))}
    </article>
  );
}

function LegacyApp() {
  const [selected, select] = useState(workloads[0].id);
  const workload = workloads.find(item => item.id === selected);
  const runs = campaign.filter(run => run.status === 'observed' && run.workload === selected);
  const completed = campaign.filter(run => run.status === 'observed');
  const documentRuns = completed.filter(run => run.workload === 'document-chat-json');
  const documentFirstToken = profiles.map(profile =>
    median(documentRuns.filter(run => run.variant === profile.id).map(run => run.metrics.ttft_s)));
  const secondsSaved = documentFirstToken.every(Number.isFinite)
    ? Math.round(documentFirstToken[0] - documentFirstToken[1]) : null;
  const zeroSwap = completed.length > 0 && completed.every(run => run.metrics.peak_swap_growth_bytes === 0);
  const baseline = campaign.find(run => run.variant === 'official-lazy');
  return (
    <main>
      <header>
        <span className="eyebrow">Local inference benchmarks</span>
        <h1>Qwen4 on Mac mini M6</h1>
        <p className="subtitle">Qwen4-35B-A3B · 32 GB unified memory · UD-Q4_K_M GGUF</p>
      </header>

      {secondsSaved > 0 && (
        <section className="takeaway" aria-label="Main result">
          <h2>Two workers cut document wait by {secondsSaved} seconds</h2>
          <p>With a 1 GiB expert cache, the first token arrived in {format(documentFirstToken[1], 's')} instead of {format(documentFirstToken[0], 's')}.</p>
          {zeroSwap && <p>All {completed.length} completed trials ran without observed swap growth.</p>}
        </section>
      )}

      <section aria-labelledby="comparison">
        <h2 id="comparison">Compare the two profiles</h2>
        <div className="selector" role="group" aria-label="Workload">
          {workloads.map(item => (
            <button type="button" aria-pressed={selected === item.id} key={item.id} onClick={() => select(item.id)}>{item.title}</button>
          ))}
        </div>
        <p className="hint" aria-live="polite">
          {runs[0]?.metrics.prompt_tokens ?? '—'} input tokens · {runs.length} completed trials · medians by profile
        </p>
        <div className="metrics">{workload.metrics.map(metric => <Metric key={metric.key} metric={metric} runs={runs} />)}</div>
        <details>
          <summary>Individual trials</summary>
          <div className="table-scroll">
            <table>
              <thead><tr><th scope="col">Profile</th><th scope="col">First token</th><th scope="col">Prefill</th><th scope="col">Generation</th></tr></thead>
              <tbody>{runs.map(run => (
                <tr key={run.run_id}>
                  <th scope="row">{profiles.find(profile => profile.id === run.variant)?.title ?? run.variant}</th>
                  <td>{format(run.metrics.ttft_s, 's')}</td>
                  <td>{format(run.metrics.prefill_tps, 'tokens/s')}</td>
                  <td>{format(run.metrics.decode_tps, 'tokens/s')}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </details>
      </section>

      <section className="method" aria-labelledby="method">
        <h2 id="method">How to read these results</h2>
        <p>Three runs per profile and workload on one Mac. Each profile used a 1 GiB cache and one session. The document test checked the returned JSON against a fixed answer.</p>
        {baseline && <p><strong>Official llama.cpp baseline.</strong> The diagnostic loader refused an 18.77 GiB request before generation. Baseline speed is unavailable.</p>}
        <p>The OS file cache was uncontrolled. These measurements cover the diagnostic runtime. Managed Korgis serving still needs qualification.</p>
        <p><a href={repository}>Experiment source and methodology</a></p>
      </section>
    </main>
  );
}

function NativeDashboard(){
  const {fixture} = evidence;
  return <main className="native-evidence">
    <header className="ne-header">
      <div className="ne-kicker">Korgis Native / Physical research / {evidence.date}</div>
      <h1>How fast can Qwen4 run on 32 GB?</h1>
      <p className="subtitle">A same-weight, Metal-first inference study on Apple M6. What improved, what did not, and where the remaining latency lives.</p>
      <div className="ne-meta"><span>{fixture.hardware}</span><span>{fixture.memoryGiB} GiB unified memory</span><span>{fixture.model}</span><span>{fixture.weights}</span><span>Same GGUF · {fixture.modelGiB} GiB</span><span>{fixture.prompt} input / {fixture.decode} decode tokens</span><span>{fixture.mode}</span></div>
      <nav className="ne-nav" aria-label="Research sections">{nav.map(([id,label])=><a href={'#'+id} key={id}>{label}</a>)}</nav>
    </header>
    <Overview/><Configuration/><Cache/><Graph/><Bandwidth/><Ledger/>
    <footer className="ne-footer">Exploratory results from one physical machine and fixture. No general serving or quality claims. No new quantization. <a href={source+'/docs/INDEX.md'}>Research documentation</a></footer>
  </main>
}
function App(){
  const legacy=new URLSearchParams(window.location.search).get('view')==='legacy';
  return <><nav className="dashboard-mode" aria-label="Benchmark collection"><a href="?view=native" aria-current={!legacy?'page':undefined}>Korgis Native · DwarfStar</a><a href="?view=legacy" aria-current={legacy?'page':undefined}>Earlier llama.cpp study</a></nav>{legacy?<LegacyApp/>:<NativeDashboard/>}</>;
}
createRoot(document.getElementById('root')).render(<App />);
