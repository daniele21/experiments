import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowDownToLine, Info, Lightbulb, NotebookPen, Search, Users } from 'lucide-react';
import { useInsightScope, useScopeFromQuery } from '../InsightScope';
import { CATEGORIES, finite, format, percent } from '../insights';
import { configurationPresentation, configurationShortLabel } from '../modelPresentation';
import { capabilityLabel } from '../utils';
import { AppLink } from '../components/Shell';
import { ModelName } from '../components/ModelInfo';
import { failureHint, fieldDiff, pretty, useCaseIndex, useManyModelEvidence, useModelEvidence, type CaseEvidence } from '../caseEvidence';
import { NOTE_TAGS, noteKey, notesCsv, saveNote, useCaseNotes, type CaseNote } from '../caseNotes';
import type { ComparisonScope, DecisionModelSummary, DiagnosticCase } from '../types';
import './insights.css';
import './deepdive.css';

const CAT = Object.fromEntries(CATEGORIES.map(([k, n, c]) => [k, { name: n, color: c }])) as Record<string, { name: string; color: string }>;
const short = (m: DecisionModelSummary) => configurationShortLabel(m);
const capLabel = (c: string) => c.startsWith('advanced-v2-') ? capabilityLabel(c) : capabilityLabel(c.replace(/^advanced-/, '')) + (c.startsWith('advanced-') ? ' (adv.)' : '');
const params = () => new URLSearchParams(location.search || location.hash.split('?')[1] || '');

export function Badge({ category }: { category: string }) {
  const c = CAT[category] ?? { name: category, color: '#8a99a3' };
  return <span className="dd-badge" style={{ ['--c' as string]: c.color }}>{c.name}</span>;
}

interface Row { key: string; cap: string; d: DiagnosticCase; othersFailed: number; others: number }

function useRows(scope: ComparisonScope, sig: string, cap: string): Row[] {
  return useMemo(() => {
    const cells = scope.diagnostics?.cells ?? [];
    const mine = cells.filter(c => c.model_signature === sig && (cap === 'all' || c.capability_id === cap));
    const rows: Row[] = [];
    for (const cell of mine) {
      const peers = cells.filter(c => c.capability_id === cell.capability_id && c.model_signature !== sig);
      for (const [key, d] of Object.entries(cell.cases)) {
        if (d.correct) continue;
        const othersFailed = peers.filter(p => p.cases[key] && !p.cases[key].correct).length;
        rows.push({ key, cap: cell.capability_id, d, othersFailed, others: peers.filter(p => p.cases[key]).length });
      }
    }
    return rows;
  }, [scope, sig, cap]);
}

function Block({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return <div className="dd-block"><div className="dd-block-head"><h4>{title}</h4>{actions}</div>{children}</div>;
}

function InputView({ value }: { value: unknown }) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return <div className="dd-fields">{Object.entries(value as Record<string, unknown>).map(([k, v]) => <div key={k}><span>{k}</span><pre>{pretty(v)}</pre></div>)}</div>;
  }
  return <pre className="dd-pre">{pretty(value)}</pre>;
}

function ExpectedVsPredicted({ c }: { c: CaseEvidence }) {
  const diff = fieldDiff(c.expected, c.prediction);
  if (diff) return <table className="dd-diff"><thead><tr><th>Field</th><th>Expected</th><th>Predicted</th></tr></thead><tbody>
    {diff.map(r => <tr key={r.field} className={r.match ? '' : 'bad'}><td>{r.field}</td><td><code>{pretty(r.expected)}</code></td><td><code>{r.prediction === undefined ? '(missing)' : pretty(r.prediction)}</code></td></tr>)}
  </tbody></table>;
  return <div className="dd-versus"><div><span>Expected</span><pre>{pretty(c.expected)}</pre></div><div className="bad"><span>Predicted</span><pre>{c.prediction == null ? '(no parsable prediction)' : pretty(c.prediction)}</pre></div></div>;
}

