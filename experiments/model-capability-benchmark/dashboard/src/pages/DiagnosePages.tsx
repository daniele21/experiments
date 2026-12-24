import { useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowUpRight, Info, Lightbulb } from 'lucide-react';
import { useInsightScope } from '../InsightScope';
import { comparisonScopes } from '../data';
import { CATEGORIES, format, percent } from '../insights';
import { overallPaired, signed } from '../insightStats';
import { configurationPresentation, configurationShortLabel, familyPresentation } from '../modelPresentation';
import { budgetGroups, budgetSeries, failureMatrix, failureTotals, lengthSignal, FORMAT_KEYS, INFRA_KEYS, type BudgetPoint, type BudgetSeries } from '../diagnoseAnalysis';
import { capabilityLabel } from '../utils';
import { AppLink } from '../components/Shell';
import { navigate } from '../router';
import { ModelName } from '../components/ModelInfo';
import type { ComparisonScope, DecisionModelSummary } from '../types';
import './insights.css';
import './deepdive.css';

const CAT = Object.fromEntries(CATEGORIES.map(([k, n, c]) => [k, { name: n, color: c }])) as Record<string, { name: string; color: string }>;
const ADVANCED: Record<string, string> = { 'advanced-qa-abstention': 'Grounded QA & Abstention', 'advanced-structured-output': 'Structured Output', 'advanced-mathematical-reasoning': 'Math & Logic', 'advanced-intent-classification': 'Fine-grained Intent', 'advanced-oos-calibration': 'Near-domain OOS' };
const capLabel = (c: string) => ADVANCED[c] ?? capabilityLabel(c);
const color = (m: DecisionModelSummary) => familyPresentation(m.family, m.model_key).color;
const errorsHref = (m: DecisionModelSummary, cap?: string, category?: string) =>
  `/errors?model=${encodeURIComponent(m.model_signature)}${cap && cap !== 'all' ? '&cap=' + encodeURIComponent(cap) : ''}${category ? '&category=' + category : ''}`;
const compareHref = (a: DecisionModelSummary, b: DecisionModelSummary) => `/compare?modelA=${encodeURIComponent(a.model_signature)}&modelB=${encodeURIComponent(b.model_signature)}`;
const tok = (b: number) => `${b} tok`;

