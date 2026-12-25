import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpRight, Info } from 'lucide-react';
import { useInsightScope, useScopeFromQuery } from '../InsightScope';
import { CATEGORIES, capSummary, diagnosticSummary, finite, format, percent } from '../insights';
import { overallPaired } from '../insightStats';
import { configurationShortLabel, familyPresentation } from '../modelPresentation';
import { getDatasetGuide } from '../datasetGuideData';
import { capabilityLabel } from '../utils';
import { AppLink } from '../components/Shell';
import { ModelName } from '../components/ModelInfo';
import { useCaseIndex, useManyModelEvidence, pretty } from '../caseEvidence';
import type { ComparisonScope, DecisionModelSummary } from '../types';
import './insights.css';
import './deepdive.css';

const color = (m: DecisionModelSummary) => familyPresentation(m.family, m.model_key).color;
const short = (m: DecisionModelSummary) => configurationShortLabel(m);
/** Narrow columns: keep the distinguishing budget visible instead of truncating it. */
const tiny = (m: DecisionModelSummary) => { const s = short(m); const b = s.match(/^(.*) · Budget (\d+)$/); return b ? `${b[1]} · ${b[2]} tok` : s; };
const capLabel = (c: string) => c.startsWith('advanced-v2-') ? capabilityLabel(c) : capabilityLabel(c.replace(/^advanced-/, '')) + (c.startsWith('advanced-') ? ' (adv.)' : '');
const LOWER_IS_BETTER = new Set(['hallucinated_fields', 'brier_correctness_component']);
const errorsHref = (m: DecisionModelSummary, cap: string) => `/errors?model=${encodeURIComponent(m.model_signature)}&cap=${encodeURIComponent(cap)}`;