const TAG = Object.fromEntries(NOTE_TAGS.map(([k, n, c]) => [k, { name: n, color: c }])) as Record<string, { name: string; color: string }>;
function Review({ sig, cap, caseKey, note }: { sig: string; cap: string; caseKey: string; note?: CaseNote }) {
  const [text, setText] = useState(note?.text ?? '');
  return <div className="dd-review">
    <div className="dd-review-head"><NotebookPen size={14} /><b>Your review</b><small>Saved in this browser only</small></div>
    <div className="dd-review-tags" role="group" aria-label="Review verdict">{NOTE_TAGS.map(([k, n, c]) => <button key={k} aria-pressed={note?.tag === k} style={{ ['--c' as string]: c }} onClick={() => saveNote(sig, cap, caseKey, { tag: note?.tag === k ? null : k, text })}><i />{n}</button>)}</div>
    <textarea aria-label="Review note" placeholder="Why did it fail? What should change (prompt, evaluator, dataset)?" value={text} rows={2}
      onChange={e => setText(e.target.value)} onBlur={() => { if (text !== (note?.text ?? '')) saveNote(sig, cap, caseKey, { text }); }} />
  </div>;
}

function CaseDetail({ scope, sig, row, models, prompts, note }: { scope: ComparisonScope; sig: string; row: Row; models: DecisionModelSummary[]; prompts: Record<string, string>; note?: CaseNote }) {
  const ev = useModelEvidence(sig);
  const [compare, setCompare] = useState(false);
  const c = ev.status === 'ready' ? ev.data.capabilities[row.cap]?.cases[row.key] : undefined;
  const peers = models.filter(m => (scope.diagnostics?.cells ?? []).some(x => x.model_signature === m.model_signature && x.capability_id === row.cap && x.cases[row.key]));
  const many = useManyModelEvidence(compare ? peers.map(m => m.model_signature) : []);
  const hint = c ? failureHint(c) : null;
  const d = row.d;
  return <article className="dd-detail" aria-live="polite">
    <header>
      <div><code className="dd-case-id">{row.key}</code>
        <p>{capLabel(row.cap)} · {d.dataset_id ?? row.key.split(':')[0]} · difficulty <b>{d.difficulty}</b>{d.case_family ? <> · family <b>{d.case_family}</b></> : null}{d.challenge_type ? <> · challenge <b>{d.challenge_type}</b></> : null}</p></div>
      <Badge category={d.category} />
    </header>
    <div className="dd-facts">
      <span><Users size={13} /> {row.othersFailed}/{row.others} other configurations also failed</span>
      {finite(d.latency_ms) && <span>{format(d.latency_ms / 1000, 1)} s</span>}
      {finite(d.output_tokens) && <span>{d.output_tokens} output tokens</span>}
      {c?.finish_reason && <span>finish: <b>{c.finish_reason}</b></span>}
      {c?.run_id && <AppLink href={'/runs/' + encodeURIComponent(c.run_id)}>run · attempt {c.attempt}</AppLink>}
    </div>
    <Review sig={sig} cap={row.cap} caseKey={row.key} note={note} />
    {hint && <div className="dd-hint"><Lightbulb size={15} /><span>{hint}</span></div>}
    {row.othersFailed === row.others && row.others > 0 && <div className="dd-hint warn"><AlertTriangle size={15} /><span>Every other configuration also failed this case — review the ground truth or the evaluator before blaming the model.</span></div>}
    {ev.status === 'loading' && <div className="ins-empty">Loading case evidence…</div>}
    {ev.status === 'missing' && <div className="ins-empty"><Info size={18} /><div>{ev.reason}</div></div>}
    {ev.status === 'ready' && !c && <div className="ins-empty">No recorded input/output for this case.</div>}
    {c && <>
      <Block title="Input">{c.input === null ? <p className="ins-muted">Input could not be reconstructed from the pinned dataset.</p> : <InputView value={c.input} />}
        {c.prompt_id && prompts[c.prompt_id] && <details className="dd-sys"><summary>System prompt{c.label_count ? ` · ${c.label_count} allowed labels` : ''}</summary><pre className="dd-pre">{prompts[c.prompt_id]}</pre></details>}
      </Block>
      <Block title="Expected vs predicted"><ExpectedVsPredicted c={c} />
        {c.metrics.length > 0 && <div className="dd-metrics">{c.metrics.map(m => <span key={m.name} className={m.primary ? 'primary' : ''} data-ok={m.value === 1 ? 'y' : m.value === 0 ? 'n' : undefined}>{m.name.replaceAll('_', ' ')} <b>{m.value == null ? '—' : format(m.value, m.value % 1 ? 2 : 0)}</b>{m.primary && ' · primary'}</span>)}</div>}
      </Block>
      <Block title="Model output" actions={<small className="ins-muted">{c.output_chars ? c.output_chars.toLocaleString() + ' chars' : 'empty'}</small>}>
        <pre className="dd-pre dd-output">{c.output || '(empty response)'}</pre>
        {(c.error_message || c.evaluation_error) && <p className="dd-error"><AlertTriangle size={14} /> {c.error_message ?? c.evaluation_error}</p>}
      </Block>
      {c.reasoning && <details className="dd-block dd-reasoning"><summary><h4>Reasoning trace</h4><small className="ins-muted">{c.reasoning_chars.toLocaleString()} chars{c.reasoning_chars > 12000 ? ' · middle omitted' : ''}</small></summary><pre className="dd-pre">{c.reasoning}</pre></details>}
    </>}
    <Block title="Same case across configurations" actions={<button className="ins-btn" onClick={() => setCompare(!compare)}>{compare ? 'Hide outputs' : 'Compare outputs'}</button>}>
      <div className={'dd-peers' + (compare ? ' open' : '')}>{peers.map(m => {
        const pd = (scope.diagnostics?.cells ?? []).find(x => x.model_signature === m.model_signature && x.capability_id === row.cap)?.cases[row.key];
        const pc = many[m.model_signature]?.capabilities[row.cap]?.cases[row.key];
        return <div key={m.model_signature} className={'dd-peer' + (m.model_signature === sig ? ' me' : '')} style={{ ['--c' as string]: CAT[pd?.category ?? '']?.color ?? '#999' }}>
          <div className="dd-peer-head"><ModelName m={m} short={short(m)} />{pd && <Badge category={pd.category} />}</div>
          {compare && <code>{pc ? (pc.prediction == null ? '(no prediction)' : pretty(pc.prediction)) : '…'}</code>}
        </div>;
      })}</div>
    </Block>
  </article>;
}