function Head({ title, description }: { title: string; description: string }) {
  return <header className="ins-head"><div><h1>{title}</h1><p>{description}</p></div></header>;
}
function Panel({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="ins-panel"><div className="ins-panel-head"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{actions}</div>{children}</section>;
}
function Empty({ children }: { children: ReactNode }) { return <div className="ins-empty"><Info size={20} /><div>{children}</div></div>; }

function FailureBar({ failures, n }: { failures: Record<string, number>; n: number }) {
  return <div className="ins-stacked dg-fail-bar">{CATEGORIES.filter(([k]) => k !== 'correct').map(([k, name, c]) => failures[k] ? <i key={k} style={{ width: failures[k] / n * 100 + '%', background: c }} title={`${name}: ${failures[k]}`} /> : null)}</div>;
}

/* ───────────────────────────── Reasoning budget ───────────────────────────── */

/** Quality vs budget: equidistant budgets (they double), optional CI band and reference line. */
function BudgetChart({ series, reference, refLabel, big, accent }: { series: BudgetSeries; reference: number | null; refLabel?: string; big?: boolean; accent: string }) {
  const W = big ? 1100 : 280, H = big ? 300 : 150, L = big ? 46 : 32, R = big ? 40 : 22, T = big ? 26 : 14, B = big ? 34 : 24;
  const pts = series.points.filter(p => p.quality != null);
  if (!pts.length) return <Empty>No scores recorded.</Empty>;
  const values = [...pts.flatMap(p => [p.quality!, p.low ?? p.quality!]), ...(reference != null ? [reference] : [])];
  const lo = Math.max(0, Math.floor((Math.min(...values) - 2) / 10) * 10), hi = 100;
  const x = (i: number) => L + (series.points.length === 1 ? 0.5 : i / (series.points.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const idx = (p: BudgetPoint) => series.points.indexOf(p);
  const band = pts.filter(p => p.low != null && p.high != null);
  const ticks = big ? [lo, (lo + hi) / 2, hi] : [lo, hi];
  return <svg className={'dg-chart' + (big ? ' big' : '')} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Quality by reasoning budget · ${series.cap === 'all' ? 'overall' : capLabel(series.cap)}`}>
    {ticks.map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="dg-grid" /><text x={L - 6} y={y(v) + 4} textAnchor="end" className="dg-tick">{format(v, 0)}</text></g>)}
    {series.points.map((p, i) => <text key={p.budget} x={x(i)} y={H - B + (big ? 20 : 15)} textAnchor="middle" className="dg-tick">{big ? tok(p.budget) : p.budget}</text>)}
    {band.length > 1 && <polygon className="dg-band" style={{ fill: accent }} points={[...band.map(p => `${x(idx(p))},${y(p.high!)}`), ...[...band].reverse().map(p => `${x(idx(p))},${y(p.low!)}`)].join(' ')} />}
    {reference != null && <g><line x1={L} x2={W - R} y1={y(reference)} y2={y(reference)} className="dg-ref" />{big && refLabel && <text x={W - R} y={y(reference) - 6} textAnchor="end" className="dg-ref-label">{refLabel} · {format(reference, 1)}</text>}</g>}
    <polyline fill="none" stroke={accent} strokeWidth={big ? 3 : 2.2} points={pts.map(p => `${x(idx(p))},${y(p.quality!)}`).join(' ')} />
    {series.points.map((p, i) => p.quality == null ? null : <g key={p.budget} className="dg-point" role="link" tabIndex={0} aria-label={`${tok(p.budget)}: quality ${format(p.quality, 1)}, open errors`}
      onClick={() => navigate(errorsHref(p.model, series.cap))} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(errorsHref(p.model, series.cap)); } }}>
      <title>{`${tok(p.budget)} · quality ${format(p.quality, 1)}${p.low != null ? ` (95% CI ${format(p.low, 0)}–${format(p.high, 0)})` : ''}${p.vsBest ? ` · ${signed(p.vsBest.delta, 1)} pp vs best${p.vsBest.significant ? '' : ', within noise'}` : ' · best'} · click to open its errors`}</title>
      {p === series.enough && <circle cx={x(i)} cy={y(p.quality)} r={big ? 11 : 8} className="dg-enough" />}
      <circle cx={x(i)} cy={y(p.quality)} r={big ? 6 : 4.5} fill={p === series.best ? accent : '#fff'} stroke={accent} strokeWidth={2.2} />
      {big && <text x={x(i)} y={y(p.quality) - 14} textAnchor="middle" className="dg-value">{format(p.quality, 1)}</text>}
    </g>)}
  </svg>;
}

function budgetVerdict(s: BudgetSeries): string {
  if (!s.best || !s.enough) return 'No scores';
  if (!s.sensitive) return 'Flat';
  if (s.enough === s.best) return `Needs ${tok(s.best.budget)}`;
  return `${tok(s.enough.budget)} is enough`;
}

export function BudgetPage() {
  const { scope, scopeId, setScopeId } = useInsightScope();
  const groups = useMemo(() => budgetGroups(scope), [scope]);
  const other = scopeId === 'core' ? 'advanced' : 'core';
  const otherHas = useMemo(() => budgetGroups(comparisonScopes[other]).length > 0, [other]);
  const [groupId, setGroupId] = useState<string | null>(null);
  const group = groups.find(g => g.source === groupId) ?? groups[0];
  const refs = useMemo(() => scope.decision.model_summaries.filter(m => !group?.models.includes(m)).sort((a, b) => (b.overall_quality_score ?? -1) - (a.overall_quality_score ?? -1)), [scope, group]);
  const [refId, setRefId] = useState<string>('auto');
  const ref = refId === 'none' ? null : refs.find(m => m.model_signature === refId) ?? refs[0] ?? null;
  const caps = Object.keys(scope.expected_cases);
  const overall = useMemo(() => group ? budgetSeries(scope, group.models, 'all') : null, [scope, group]);
  const perCap = useMemo(() => group ? caps.map(c => budgetSeries(scope, group.models, c)) : [], [scope, group, caps.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!group || !overall) return <div className="ins-page">
    <Head title="Reasoning Budget" description="How much thinking a model needs: quality, cost and failure modes as the reasoning budget grows, on exactly the same cases." />
    <Empty>No reasoning-budget sweep in the {scopeId === 'core' ? 'Core' : 'Advanced'} suite.{otherHas && <> <button className="ins-btn" onClick={() => setScopeId(other)}>Open the {other === 'core' ? 'Core' : 'Advanced'} suite</button></>}</Empty>
  </div>;
  const accent = color(group.models[0]);
  const source = configurationPresentation(group.models[0]).label.replace(/\s·\s*Budget.*$/, '');
  const first = overall.points[0], last = overall.points[overall.points.length - 1];
  const refScore = (cap: string) => !ref ? null : cap === 'all' ? ref.overall_quality_score ?? null : scope.decision.capability_summaries.find(c => c.model_signature === ref.model_signature && c.capability_id === cap)?.normalized_quality_score ?? null;
  const vsRef = ref && overall.best ? overallPaired(scope, ref.model_signature, overall.best.model.model_signature) : null;
  const truncated = overall.points.reduce((a, p) => a + (p.failures.truncated ?? 0), 0);
  const formatFails = overall.points.reduce((a, p) => a + FORMAT_KEYS.reduce((s, k) => s + (p.failures[k] ?? 0), 0), 0);
  const sensitive = perCap.filter(s => s.sensitive).sort((a, b) => (b.spread ?? 0) - (a.spread ?? 0));
  const flat = perCap.filter(s => !s.sensitive);
  const costRatio = first.tokensPerCase && overall.best?.tokensPerCase ? overall.best.tokensPerCase / first.tokensPerCase : null;
  const enoughCost = overall.enough?.tokensPerCase && overall.best?.tokensPerCase ? 1 - overall.enough.tokensPerCase / overall.best.tokensPerCase : null;
  const findings: ReactNode[] = [];
  if (sensitive.length) findings.push(<><b>{sensitive.map(s => capLabel(s.cap)).join(', ')}</b> {sensitive.length === 1 ? 'depends' : 'depend'} on the budget (up to {format(sensitive[0].spread, 0)} points between budgets).</>);
  if (flat.length) findings.push(<><b>{flat.map(s => capLabel(s.cap)).join(', ')}</b> {flat.length === 1 ? 'is' : 'are'} flat: the smallest budget is already within noise of the best.</>);
  findings.push(truncated === 0 && formatFails === 0
    ? <>No response was cut at the token limit or broke the output format: the budget caps the thinking phase, then the model answers. Smaller budgets fail by answering <b>wrong</b>, not by running out of space.</>
    : <>{truncated} truncated and {formatFails - truncated} invalid responses across the sweep. Open a budget’s errors to inspect them.</>);
  if (vsRef && ref && overall.best) findings.push(<>Best budget ({tok(overall.best.budget)}) vs <b>{configurationShortLabel(ref)}</b>: {signed(vsRef.delta, 1)} pp {vsRef.significant ? '(significant)' : '(within noise)'}.</>);
  return <div className="ins-page dg-page">
    <Head title="Reasoning Budget" description="How much thinking a model needs: quality, cost and failure modes as the reasoning budget grows, on exactly the same cases." />
    <div className="dd-controls">
      {groups.length > 1 && <label className="ins-select"><span>Model</span><select value={group.source} onChange={e => setGroupId(e.target.value)}>{groups.map(g => <option key={g.source} value={g.source}>{configurationPresentation(g.models[0]).label.replace(/\s·\s*Budget.*$/, '')}</option>)}</select></label>}
      <div className="dg-model"><small>Sweep</small><strong><i style={{ background: accent }} />{source}</strong><span>{group.models.map(m => tok(m.reasoning_budget!)).join(' · ')}</span></div>
      <label className="ins-select"><span>Reference line</span><select value={ref ? ref.model_signature : 'none'} onChange={e => setRefId(e.target.value)}><option value="none">None</option>{refs.map(m => <option key={m.model_signature} value={m.model_signature}>{configurationShortLabel(m)} · {format(m.overall_quality_score, 1)}</option>)}</select></label>
    </div>
    <section className="dg-tiles">
      <div><small>Enough budget</small><strong>{overall.enough ? tok(overall.enough.budget) : '—'}</strong><span>{overall.enough === overall.best ? 'every smaller budget is significantly worse' : `within noise of the best (${tok(overall.best!.budget)})${enoughCost != null ? ` · ${format(enoughCost * 100, 0)}% fewer tokens` : ''}`}</span></div>
      <div><small>Quality range</small><strong>{format(first.quality, 1)} → {format(last.quality, 1)}</strong><span>{tok(first.budget)} → {tok(last.budget)} · best {format(overall.best?.quality, 1)} at {tok(overall.best!.budget)}</span></div>
      <div><small>Cost of the best budget</small><strong>{costRatio ? format(costRatio, 1) + '×' : '—'}</strong><span>output tokens per case vs {tok(first.budget)}{overall.best?.secondsPerCorrect && first.secondsPerCorrect ? ` · ${format(overall.best.secondsPerCorrect, 0)} vs ${format(first.secondsPerCorrect, 0)} s per correct answer` : ''}</span></div>
      {ref && <div><small>vs reference</small><strong>{vsRef ? signed(vsRef.delta, 1) + ' pp' : '—'}</strong><span>best budget vs {configurationShortLabel(ref)}{vsRef ? vsRef.significant ? ' · significant' : ' · within noise' : ''}</span></div>}
    </section>
    <section className="dg-findings"><Lightbulb size={16} /><ul>{findings.map((f, i) => <li key={i}>{f}</li>)}</ul></section>
    <Panel title="Overall quality by budget" description="Official equal-weight score. Filled dot = best budget; ring = smallest budget not significantly worse than the best (paired test on the same cases). Click a point to open that budget’s errors.">
      <div className="ins-plot-viewport"><BudgetChart series={overall} reference={refScore('all')} refLabel={ref ? configurationShortLabel(ref) : undefined} big accent={accent} /></div>
    </Panel>
    <Panel title="By capability" description="Same sweep per capability, with the 95% confidence band. Dashed line = reference configuration. The verdict tells whether more budget actually pays off.">
      <div className="dg-multiples">{perCap.map(s => <div key={s.cap} className={'dg-multiple' + (s.sensitive ? ' sensitive' : '')}>
        <div className="dg-multiple-head"><AppLink href={'/by-dataset?cap=' + encodeURIComponent(s.cap)}>{capLabel(s.cap)}</AppLink><span className={s.sensitive ? 'dg-tag hot' : 'dg-tag'}>{budgetVerdict(s)}</span></div>
        <BudgetChart series={s} reference={refScore(s.cap)} accent={accent} />
        <div className="dg-multiple-foot">{s.points.map(p => <span key={p.budget}>{p.budget}: <b>{format(p.quality, 0)}</b></span>)}</div>
      </div>)}</div>
    </Panel>
    <Panel title="Budget by budget" description="Quality, paired difference from the best budget, how the remaining cases fail and what each budget costs.">
      <div className="ins-table-scroll"><table className="ins-table dg-table"><thead><tr><th>Budget</th><th>Quality</th><th>vs best</th><th>How it fails</th><th>Output tokens / case</th><th>Seconds / correct</th><th></th></tr></thead><tbody>
        {overall.points.map(p => { const fails = Object.values(p.failures).reduce((a, b) => a + b, 0); return <tr key={p.budget} className={p === overall.best ? 'selected' : ''}>
          <td><b>{tok(p.budget)}</b>{p === overall.enough && <small className="dg-enough-tag">enough</small>}</td>
          <td>{format(p.quality, 1)}</td>
          <td>{p.vsBest ? <><b className={p.vsBest.significant ? 'ins-warn' : 'ins-muted'}>{signed(p.vsBest.delta, 1)} pp</b><small>[{signed(p.vsBest.low, 1)}, {signed(p.vsBest.high, 1)}]{p.vsBest.significant ? '' : ' · within noise'}</small></> : <span className="ins-muted">best</span>}</td>
          <td>{p.n ? <div className="dg-fail-cell"><FailureBar failures={p.failures} n={p.n} /><small>{fails ? Object.entries(p.failures).map(([k, v]) => `${v} ${CAT[k]?.name.toLowerCase() ?? k}`).join(' · ') : 'no failures'}</small></div> : '—'}</td>
          <td>{format(p.tokensPerCase, 0)}</td>
          <td>{format(p.secondsPerCorrect, 1)}</td>
          <td className="dg-links"><AppLink href={errorsHref(p.model)}>Errors</AppLink>{overall.best && p !== overall.best && <AppLink href={compareHref(p.model, overall.best.model)}>Compare with best</AppLink>}</td>
        </tr>; })}
      </tbody></table></div>
      <p className="ins-footnote">Output tokens include the thinking trace and the answer; reasoning tokens are not reported separately by this runtime. Seconds per correct answer = summed inference time / correct cases.</p>
    </Panel>
  </div>;
}

/* ───────────────────────────── Failure modes ───────────────────────────── */

export function FailureModesPage() {
  const { scope } = useInsightScope();
  return <FailureModesView key={scope.scope} scope={scope} />;
}

function FailureModesView({ scope }: { scope: ComparisonScope }) {
  const models = useMemo(() => [...scope.decision.model_summaries].sort((a, b) => (b.overall_quality_score ?? -1) - (a.overall_quality_score ?? -1)), [scope]);
  const rows = useMemo(() => failureMatrix(scope, models), [scope, models]);
  const lengths = useMemo(() => lengthSignal(scope, models), [scope, models]);
  const totals = useMemo(() => failureTotals(rows), [rows]);
  const [focus, setFocus] = useState<string>('all');
  const caps = Object.keys(scope.expected_cases);
  if (!rows.length) return <div className="ins-page"><Head title="Failure Modes" description="How each configuration fails, per capability." /><Empty>Case-level diagnostics are required. Reproject saved runs to see failure categories.</Empty></div>;
  const count = (f: Record<string, number>) => focus === 'all' ? Object.values(f).reduce((a, b) => a + b, 0) : f[focus] ?? 0;
  const allFails = totals.reduce((a, t) => a + t.count, 0);
  const share = (keys: string[]) => allFails ? totals.filter(t => keys.includes(t.key)).reduce((a, t) => a + t.count, 0) / allFails : 0;
  const capRates = caps.map(c => { const cells = rows.flatMap(r => r.cells.filter(x => x.cap === c)); return { c, rate: cells.reduce((a, x) => a + x.total, 0) / Math.max(1, cells.reduce((a, x) => a + x.n, 0)) }; }).sort((a, b) => b.rate - a.rate);
  const formatLeader = [...rows].filter(r => r.formatShare).sort((a, b) => FORMAT_KEYS.reduce((s, k) => s + (b.byCategory[k] ?? 0), 0) - FORMAT_KEYS.reduce((s, k) => s + (a.byCategory[k] ?? 0), 0))[0];
  const findings: ReactNode[] = [
    <><b>{percent(share(['wrong_answer']))}</b> of all failures are wrong answers, <b>{percent(share(FORMAT_KEYS))}</b> format problems (invalid or truncated output) and <b>{percent(share(INFRA_KEYS))}</b> infrastructure errors (timeouts, technical).</>,
    <>Hardest capability: <b>{capLabel(capRates[0].c)}</b> ({percent(capRates[0].rate)} of cases failed on average); easiest: <b>{capLabel(capRates[capRates.length - 1].c)}</b> ({percent(capRates[capRates.length - 1].rate)}).</>,
  ];
  // Model-specific weakness: the cell furthest above its capability's median failure rate.
  const median = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b); return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2; };
  const medians = Object.fromEntries(caps.map(c => [c, median(rows.flatMap(r => r.cells.filter(x => x.cap === c).map(x => x.total / x.n)))]));
  const outlier = rows.flatMap(r => r.cells.map(x => ({ r, x, excess: x.total / x.n - medians[x.cap] }))).sort((a, b) => b.excess - a.excess)[0];
  if (outlier && outlier.excess >= 0.15) findings.push(<>Biggest model-specific weakness: <AppLink href={errorsHref(outlier.r.model, outlier.x.cap)}><b>{configurationShortLabel(outlier.r.model)}</b> on {capLabel(outlier.x.cap)}</AppLink> fails {percent(outlier.x.total / outlier.x.n)} of cases vs a median of {percent(medians[outlier.x.cap])}.</>);
  if (formatLeader) findings.push(<>Most format failures: <b>{configurationShortLabel(formatLeader.model)}</b> — {FORMAT_KEYS.reduce((s, k) => s + (formatLeader.byCategory[k] ?? 0), 0)} of its {formatLeader.total} failures. Format errors are often fixable with prompting or constrained decoding.</>);
  const max = Math.max(...rows.flatMap(r => r.cells.map(c => count(c.failures) / c.n)), 0.01);
  const heat = (rate: number) => focus === 'all' ? `rgba(215,104,95,${0.06 + 0.5 * rate / max})` : `color-mix(in srgb, ${CAT[focus]?.color ?? '#999'} ${Math.round(8 + 55 * rate / max)}%, white)`;
  return <div className="ins-page dg-page">
    <Head title="Failure Modes" description="How each configuration fails, per capability: wrong answers vs format problems vs infrastructure errors. Click any cell to open exactly those cases in Error Analysis." />
    <section className="dg-overview">
      <div className="dg-overview-bar"><small>All failures in this suite · {allFails.toLocaleString()} cases</small><div className="ins-stacked tall">{totals.map(t => <i key={t.key} style={{ width: t.share * 100 + '%', background: CAT[t.key]?.color }} title={`${CAT[t.key]?.name}: ${t.count}`} />)}</div></div>
      <div className="dd-cats dg-focus" role="group" aria-label="Focus on a failure category">
        <button className={focus === 'all' ? 'on' : ''} onClick={() => setFocus('all')}>All failures {allFails}</button>
        {totals.map(t => <button key={t.key} className={focus === t.key ? 'on' : ''} style={{ ['--c' as string]: CAT[t.key]?.color }} onClick={() => setFocus(focus === t.key ? 'all' : t.key)}><i />{CAT[t.key]?.name} {t.count} · {percent(t.share)}</button>)}
      </div>
    </section>
    <section className="dg-findings"><Lightbulb size={16} /><ul>{findings.map((f, i) => <li key={i}>{f}</li>)}</ul></section>
    <Panel title={focus === 'all' ? 'Failures by configuration and capability' : `${CAT[focus]?.name} by configuration and capability`} description="Failed cases out of the capability’s cases; darker = higher rate. The bar shows the mix of failure types. Sorted by overall quality.">
      <div className="ins-table-scroll"><table className="ins-table dg-matrix"><thead><tr><th>Configuration</th>{caps.map(c => <th key={c}>{capLabel(c)}<small>{scope.expected_cases[c]} cases</small></th>)}<th>Total</th><th title="Share of failures due to invalid or truncated output">Format share</th></tr></thead><tbody>
        {rows.map(r => <tr key={r.model.model_signature}>
          <td><ModelName m={r.model} short={configurationShortLabel(r.model)} /><small>quality {format(r.model.overall_quality_score, 1)}</small></td>
          {caps.map(c => { const cell = r.cells.find(x => x.cap === c); if (!cell) return <td key={c} className="ins-muted">—</td>; const k = count(cell.failures);
            if (!k) return <td key={c} className="dg-cell dg-zero"><span><b>0</b><small>/{cell.n}</small></span></td>;
            return <td key={c} className="dg-cell" style={{ background: heat(k / cell.n) }}>
              <AppLink href={errorsHref(r.model, c, focus === 'all' ? undefined : focus)} title={`${configurationShortLabel(r.model)} · ${capLabel(c)}: ${Object.entries(cell.failures).map(([key, v]) => `${v} ${CAT[key]?.name.toLowerCase()}`).join(', ') || 'no failures'}`}>
                <b>{k}</b><small>/{cell.n}</small>{focus === 'all' && cell.total > 0 && <FailureBar failures={cell.failures} n={cell.total} />}
              </AppLink></td>; })}
          <td className="dg-cell"><AppLink href={errorsHref(r.model, undefined, focus === 'all' ? undefined : focus)}><b>{focus === 'all' ? r.total : r.byCategory[focus] ?? 0}</b><small>/{r.n}</small></AppLink></td>
          <td>{r.formatShare == null ? '—' : <span className={r.formatShare >= 0.25 ? 'ins-warn' : r.formatShare === 0 ? 'ins-muted' : ''}>{percent(r.formatShare)}</span>}</td>
        </tr>)}
      </tbody></table></div>
      <div className="ins-legend">{CATEGORIES.filter(([k]) => k !== 'correct').map(([k, n, c]) => <span key={k}><i style={{ background: c }} />{n}</span>)}</div>
      <p className="ins-footnote">Categories are mutually exclusive and come from recorded evaluation validity and typed inference errors. <AlertTriangle size={11} /> Diagnostic accuracy counts every invalid response as a failure; it is not the official score. <AppLink href="/reliability">Reliability & Efficiency <ArrowUpRight size={11} /></AppLink></p>
    </Panel>
    {lengths.length > 0 && <LengthPanel scope={scope} rows={lengths} />}
  </div>;
}

function LengthPanel({ scope, rows }: { scope: ComparisonScope; rows: ReturnType<typeof lengthSignal> }) {
  const caps = Object.keys(scope.expected_cases).filter(c => rows.some(r => r.cells.some(x => x.cap === c)));
  const cells = rows.flatMap(r => r.cells.map(c => ({ r, c })));
  const longer = cells.filter(x => x.c.ratio >= 1.3), shorter = cells.filter(x => x.c.ratio <= 1 / 1.3);
  const worst = [...cells].sort((a, b) => b.c.ratio - a.c.ratio)[0];
  const tone = (ratio: number) => ratio >= 1.3 ? `rgba(192,96,58,${Math.min(0.55, 0.12 + (ratio - 1.3) * 0.15)})` : ratio <= 1 / 1.3 ? `rgba(55,118,160,${Math.min(0.5, 0.12 + (1 / ratio - 1.3) * 0.15)})` : undefined;
  return <Panel title="Do wrong answers run longer?" description="Median output tokens of wrong answers ÷ correct answers, per capability (≥ 5 of each). Above 1 (warm): wrong answers are longer — overthinking or looping, so output length is a warning signal. Below 1 (cool): wrong answers are shorter — the model stops thinking too early.">
    <section className="dg-findings"><Lightbulb size={16} /><ul>
      <li>In <b>{longer.length}</b> of {cells.length} configuration × capability pairs wrong answers are at least 1.3× longer than correct ones{shorter.length ? <>; in <b>{shorter.length}</b> they are clearly shorter</> : ''}.</li>
      {worst && worst.c.ratio >= 1.3 && <li>Strongest signal: <AppLink href={errorsHref(worst.r.model, worst.c.cap, 'wrong_answer')}><b>{configurationShortLabel(worst.r.model)}</b> on {capLabel(worst.c.cap)}</AppLink> — wrong answers use a median of {format(worst.c.medianWrong, 0)} tokens vs {format(worst.c.medianCorrect, 0)} when correct ({format(worst.c.ratio, 1)}×). A length cap or early stop could save time without losing correct answers.</li>}
    </ul></section>
    <div className="ins-table-scroll"><table className="ins-table dg-matrix"><thead><tr><th>Configuration</th>{caps.map(c => <th key={c}>{capLabel(c)}</th>)}<th>Overall</th></tr></thead><tbody>
      {rows.map(r => <tr key={r.model.model_signature}><td><ModelName m={r.model} short={configurationShortLabel(r.model)} /></td>
        {caps.map(c => { const x = r.cells.find(y => y.cap === c); return x ? <td key={c} className="dg-cell" style={{ background: tone(x.ratio) }}><AppLink href={errorsHref(r.model, c, 'wrong_answer')} title={`Wrong: median ${format(x.medianWrong, 0)} tokens (${x.wrong}) · correct: ${format(x.medianCorrect, 0)} tokens (${x.correct})`}><b>{format(x.ratio, 2)}×</b><small>{format(x.medianWrong, 0)} vs {format(x.medianCorrect, 0)}</small></AppLink></td> : <td key={c} className="ins-muted">—</td>; })}
        <td className="dg-cell" style={{ background: r.ratio != null ? tone(r.ratio) : undefined }}><span className="dg-plain"><b>{format(r.ratio, 2)}×</b></span></td></tr>)}
    </tbody></table></div>
    <p className="ins-footnote">— = fewer than 5 wrong or correct answers with a recorded token count. Overall = geometric mean across capabilities. Token counts include any thinking trace; tokenizers differ across families, so compare ratios, not raw counts.</p>
  </Panel>;
}
