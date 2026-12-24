import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Info, Sparkles } from 'lucide-react';
import { useInsightScope } from '../InsightScope';
import { format } from '../insights';
import { signed } from '../insightStats';
import { advise, baseCap, DEFAULT_WEIGHT, PRESETS, resolveWeights } from '../advisor';
import { configurationShortLabel, familyPresentation } from '../modelPresentation';
import { capabilityLabel } from '../utils';
import { AppLink } from '../components/Shell';
import { ModelName } from '../components/ModelInfo';
import type { ComparisonScope } from '../types';
import './insights.css';
import './deepdive.css';

const ADVANCED: Record<string, string> = { 'advanced-qa-abstention': 'Grounded QA & Abstention', 'advanced-structured-output': 'Structured Output', 'advanced-mathematical-reasoning': 'Math & Logic', 'advanced-intent-classification': 'Fine-grained Intent', 'advanced-oos-calibration': 'Near-domain OOS' };
const capLabel = (c: string) => ADVANCED[c] ?? capabilityLabel(c);
const MEMORY = [null, 8, 16, 24, 32, 48];
const LATENCY = [null, 1, 3, 10, 30, 60];
const FLOOR = [null, 50, 70, 80, 90];
const WEIGHT_LABEL = ['Ignore', 'Low', 'Normal', 'High'];
const q = () => new URLSearchParams(location.search || location.hash.split('?')[1] || '');
const num = (v: string | null) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

export function AdvisorPage() {
  const { scope } = useInsightScope();
  return <AdvisorView key={scope.scope} scope={scope} />;
}