function Panel({ title, description, children, actions }: { title: string; description?: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return <section className="ins-panel"><div className="ins-panel-head"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{actions}</div>{children}</section>;
}

/** Ranked score with 95% CI whiskers; ring = statistically tied with the best on this capability. */
function ScoreChart({ scope, cap, models }: { scope: ComparisonScope; cap: string; models: DecisionModelSummary[] }) {
  const rows = models.map(m => {
    const s = capSummary(scope, m.model_signature, cap);
    const b = scope.binary_evidence.find(e => e.model_signature === m.model_signature && e.capability_id === cap);
    return { m, score: s?.normalized_quality_score ?? null, ci: b?.metric_matches_primary && b.ci95 ? [b.ci95[0] * 100, b.ci95[1] * 100] as [number, number] : null };
  }).filter(r => finite(r.score)).sort((a, b) => b.score! - a.score!);
  const best = rows[0];
  const key = rows.map(r => r.m.model_signature).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tie = useMemo(() => new Map(best ? rows.map(r => [r.m.model_signature, r === best ? null : overallPaired(scope, best.m.model_signature, r.m.model_signature, cap)]) : []), [scope, cap, key]);
  if (!rows.length) return <div className="ins-empty">No scores for this capability.</div>;
  const lo = Math.max(0, Math.floor(Math.min(...rows.map(r => r.ci?.[0] ?? r.score!)) / 10) * 10), hi = 100;
  const x = (v: number) => (v - lo) / (hi - lo) * 100;
  return <div className="dr-dots">
    <div className="dr-axis"><span />{[lo, (lo + hi) / 2, hi].map(v => <i key={v} style={{ left: x(v) + '%' }}>{format(v, 0)}</i>)}</div>
    {rows.map(r => { const t = tie.get(r.m.model_signature); const tied = r === best || (t && !t.significant); return <div key={r.m.model_signature} className="dr-dot-row">
      <ModelName m={r.m} short={short(r.m)} />
      <AppLink className="dr-track" href={errorsHref(r.m, cap)}>
        {[lo, (lo + hi) / 2, hi].map(v => <i key={v} className="dr-grid" style={{ left: x(v) + '%' }} />)}
        {r.ci && <span className="dr-ci" style={{ left: x(r.ci[0]) + '%', width: x(r.ci[1]) - x(r.ci[0]) + '%', background: color(r.m) }} />}
        <span className={'dr-dot' + (tied ? ' tied' : '')} style={{ left: x(r.score!) + '%', background: color(r.m) }} title={`${format(r.score, 1)}${r.ci ? ` · 95% CI ${format(r.ci[0], 1)}–${format(r.ci[1], 1)}` : ''}${t ? ` · ${t.delta.toFixed(1)} pp vs best${t.significant ? '' : ' (tied)'}` : ''} · click to analyse errors`} />
      </AppLink>
      <b>{format(r.score, 1)}</b>
    </div>; })}
    <p className="ins-footnote">Dot = score; bar = 95% confidence interval of the accuracy; gold ring = not significantly different from the best on this capability (paired test on the same cases). Click a row to open its errors.</p>
  </div>;
}

type Dim = 'difficulty' | 'case_family' | 'challenge_type' | 'dataset_id';
const DIM_LABEL: Record<Dim, string> = { difficulty: 'Difficulty', case_family: 'Case family', challenge_type: 'Challenge type', dataset_id: 'Dataset' };
function Breakdown({ scope, cap, models }: { scope: ComparisonScope; cap: string; models: DecisionModelSummary[] }) {
  const cells = (scope.diagnostics?.cells ?? []).filter(c => c.capability_id === cap);
  const dims = (Object.keys(DIM_LABEL) as Dim[]).filter(d => new Set(cells.flatMap(c => Object.values(c.cases).map(x => x[d] ?? 'unclassified'))).size > 1);
  const [requested, setDim] = useState<Dim>('difficulty');
  const dim = dims.includes(requested) ? requested : dims[0];
  if (!dim) return <div className="ins-empty">All cases of this capability share the same difficulty, family and dataset — no breakdown available.</div>;
  const ORDER = ['easy', 'medium', 'hard', 'challenge'];
  const slices = Array.from(new Set(cells.flatMap(c => Object.values(c.cases).map(x => String(x[dim] ?? 'unclassified'))))).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  const n = Object.fromEntries(slices.map(s => [s, Object.values(cells[0]?.cases ?? {}).filter(x => String(x[dim] ?? 'unclassified') === s).length]));
  const value = (m: DecisionModelSummary, s: string) => { const c = cells.find(x => x.model_signature === m.model_signature); if (!c) return null; const xs = Object.values(c.cases).filter(x => String(x[dim] ?? 'unclassified') === s); return xs.length ? xs.reduce((a, x) => a + x.correct, 0) / xs.length : null; };
  const avg = Object.fromEntries(slices.map(s => { const vs = models.map(m => value(m, s)).filter(finite); return [s, vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null]; }));
  return <>
    <div className="ins-segment" role="group" aria-label="Breakdown dimension">{dims.map(d => <button key={d} aria-pressed={dim === d} onClick={() => setDim(d)}>{DIM_LABEL[d]}</button>)}</div>
    <div className="ins-table-scroll"><table className="ins-table dr-heat"><thead><tr><th>Configuration</th>{slices.map(s => <th key={s}>{s.replaceAll('_', ' ')}<small>n={n[s]}{n[s] < 10 ? ' · noisy' : ''}</small></th>)}</tr></thead>
      <tbody>
        <tr className="dr-avg"><td>Average of all configurations</td>{slices.map(s => <td key={s}>{percent(avg[s])}</td>)}</tr>
        {models.map(m => <tr key={m.model_signature}><td><ModelName m={m} short={short(m)} /></td>{slices.map(s => { const v = value(m, s); return <td key={s} style={{ background: finite(v) ? `hsl(${Math.round(v * 140)} 55% ${92 - v * 22}%)` : undefined }} title={finite(v) && finite(avg[s]) ? `${(v * 100 - avg[s]! * 100).toFixed(1)} pp vs average` : undefined}>{percent(v)}</td>; })}</tr>)}
      </tbody></table></div>
    <p className="ins-footnote">Diagnostic accuracy per slice (invalid responses count as wrong). Red → green = 0 → 100%. Slices with n &lt; 10 are noisy.</p>
  </>;
}

function SecondaryMetrics({ scope, cap, models }: { scope: ComparisonScope; cap: string; models: DecisionModelSummary[] }) {
  const sums = models.map(m => ({ m, s: diagnosticSummary(scope, m.model_signature, cap) })).filter(r => r.s?.secondary_metrics && Object.keys(r.s.secondary_metrics).length);
  const primary = scope.binary_evidence.find(e => e.capability_id === cap)?.metric;
  const names = Array.from(new Set(sums.flatMap(r => Object.keys(r.s!.secondary_metrics!)))).filter(k => k !== 'confidence' && k !== primary);
  if (!names.length) return null;
  return <div className="dr-multiples">{names.map(name => {
    const lower = LOWER_IS_BETTER.has(name);
    const rows = sums.map(r => ({ m: r.m, v: r.s!.secondary_metrics![name]?.mean, n: r.s!.secondary_metrics![name]?.n })).filter(r => finite(r.v)).sort((a, b) => lower ? a.v! - b.v! : b.v! - a.v!);
    const max = Math.max(1, ...rows.map(r => r.v!));
    return <div key={name} className="dr-multiple"><h4>{name.replaceAll('_', ' ')}<small>{lower ? 'lower is better' : 'higher is better'}</small></h4>
      {rows.map(r => <div key={r.m.model_signature} className="dr-bar"><span title={short(r.m)}>{tiny(r.m)}</span><div><i style={{ width: r.v! / max * 100 + '%', background: color(r.m) }} /></div><b>{format(r.v, max > 1 ? 2 : 3)}</b></div>)}
    </div>;
  })}</div>;
}

function RiskCoverage({ scope, cap, models }: { scope: ComparisonScope; cap: string; models: DecisionModelSummary[] }) {
  const rows = models.slice(0, 6).map(m => ({ m, rc: diagnosticSummary(scope, m.model_signature, cap)?.risk_coverage ?? [] })).filter(r => r.rc.some(p => p.risk != null));
  if (!rows.length) return null;
  const px = (c: number) => 50 + c * 780, py = (r: number) => 220 - Math.min(r, 0.5) / 0.5 * 190;
  return <div className="ins-plot-viewport"><svg className="ins-plot" viewBox="0 0 860 268" role="img" aria-label="Risk versus coverage as confidence threshold rises">
    {[0, .1, .2, .3, .4, .5].map(r => <g key={r}><line x1="50" x2="830" y1={py(r)} y2={py(r)} stroke="#e5ebee" /><text x="42" y={py(r) + 4} textAnchor="end" fontSize="11" fill="#6a7c87">{Math.round(r * 100)}%</text></g>)}
    {[0, .25, .5, .75, 1].map(c => <text key={c} x={px(c)} y="242" textAnchor="middle" fontSize="11" fill="#6a7c87">{Math.round(c * 100)}%</text>)}
    <text x="440" y="259" textAnchor="middle" fontSize="11" fill="#526578">Coverage (share of cases answered at or above the confidence threshold) →</text>
    {rows.map(r => <g key={r.m.model_signature}><polyline fill="none" stroke={color(r.m)} strokeWidth="2.2" points={r.rc.filter(p => p.risk != null).map(p => `${px(p.coverage)},${py(p.risk!)}`).join(' ')} />
      {r.rc.filter(p => p.risk != null).map(p => <circle key={p.threshold} cx={px(p.coverage)} cy={py(p.risk!)} r="3.5" fill={color(r.m)}><title>{short(r.m)} · confidence ≥ {p.threshold} · coverage {percent(p.coverage)} · risk {percent(p.risk)}</title></circle>)}</g>)}
  </svg><div className="ins-legend">{rows.map(r => <span key={r.m.model_signature}><i style={{ background: color(r.m) }} />{short(r.m)}</span>)}</div>
    <p className="ins-footnote">Each line moves right-to-left as the confidence threshold rises. A well-calibrated model lowers its error rate (risk) when it only answers confident cases. Flat lines mean confidence does not separate right from wrong.</p></div>;
}

function AccuracyVsTokens({ scope, cap, models }: { scope: ComparisonScope; cap: string; models: DecisionModelSummary[] }) {
  const pts = models.map(m => { const d = diagnosticSummary(scope, m.model_signature, cap); return d && d.output_tokens_total != null ? { m, x: d.output_tokens_total / d.n, y: d.correct / d.n } : null; }).filter((p): p is { m: DecisionModelSummary; x: number; y: number } => !!p);
  if (pts.length < 2) return null;
  const maxX = Math.max(...pts.map(p => p.x)) * 1.1, minY = Math.max(0, Math.floor(Math.min(...pts.map(p => p.y)) * 10) / 10 - 0.05);
  const px = (v: number) => 55 + v / maxX * 770, py = (v: number) => 215 - (v - minY) / (1 - minY) * 190;
  return <div className="ins-plot-viewport"><svg className="ins-plot" viewBox="0 0 860 255" role="img" aria-label="Accuracy versus output tokens">
    {[minY, (minY + 1) / 2, 1].map(v => <g key={v}><line x1="55" x2="825" y1={py(v)} y2={py(v)} stroke="#e5ebee" /><text x="47" y={py(v) + 4} textAnchor="end" fontSize="11" fill="#6a7c87">{Math.round(v * 100)}%</text></g>)}
    {[0, .25, .5, .75, 1].map(f => <text key={f} x={px(maxX * f)} y="236" textAnchor="middle" fontSize="11" fill="#6a7c87">{format(maxX * f, 0)}</text>)}
    <text x="440" y="252" textAnchor="middle" fontSize="11" fill="#526578">Mean output tokens per case (includes reasoning when counted) →</text>
    {pts.map(p => <g key={p.m.model_signature}><circle cx={px(p.x)} cy={py(p.y)} r="7" fill={color(p.m)} stroke="#fff" strokeWidth="1.5"><title>{short(p.m)} · {percent(p.y)} · {format(p.x, 0)} tokens</title></circle><text x={px(p.x) + 10} y={py(p.y) + 4} fontSize="10.5" fill="#365561">{short(p.m)}</text></g>)}
  </svg><p className="ins-footnote">Does spending more tokens (thinking longer) buy accuracy on this task? Points up-and-left are the most token-efficient.</p></div>;
}

function Confusions({ cap, models }: { cap: string; models: DecisionModelSummary[] }) {
  const index = useCaseIndex();
  const evidence = useManyModelEvidence(index.status === 'ready' ? models.map(m => m.model_signature) : []);
  const pairs = useMemo(() => {
    const counts = new Map<string, { expected: string; predicted: string; models: Set<string>; cases: Set<string> }>();
    for (const m of models) {
      const cases = evidence[m.model_signature]?.capabilities[cap]?.cases ?? {};
      for (const [key, c] of Object.entries(cases)) {
        if (c.metrics.some(x => x.primary && x.value === 1)) continue;
        const exp = pretty(c.expected), pred = c.prediction == null ? '(no answer)' : pretty(c.prediction);
        if (exp === pred) continue;
        const id = exp + '→' + pred;
        const entry = counts.get(id) ?? { expected: exp, predicted: pred, models: new Set(), cases: new Set() };
        entry.models.add(m.model_signature); entry.cases.add(key); counts.set(id, entry);
      }
    }
    return [...counts.values()].sort((a, b) => b.models.size * 10 + b.cases.size - (a.models.size * 10 + a.cases.size)).slice(0, 15);
  }, [evidence, models, cap]);
  if (index.status === 'missing') return <div className="ins-note warn"><AlertTriangle size={15} /><span>{index.reason}</span></div>;
  if (!pairs.length) return <div className="ins-empty">Loading confusions…</div>;
  const max = Math.max(...pairs.map(p => p.models.size));
  return <div className="ins-table-scroll"><table className="ins-table dr-conf"><thead><tr><th>Expected label</th><th>Predicted instead</th><th>Configurations making it</th><th>Cases</th></tr></thead><tbody>
    {pairs.map(p => <tr key={p.expected + p.predicted}><td><code>{p.expected}</code></td><td><code className="bad">{p.predicted}</code></td><td><div className="ins-minibar"><i style={{ width: p.models.size / max * 100 + '%', background: '#c0603a' }} /><span>{p.models.size} / {models.length}</span></div></td><td>{p.cases.size}</td></tr>)}
  </tbody></table><p className="ins-footnote">Most frequent expected → predicted label swaps across all configurations. Swaps made by most configurations usually point at ambiguous labels or ground-truth issues rather than model weaknesses.</p></div>;
}

function FailureModes({ scope, cap, models }: { scope: ComparisonScope; cap: string; models: DecisionModelSummary[] }) {
  const rows = models.map(m => ({ m, d: diagnosticSummary(scope, m.model_signature, cap) })).filter(r => r.d);
  if (!rows.length) return null;
  return <><div className="ins-legend">{CATEGORIES.map(([k, n, c]) => <span key={k}><i style={{ background: c }} />{n}</span>)}</div>
    <div className="ins-bar-list">{rows.map(r => <AppLink key={r.m.model_signature} href={errorsHref(r.m, cap)} className="dr-fail-row"><div className="ins-bar-label"><span>{short(r.m)}</span><strong>{r.d!.correct}/{r.d!.n}</strong></div><div className="ins-stacked">{CATEGORIES.map(([k, n, c]) => <i key={k} style={{ width: (r.d!.error_counts[k] ?? 0) / r.d!.n * 100 + '%', background: c }} title={`${n}: ${r.d!.error_counts[k] ?? 0}`} />)}</div></AppLink>)}</div></>;
}

export function DatasetResultsPage() {
  const { ready, scopeId } = useScopeFromQuery();
  return ready ? <DatasetResultsView key={scopeId} /> : null;
}

function DatasetResultsView() {
  const { scope } = useInsightScope();
  const caps = Object.keys(scope.expected_cases);
  const q = new URLSearchParams(location.search || location.hash.split('?')[1] || '');
  const [requested, setCap] = useState(q.get('cap') ?? caps[0] ?? '');
  const cap = caps.includes(requested) ? requested : caps[0];
  const models = useMemo(() => [...scope.decision.model_summaries].sort((a, b) => (capSummary(scope, b.model_signature, cap)?.normalized_quality_score ?? -1) - (capSummary(scope, a.model_signature, cap)?.normalized_quality_score ?? -1)), [scope, cap]);
  if (!cap) return <div className="ins-page"><div className="ins-empty">No capabilities in this suite.</div></div>;
  const datasetIds = Array.from(new Set((scope.diagnostics?.cells ?? []).filter(c => c.capability_id === cap).flatMap(c => Object.keys(c.cases).map(k => k.split(':')[0]))));
  const guides = datasetIds.map(id => getDatasetGuide(id)).filter((g): g is NonNullable<typeof g> => !!g);
  const metric = scope.binary_evidence.find(e => e.capability_id === cap)?.metric;
  const isIntent = /intent/.test(cap), isOos = /oos/.test(cap), isMath = /math/.test(cap);
  const hasSecondary = models.some(m => Object.keys(diagnosticSummary(scope, m.model_signature, cap)?.secondary_metrics ?? {}).filter(k => k !== 'confidence' && k !== metric).length);
  return <div className="ins-page">
    <header className="ins-head"><div><h1>Results by dataset</h1><p>Each benchmark dataset with the charts that make sense for it: ranking with confidence intervals, where models break down, task-specific metrics and failure modes.</p></div></header>
    <div className="dr-tabs" role="tablist">{caps.map(c => { const n = scope.expected_cases[c]; const top = [...scope.decision.model_summaries].sort((a, b) => (capSummary(scope, b.model_signature, c)?.normalized_quality_score ?? -1) - (capSummary(scope, a.model_signature, c)?.normalized_quality_score ?? -1))[0];
      return <button key={c} role="tab" aria-selected={c === cap} onClick={() => setCap(c)}><strong>{capLabel(c)}</strong><small>{n} cases · best {format(top ? capSummary(scope, top.model_signature, c)?.normalized_quality_score : null, 1)}</small></button>; })}</div>
    <section className="dr-about">
      {guides.length ? guides.map(g => <div key={g.id}><h2>{g.name}<span>{g.origin === 'public' ? 'public dataset' : 'repository-authored'}</span></h2><p>{g.purpose} <b>Measures:</b> {g.measures}</p>
        <div className="dr-example"><span>Example</span><code>{g.example.input}</code><span>→</span><code>{g.example.output}</code></div>
        <p className="dr-caution"><Info size={13} /> {g.caution}</p></div>)
        : <div><h2>{capLabel(cap)}</h2><p>{datasetIds.join(', ')}</p></div>}
      <dl><div><dt>Cases</dt><dd>{scope.expected_cases[cap]}</dd></div><div><dt>Primary metric</dt><dd>{metric?.replaceAll('_', ' ') ?? '—'}</dd></div><div><dt>Configurations</dt><dd>{models.length}</dd></div>
        <div><dt>Deep dive</dt><dd><AppLink href={'/datasets/' + encodeURIComponent(datasetIds[0] ?? '')}>Dataset guide <ArrowUpRight size={12} /></AppLink></dd></div></dl>
    </section>
    <Panel title="Ranking on this dataset" description="Score with 95% confidence interval. Overlapping intervals usually mean the difference is not reliable.">
      <ScoreChart scope={scope} cap={cap} models={models} />
    </Panel>
    <Panel title="Where configurations break down" description="Accuracy by slice of the dataset, compared with the average of all configurations.">
      <Breakdown scope={scope} cap={cap} models={models} />
    </Panel>
    {isIntent && <Panel title="Most frequent confusions" description="Which labels get mistaken for which — aggregated over every configuration's wrong answers (local case evidence).">
      <Confusions cap={cap} models={models} />
    </Panel>}
    {isOos && <Panel title="Confidence vs. error (selective risk)" description="Top 6 configurations: does the reported confidence help reject wrong answers?">
      <RiskCoverage scope={scope} cap={cap} models={models} />
    </Panel>}
    {isMath && <Panel title="Accuracy vs. tokens spent" description="Effect of longer generations / reasoning on this dataset.">
      <AccuracyVsTokens scope={scope} cap={cap} models={models} />
    </Panel>}
    {hasSecondary && <Panel title="Task-specific metrics" description="Secondary evaluator metrics for this task: they explain why the primary score moves (e.g. valid schema but wrong fields).">
      <SecondaryMetrics scope={scope} cap={cap} models={models} />
    </Panel>}
    <Panel title="Failure modes" description="How each configuration fails on this dataset. Click a row to open its errors.">
      <FailureModes scope={scope} cap={cap} models={models} />
    </Panel>
  </div>;
}