function exportNotes(notes: Record<string, CaseNote>, models: DecisionModelSummary[]) {
  const label = (sig: string) => { const m = models.find(x => x.model_signature === sig); return m ? configurationPresentation(m).label : sig; };
  const url = URL.createObjectURL(new Blob([notesCsv(Object.values(notes), label)], { type: 'text/csv' }));
  const a = document.createElement('a'); a.href = url; a.download = 'mcb-case-reviews.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ErrorAnalysisPage() {
  const { ready, scopeId } = useScopeFromQuery();
  return ready ? <ErrorAnalysisView key={scopeId} /> : null;
}

function ErrorAnalysisView() {
  const { scope } = useInsightScope();
  const models = useMemo(() => [...scope.decision.model_summaries].sort((a, b) => (b.overall_quality_score ?? -1) - (a.overall_quality_score ?? -1)), [scope]);
  const q = params();
  const initial = models.find(m => m.model_signature === q.get('model')) ?? models.find(m => m.model_key === q.get('model') && !m.source_model_signature);
  const [sig, setSig] = useState(initial?.model_signature ?? models[models.length - 1]?.model_signature ?? '');
  const [cap, setCap] = useState(q.get('cap') && Object.hasOwn(scope.expected_cases, q.get('cap')!) ? q.get('cap')! : 'all');
  const [category, setCategory] = useState(() => CATEGORIES.some(([k]) => k !== 'correct' && k === q.get('category')) ? q.get('category')! : 'all'), [difficulty, setDifficulty] = useState('all'), [shared, setShared] = useState<'all' | 'unique' | 'common'>('all');
  const [query, setQuery] = useState(''), [selected, setSelected] = useState<string | null>(q.get('case') ? `${q.get('cap')}|${q.get('case')}` : null), [shown, setShown] = useState(60);
  const index = useCaseIndex();
  const notes = useCaseNotes();
  const [review, setReview] = useState('all');
  const evidence = useModelEvidence(sig || null);
  const listRef = useRef<HTMLDivElement>(null);
  const model = models.find(m => m.model_signature === sig) ?? models[0];
  const rows = useRows(scope, model?.model_signature ?? '', cap);
  const text = (r: Row) => {
    if (evidence.status !== 'ready') return r.key;
    const c = evidence.data.capabilities[r.cap]?.cases[r.key];
    return c ? [r.key, pretty(c.input), pretty(c.expected), pretty(c.prediction), c.output ?? ''].join(' ') : r.key;
  };
  const filtered = rows.filter(r => (category === 'all' || r.d.category === category) && (difficulty === 'all' || r.d.difficulty === difficulty)
    && (shared === 'all' || (shared === 'unique' ? r.others > 0 && r.othersFailed / r.others <= 0.25 : r.others > 0 && r.othersFailed / r.others >= 0.75))
    && (review === 'all' || (review === 'none' ? !notes[noteKey(model?.model_signature ?? '', r.cap, r.key)] : notes[noteKey(model?.model_signature ?? '', r.cap, r.key)]?.tag === review))
    && (!query || text(r).toLowerCase().includes(query.toLowerCase())))
    .sort((a, b) => a.othersFailed / Math.max(1, a.others) - b.othersFailed / Math.max(1, b.others) || a.key.localeCompare(b.key));
  const current = filtered.find(r => `${r.cap}|${r.key}` === selected) ?? filtered[0];
  useEffect(() => {
    if (!model) return;
    const p = new URLSearchParams({ model: model.model_signature, ...(cap !== 'all' ? { cap } : {}), ...(category !== 'all' ? { category } : {}), ...(current ? { case: current.key } : {}) });
    const next = location.pathname + '?' + p.toString();
    if (location.protocol !== 'file:') history.replaceState(null, '', next);
  }, [model, cap, category, current]);
  if (!model) return <div className="ins-page"><div className="ins-empty">No comparable configurations in this suite.</div></div>;
  const caps = Object.keys(scope.expected_cases);
  const total = cap === 'all' ? Object.values(scope.expected_cases).reduce((a, b) => a + b, 0) : scope.expected_cases[cap];
  const byCat = CATEGORIES.filter(([k]) => k !== 'correct').map(([k, n, c]) => ({ k, n, c, count: rows.filter(r => r.d.category === k).length })).filter(x => x.count);
  const unique = rows.filter(r => r.others > 0 && r.othersFailed / r.others <= 0.25).length;
  const common = rows.filter(r => r.others > 0 && r.othersFailed / r.others >= 0.75).length;
  const perCap = caps.map(c => ({ c, n: scope.expected_cases[c], fails: rows.filter(r => r.cap === c) })).filter(x => cap === 'all' || x.c === cap);
  const difficulties = Array.from(new Set(rows.map(r => r.d.difficulty))).sort();
  const move = (delta: number) => { const i = filtered.indexOf(current!); const n = filtered[Math.max(0, Math.min(filtered.length - 1, i + delta))]; if (n) { setSelected(`${n.cap}|${n.key}`); listRef.current?.querySelector(`[data-key="${CSS.escape(n.cap + '|' + n.key)}"]`)?.scrollIntoView({ block: 'nearest' }); } };
  return <div className="ins-page dd-page">
    <header className="ins-head"><div><h1>Error Analysis</h1><p>Every case a configuration got wrong — the exact input, expected answer, model output and reasoning — and whether other configurations fail it too.</p></div>
      <div className="dd-head-side">{index.status === 'ready' && <span className="dd-source">Local case evidence · built {new Date(index.data.generated_at_utc).toLocaleString()}</span>}
        {Object.keys(notes).length > 0 && <button className="ins-btn" onClick={() => exportNotes(notes, models)}><ArrowDownToLine size={14} /> Export {Object.keys(notes).length} review{Object.keys(notes).length === 1 ? '' : 's'}</button>}</div></header>
    {index.status === 'missing' && <div className="ins-note warn"><AlertTriangle size={15} /><span>{index.reason} The failure list below still works from the published diagnostics.</span></div>}
    <div className="dd-controls">
      <label className="ins-select dd-model"><span>Configuration</span><select value={model.model_signature} onChange={e => { setSig(e.target.value); setSelected(null); setShown(60); }}>{models.map((m, i) => <option key={m.model_signature} value={m.model_signature}>{i + 1}. {configurationPresentation(m).label}</option>)}</select></label>
      <label className="ins-select"><span>Capability</span><select value={cap} onChange={e => { setCap(e.target.value); setSelected(null); }}><option value="all">All capabilities</option>{caps.map(c => <option key={c} value={c}>{capLabel(c)}</option>)}</select></label>
      <label className="ins-select"><span>Difficulty</span><select value={difficulty} onChange={e => setDifficulty(e.target.value)}><option value="all">All</option>{difficulties.map(d => <option key={d} value={d}>{d}</option>)}</select></label>
      <label className="ins-select"><span>Your review</span><select value={review} onChange={e => setReview(e.target.value)}><option value="all">All</option><option value="none">Not reviewed</option>{NOTE_TAGS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
      <label className="ins-search dd-search"><Search size={15} /><input placeholder={evidence.status === 'ready' ? 'Search input, output, expected…' : 'Search case id'} value={query} onChange={e => setQuery(e.target.value)} /></label>
    </div>
    <section className="dd-summary">
      <div className="dd-model-line"><ModelName m={model} /><span className="ins-muted">quality {format(model.overall_quality_score, 1)}</span></div>
      <div className="dd-tiles">
        <div><small>Failed cases</small><strong>{rows.length}<em> / {total}</em></strong><span>{percent(rows.length / total)} error rate</span></div>
        <button className={shared === 'unique' ? 'on' : ''} onClick={() => setShared(shared === 'unique' ? 'all' : 'unique')}><small>Unique to this configuration</small><strong>{unique}</strong><span>≤ 25% of the others fail them · model-specific weaknesses</span></button>
        <button className={shared === 'common' ? 'on' : ''} onClick={() => setShared(shared === 'common' ? 'all' : 'common')}><small>Hard for everyone</small><strong>{common}</strong><span>≥ 75% of the others fail them too · check data & evaluator</span></button>
        <div className="dd-catbar"><small>How it fails</small><div className="ins-stacked">{byCat.map(x => <i key={x.k} style={{ width: x.count / Math.max(1, rows.length) * 100 + '%', background: x.c }} title={`${x.n}: ${x.count}`} />)}</div>
          <div className="dd-cats"><button className={category === 'all' ? 'on' : ''} onClick={() => setCategory('all')}>All {rows.length}</button>{byCat.map(x => <button key={x.k} className={category === x.k ? 'on' : ''} style={{ ['--c' as string]: x.c }} onClick={() => setCategory(category === x.k ? 'all' : x.k)}><i />{x.n} {x.count}</button>)}</div></div>
      </div>
      {cap === 'all' && <div className="dd-capbars">{perCap.map(x => <button key={x.c} onClick={() => { setCap(x.c); setSelected(null); }}><span>{capLabel(x.c)}</span><div className="ins-stacked">{CATEGORIES.filter(([k]) => k !== 'correct').map(([k, , col]) => <i key={k} style={{ width: x.fails.filter(r => r.d.category === k).length / x.n * 100 + '%', background: col }} />)}</div><b>{x.fails.length}/{x.n}</b></button>)}</div>}
    </section>
    <div className="dd-split">
      <div className="dd-list" ref={listRef} tabIndex={0} onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); move(1); } if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); move(-1); } }} aria-label="Failed cases (use arrow keys)">
        <div className="dd-list-head">{filtered.length} cases · sorted by how specific the failure is<small>↑/↓ to navigate</small></div>
        {filtered.slice(0, shown).map(r => {
          const id = `${r.cap}|${r.key}`; const c = evidence.status === 'ready' ? evidence.data.capabilities[r.cap]?.cases[r.key] : undefined;
          return <button key={id} data-key={id} className={'dd-item' + (current && id === `${current.cap}|${current.key}` ? ' active' : '')} onClick={() => setSelected(id)}>
            <div><code>{r.key.split(':').slice(1).join(':') || r.key}</code>{(() => { const t = notes[noteKey(model.model_signature, r.cap, r.key)]?.tag; return t ? <span className="dd-note-tag" style={{ ['--c' as string]: TAG[t].color }}>{TAG[t].name}</span> : null; })()}<Badge category={r.d.category} /></div>
            {c && c.input != null && <p>{(typeof c.input === 'string' ? c.input : pretty((c.input as Record<string, unknown>).question ?? c.input)).slice(0, 140)}</p>}
            <small>{capLabel(r.cap)} · {r.d.difficulty} · <span className={r.othersFailed / Math.max(1, r.others) >= 0.75 ? 'dd-common' : r.othersFailed / Math.max(1, r.others) <= 0.25 ? 'dd-unique' : ''}>{r.othersFailed}/{r.others} others failed</span></small>
          </button>;
        })}
        {filtered.length > shown && <button className="ins-more" onClick={() => setShown(n => n + 100)}>Show more · {filtered.length - shown} remaining</button>}
        {!filtered.length && <div className="ins-empty">No failed cases match these filters.</div>}
      </div>
      {current ? <CaseDetail key={current.cap + current.key + model.model_signature} scope={scope} sig={model.model_signature} row={current} models={models} prompts={index.status === 'ready' ? index.data.prompts : {}} note={notes[noteKey(model.model_signature, current.cap, current.key)]} /> : <div className="ins-empty">Select a case.</div>}
    </div>
  </div>;
}