function AdvisorView({ scope }: { scope: ComparisonScope }) {
  const caps = Object.keys(scope.expected_cases);
  // Weights are kept by base capability id so presets and links work in both suites.
  const [byBase, setByBase] = useState<Record<string, number>>(() => {
    const w = q().get('w');
    if (!w) return {};
    return Object.fromEntries(w.split(',').map(p => p.split(':')).filter(([k, v]) => k && !Number.isNaN(Number(v))).map(([k, v]) => [k, Math.max(0, Math.min(3, Number(v)))]));
  });
  const [maxMemory, setMaxMemory] = useState<number | null>(() => num(q().get('mem')));
  const [maxP50, setMaxP50] = useState<number | null>(() => num(q().get('p50')));
  const [floor, setFloor] = useState<number | null>(() => num(q().get('floor')));
  const weights = resolveWeights(scope, byBase);
  const preset = PRESETS.find(p => caps.every(c => (p.weights[baseCap(c)] ?? DEFAULT_WEIGHT) === weights[c]));
  const result = useMemo(() => advise(scope, scope.decision.model_summaries, { weights, maxMemory, maxP50, floor }, capLabel),
    [scope, JSON.stringify(weights), maxMemory, maxP50, floor]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (location.protocol === 'file:') return;
    const p = new URLSearchParams();
    if (Object.keys(byBase).length) p.set('w', Object.entries(byBase).map(([k, v]) => `${k}:${v}`).join(','));
    if (maxMemory != null) p.set('mem', String(maxMemory));
    if (maxP50 != null) p.set('p50', String(maxP50));
    if (floor != null) p.set('floor', String(floor));
    history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p : ''));
  }, [byBase, maxMemory, maxP50, floor]);
  const top = result.ranked[0];
  const tied = result.ranked.filter(r => r.tied);
  const active = caps.filter(c => weights[c] > 0);
  return <div className="ins-page dg-page av-page">
    <header className="ins-head"><div><h1>Model Advisor</h1><p>Tell us what matters for your use case and what your hardware allows: the ranking re-weights the measured scores and says which configurations are statistically tied.</p></div></header>
    <section className="av-setup">
      <div className="av-presets" role="group" aria-label="Use case presets">{PRESETS.map(p => <button key={p.id} aria-pressed={preset?.id === p.id} onClick={() => setByBase(p.weights)} title={p.hint}><strong>{p.name}</strong><small>{p.hint}</small></button>)}</div>
      <div className="av-weights">{caps.map(c => <div key={c} className="av-weight">
        <span>{capLabel(c)}</span>
        <div className="ins-segment" role="group" aria-label={'Importance of ' + capLabel(c)}>{WEIGHT_LABEL.map((l, w) => <button key={l} aria-pressed={weights[c] === w} onClick={() => setByBase({ ...Object.fromEntries(caps.map(x => [baseCap(x), weights[x]])), [baseCap(c)]: w })}>{l}</button>)}</div>
      </div>)}</div>
      <div className="av-constraints">
        <label className="ins-select"><span>Peak memory</span><select value={maxMemory ?? ''} onChange={e => setMaxMemory(num(e.target.value))}>{MEMORY.map(v => <option key={String(v)} value={v ?? ''}>{v == null ? 'Any' : `≤ ${v} GiB`}</option>)}</select></label>
        <label className="ins-select"><span>Response time (P50)</span><select value={maxP50 ?? ''} onChange={e => setMaxP50(num(e.target.value))}>{LATENCY.map(v => <option key={String(v)} value={v ?? ''}>{v == null ? 'Any' : `≤ ${v} s`}</option>)}</select></label>
        <label className="ins-select"><span>Minimum on every weighted capability</span><select value={floor ?? ''} onChange={e => setFloor(num(e.target.value))}>{FLOOR.map(v => <option key={String(v)} value={v ?? ''}>{v == null ? 'No minimum' : `≥ ${v}`}</option>)}</select></label>
      </div>
    </section>
    {top ? <section className="av-pick" aria-live="polite">
      <div className="av-pick-main"><span className="av-kicker"><Sparkles size={14} /> Recommended</span>
        <h2><ModelName m={top.model} /></h2>
        <p>Weighted score <b>{format(top.score, 1)}</b>{top.p50 != null && <> · P50 {format(top.p50, 1)} s</>}{top.memory != null && <> · {format(top.memory, 1)} GiB peak</>}</p>
        {tied.length > 1 && <p className="av-muted">{tied.length - 1} other configuration{tied.length === 2 ? ' is' : 's are'} statistically tied — the choice among them can follow cost and speed.</p>}
      </div>
      {result.alternative && <div className="av-alt"><span className="av-kicker"><CheckCircle2 size={14} /> Same quality, cheaper</span><h3><ModelName m={result.alternative.row.model} /></h3><p>{result.alternative.why}, not significantly worse ({format(result.alternative.row.score, 1)}).</p>
        <AppLink className="ins-btn" href={`/compare?modelA=${encodeURIComponent(top.model.model_signature)}&modelB=${encodeURIComponent(result.alternative.row.model.model_signature)}`}>Compare the two</AppLink></div>}
    </section> : <div className="ins-empty"><Info size={20} /><div>No configuration meets these requirements. Relax a constraint or give a capability more weight.</div></div>}
    {result.ranked.length > 0 && <section className="ins-panel">
      <div className="ins-panel-head"><div><h2>Ranking for your use case</h2><p>Weighted mean of capability scores ({active.map(c => `${capLabel(c)} ×${weights[c]}`).join(', ')}). Gold = not significantly worse than #1 (paired bootstrap on the same cases, same weights).</p></div></div>
      <div className="av-list">{result.ranked.map((r, i) => <div key={r.model.model_signature} className={'av-row' + (r.tied ? ' tied' : '')}>
        <span className="av-rank">{i + 1}</span>
        <div className="av-name"><ModelName m={r.model} short={configurationShortLabel(r.model)} /><small>{r.strongest && r.weakest ? <>best at {capLabel(r.strongest)} · weakest at {capLabel(r.weakest)}</> : null}</small></div>
        <div className="av-score"><div className="av-bar"><i style={{ width: r.score + '%', background: familyPresentation(r.model.family, r.model.model_key).color }} /></div><b>{format(r.score, 1)}</b>
          <small>{i === 0 ? 'top' : r.vsTop ? `${signed(-r.vsTop.delta, 1)} pp${r.tied ? ' · tied' : ''}` : '—'}</small></div>
        <div className="av-caps">{r.caps.map(c => <span key={c.cap} title={`${capLabel(c.cap)}: ${format(c.quality, 1)} (weight ${c.weight})`} style={{ opacity: 0.45 + 0.55 * c.weight / 3 }}><i style={{ height: c.quality * 0.26 + 'px' }} /></span>)}</div>
        <div className="av-cost">{r.p50 != null ? format(r.p50, 1) + ' s' : '—'}<small>{r.memory != null ? format(r.memory, 1) + ' GiB' : 'memory n/a'}</small></div>
        <AppLink className="av-link" href={`/errors?model=${encodeURIComponent(r.model.model_signature)}`}>Errors</AppLink>
      </div>)}</div>
      <p className="ins-footnote">Mini bars: score per weighted capability (fainter = lower weight). Scores are the published capability scores; weights only change how they are combined.</p>
    </section>}
    {result.excluded.length > 0 && <details className="ins-evidence"><summary>{result.excluded.length} configuration{result.excluded.length === 1 ? '' : 's'} excluded by your requirements</summary>{result.excluded.map(x => <p key={x.model.model_signature}><strong>{configurationShortLabel(x.model)}</strong> · {x.reason}</p>)}</details>}
  </div>;
}
