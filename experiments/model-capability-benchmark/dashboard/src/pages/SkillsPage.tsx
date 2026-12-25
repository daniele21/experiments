import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Info, Lightbulb } from 'lucide-react';
import { useInsightScope } from '../InsightScope';
import { configurationShortLabel } from '../modelPresentation';
import { caseLabel, caseLocation, saturatedSkills, separatingSkills, skillMatrix, twinTable, type SkillMatrixRow } from '../skillAnalysis';
import { capabilityLabel } from '../utils';
import { AppLink } from '../components/Shell';
import { ModelName } from '../components/ModelInfo';
import type { ComparisonScope, DecisionModelSummary, SkillPayload, SkillRow } from '../types';
import './insights.css';
import './deepdive.css';

const caseHref = (m: DecisionModelSummary, sampleId: string) => {
  const loc = caseLocation(sampleId);
  return `/errors?model=${encodeURIComponent(m.model_signature)}${loc ? `&cap=${encodeURIComponent(loc.cap)}&case=${encodeURIComponent(loc.key)}` : ''}`;
};
const percent = (v: number | null | undefined) => v == null || !Number.isFinite(v) ? '—' : `${Math.round(v * 100)}%`;
const shade = (score: number | null) => score == null ? undefined : `color-mix(in srgb, #2f8f7f ${Math.round(6 + score * 52)}%, white)`;
const capShort = (cap: string) => capabilityLabel(cap).replace(' · v2', '').replace(' & Abstention', '').replace(' Classification', '').replace(' Calibration', '');

function Panel({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <section className="ins-panel"><div className="ins-panel-head"><div><h2>{title}</h2>{description && <p>{description}</p>}</div></div>{children}</section>;
}
function Empty({ children }: { children: ReactNode }) { return <div className="ins-empty"><Info size={20} /><div>{children}</div></div>; }
function Signal({ row }: { row?: SkillRow }) {
  if (!row || row.signal === 'inconclusive') return null;
  return row.signal === 'weak'
    ? <span className="sk-signal weak" title="Significantly below what this configuration's capability scores predict"><ArrowDown size={11} />weak</span>
    : <span className="sk-signal strong" title="Significantly above what this configuration's capability scores predict"><ArrowUp size={11} />strong</span>;
}

export function SkillsPage() {
  const { scope } = useInsightScope();
  return <SkillsView key={scope.scope} scope={scope} />;
}

function SkillsView({ scope }: { scope: ComparisonScope }) {
  const payload = scope.skills;
  const rows = useMemo(() => skillMatrix(scope), [scope]);
  const spreads = useMemo(() => payload ? separatingSkills(payload, rows) : [], [payload, rows]);
  const [selected, setSelected] = useState<string | null>(null);
  const head = <header className="ins-head"><div><h1>Skill Profile</h1><p>Every Advanced v2 case is tagged with one to three underlying skills that cut across capabilities, such as abstaining, applying exceptions or exact arithmetic. This page shows which skills explain each configuration’s errors, beyond the capability scores.</p></div></header>;
  if (!scope.scope.startsWith('advanced-v2')) return <div className="ins-page dg-page">{head}<Empty>Skill tags are defined for the <b>Advanced v2</b> suite. Switch the suite selector to Advanced v2 to see skill profiles.</Empty></div>;
  if (!payload || !rows.length) return <div className="ins-page dg-page">{head}<Empty>No published Advanced v2 configuration with complete evidence yet. Locally you can profile saved runs with <code>model-bench --suite advanced-v2 skills --run-dir …</code>.</Empty></div>;
  const skill = payload.skills.find(s => s.id === (selected ?? spreads[0]?.skill.id)) ?? payload.skills[0];
  return <div className="ins-page dg-page sk-page">
    {head}
    <Findings payload={payload} rows={rows} />
    <Panel title="Skill scores by configuration" description="Share of tagged cases solved. Arrows mark skills significantly below or above what the configuration’s scores on the same capabilities predict, so a weak capability alone does not show up as a weak skill. Click a skill for the cases behind it.">
      <div className="ins-table-scroll"><table className="ins-table dg-matrix sk-matrix"><thead><tr><th>Skill</th>
        {rows.map(r => <th key={r.model.model_signature}><ModelName m={r.model} short={configurationShortLabel(r.model)} /><small>{r.profile.n} cases · {percent(r.profile.overall)} overall</small></th>)}
        </tr></thead><tbody>
        {payload.skills.map(s => <tr key={s.id} className={s.id === skill.id ? 'on' : ''}>
          <td><button className="sk-skill" onClick={() => setSelected(s.id)} aria-pressed={s.id === skill.id} title={s.description}>{s.label}<small>{s.n_cases} cases · {s.capabilities.map(capShort).join(', ')}</small></button></td>
          {rows.map(r => { const x = r.bySkill[s.id]; return x
            ? <td key={r.model.model_signature} className={'dg-cell sk-cell' + (x.signal !== 'inconclusive' ? ' ' + x.signal : '')} style={{ background: shade(x.score) }}>
                <button onClick={() => setSelected(s.id)} title={`${s.label}: ${x.correct}/${x.n}${x.expected_score != null ? ` · expected ${percent(x.expected_score)} from its capability scores` : ''}`}>
                  <b>{percent(x.score)}</b><small>{x.correct}/{x.n}</small><Signal row={x} /></button></td>
            : <td key={r.model.model_signature} className="ins-muted">—</td>; })}
        </tr>)}
      </tbody></table></div>
    </Panel>
    <SkillDetail payload={payload} rows={rows} skillId={skill.id} />
    <OosPanel rows={rows} />
    <TwinPanel payload={payload} rows={rows} />
    <p className="ins-footnote">Taxonomy {payload.taxonomy_id} v{payload.taxonomy_version}. Signals: {payload.signal_policy}. Skill tags are an analysis lens only and never change prompts, scores or benchmark signatures.</p>
  </div>;
}

function Findings({ payload, rows }: { payload: SkillPayload; rows: SkillMatrixRow[] }) {
  const byModel = new Map(rows.map(r => [r.model.model_signature, r]));
  const label = (id: string | null) => payload.skills.find(s => s.id === id)?.label ?? id ?? '';
  const items: ReactNode[] = [];
  const order = { oos_pattern: 0, weak_skill: 1, twin_gap: 2, strong_skill: 3 } as const;
  for (const i of [...payload.insights].sort((a, b) => order[a.kind] - order[b.kind] || (a.severity === 'high' ? -1 : 1))) {
    const r = byModel.get(i.model_signature);
    if (!r) continue;
    const name = <b>{configurationShortLabel(r.model)}</b>;
    if (i.kind === 'oos_pattern') {
      const o = r.profile.oos;
      if (!o) continue;
      items.push(i.pattern === 'never_oos'
        ? <>{name} <b>never picks the out-of-scope label</b>: {o.oos_detected}/{o.oos_n} out-of-scope requests detected, so its OOS score is just the chance level of a balanced set ({o.pairs_correct}/{o.pairs_n} pairs fully right).</>
        : <>{name} <b>rejects almost everything as out of scope</b>: {o.in_scope_kept}/{o.in_scope_n} in-scope requests kept, so its OOS score is just the chance level of a balanced set.</>);
      continue;
    }
    if (i.kind === 'twin_gap') {
      const [ko, ok] = i.cases;
      items.push(<>{name} solves <AppLink href={caseHref(r.model, ok)}>{caseLabel(ok)}</AppLink> but fails its twin <AppLink href={caseHref(r.model, ko)}>{caseLabel(ko)}</AppLink>: same procedure, different format.</>);
      continue;
    }
    const x = r.bySkill[i.skill ?? ''];
    if (!x) continue;
    const vs = <>{percent(x.score)} ({x.correct}/{x.n}) vs {percent(x.expected_score)} expected from its capability scores</>;
    items.push(i.kind === 'weak_skill'
      ? <>{name} is weak at <b>{label(i.skill)}</b>: {vs}{x.failed_capabilities.length > 1 ? <>, failing in {x.failed_capabilities.map(capShort).join(', ')}</> : null}.</>
      : <>{name} is strong at <b>{label(i.skill)}</b>: {vs}.</>);
  }
  const top = separatingSkills(payload, rows)[0];
  if (top && top.spread >= 0.25) items.push(<>Widest gap between configurations: <b>{top.skill.label}</b>, from {percent(top.best.bySkill[top.skill.id].score)} ({configurationShortLabel(top.best.model)}) to {percent(top.worst.bySkill[top.skill.id].score)} ({configurationShortLabel(top.worst.model)}).</>);
  const saturated = saturatedSkills(payload, rows);
  if (rows.length > 1 && saturated.length) items.push(<>{saturated.map(s => s.label).join(', ')}: every configuration scores at least 90%, so {saturated.length === 1 ? 'this skill no longer separates' : 'these skills no longer separate'} them.</>);
  if (!items.length) items.push(<>No skill departs significantly from what the capability scores predict. With 4–16 cases per skill only large gaps reach significance; more configurations or repeats will sharpen the profile.</>);
  return <section className="dg-findings"><Lightbulb size={16} /><ul>{items.slice(0, 7).map((f, k) => <li key={k}>{f}</li>)}</ul></section>;
}

function SkillDetail({ payload, rows, skillId }: { payload: SkillPayload; rows: SkillMatrixRow[]; skillId: string }) {
  const meta = payload.skills.find(s => s.id === skillId)!;
  const cases = Object.entries(payload.case_skills).filter(([, s]) => s.includes(skillId)).map(([c]) => c);
  return <Panel title={meta.label} description={`${meta.description} ${meta.n_cases} cases across ${meta.capabilities.map(capShort).join(', ')}.`}>
    <div className="ins-table-scroll"><table className="ins-table dg-matrix sk-detail"><thead><tr><th>Configuration</th><th>Solved</th><th title="Accuracy predicted from the configuration's scores on untagged cases of the same capabilities">Expected</th>{meta.capabilities.map(c => <th key={c}>{capShort(c)}</th>)}<th>Failed cases</th></tr></thead><tbody>
      {rows.map(r => { const x = r.bySkill[skillId]; if (!x) return null; return <tr key={r.model.model_signature}>
        <td><ModelName m={r.model} short={configurationShortLabel(r.model)} /></td>
        <td><b>{x.correct}/{x.n}</b> <Signal row={x} /></td>
        <td>{x.expected_score == null ? <span className="ins-muted" title="Every case of these capabilities carries this skill, so no within-capability baseline exists">—</span> : percent(x.expected_score)}</td>
        {meta.capabilities.map(c => { const b = x.by_capability[c]; return <td key={c} style={{ background: b ? shade(b.correct / b.n) : undefined }}>{b ? `${b.correct}/${b.n}` : '—'}</td>; })}
        <td className="sk-cases">{x.failed_cases.length ? x.failed_cases.map(c => <AppLink key={c} href={caseHref(r.model, c)} title="Open in Error Analysis">{caseLabel(c)}</AppLink>) : <span className="ins-muted">none</span>}</td>
      </tr>; })}
    </tbody></table></div>
    <p className="ins-footnote">Tagged cases in this profile: {cases.map(caseLabel).join(', ')}. Quick runs contain about half of the base cases; Extended adds cases 17–32.</p>
  </Panel>;
}

function TwinPanel({ payload, rows }: { payload: SkillPayload; rows: SkillMatrixRow[] }) {
  const twins = twinTable(payload, rows);
  if (!twins.length) return null;
  const mark = (v: number | undefined) => v == null ? '·' : v ? '✓' : '✗';
  return <Panel title="Same procedure, different format" description="Twin cases ask for the same procedure in two capabilities, for example computing a ledger directly vs implementing it as code. Solving one twin but not the other points at the response format or at executing the procedure mentally, not at the underlying knowledge.">
    <div className="ins-table-scroll"><table className="ins-table dg-matrix sk-twins"><thead><tr><th>Twin pair</th>{rows.map(r => <th key={r.model.model_signature}>{configurationShortLabel(r.model)}</th>)}</tr></thead><tbody>
      {twins.map(t => <tr key={t.id}>
        <td><b>{t.id.replace(/-/g, ' ')}</b><small>{caseLabel(t.cases[0])} ↔ {caseLabel(t.cases[1])} · {t.note}</small></td>
        {t.cells.map(c => <td key={c.row.model.model_signature} className={c.outcomes && c.outcomes[0] !== c.outcomes[1] ? 'sk-gap' : ''}
          title={c.outcomes ? `${caseLabel(t.cases[0])}: ${c.outcomes[0] ? 'solved' : 'failed'} · ${caseLabel(t.cases[1])}: ${c.outcomes[1] ? 'solved' : 'failed'}` : 'Not in this run'}>
          <span className="sk-pair">{mark(c.outcomes?.[0])} {mark(c.outcomes?.[1])}</span></td>)}
      </tr>)}
    </tbody></table></div>
    <p className="ins-footnote">Each cell shows first ↔ second twin. Highlighted = the configuration solves exactly one of the two ({twins.reduce((a, t) => a + t.gaps, 0)} in total). Quick runs include only some twin pairs; · = not run.</p>
  </Panel>;
}

function OosPanel({ rows }: { rows: SkillMatrixRow[] }) {
  const shown = rows.filter(r => r.profile.oos);
  if (!shown.length) return null;
  const metrics: Array<[string, string, (o: NonNullable<SkillMatrixRow['profile']['oos']>) => [number, number]]> = [
    ['Out-of-scope detected', 'Out-of-scope requests labelled "other" (recall)', o => [o.oos_detected, o.oos_n]],
    ['In-scope kept in scope', 'In-scope requests not rejected as out of scope', o => [o.in_scope_kept, o.in_scope_n]],
    ['Pairs fully right', 'Both requests of a counterfactual pair handled correctly: the strictest view, not inflated by always answering one way', o => [o.pairs_correct, o.pairs_n]],
  ];
  return <Panel title="Out-of-scope behaviour" description="The OOS set is balanced, so labelling everything in scope (or everything out of scope) already scores 50%. Detection, over-rejection and whole pairs show what the score hides.">
    <div className="ins-table-scroll"><table className="ins-table dg-matrix sk-oos"><thead><tr><th>Measure</th>{shown.map(r => <th key={r.model.model_signature}><ModelName m={r.model} short={configurationShortLabel(r.model)} /></th>)}</tr></thead><tbody>
      {metrics.map(([label, hint, get]) => <tr key={label}><td><b>{label}</b><small>{hint}</small></td>
        {shown.map(r => { const [k, n] = get(r.profile.oos!); return <td key={r.model.model_signature} className="dg-cell" style={{ background: n ? shade(k / n) : undefined }}><span className="dg-plain"><b>{k}/{n}</b><small>{n ? percent(k / n) : '—'}</small></span></td>; })}
      </tr>)}
      <tr><td><b>Pattern</b></td>{shown.map(r => { const p = r.profile.oos!.pattern; return <td key={r.model.model_signature} className={p === 'mixed' ? '' : 'sk-gap'}>{p === 'never_oos' ? 'Never out of scope' : p === 'always_oos' ? 'Always out of scope' : 'Discriminates'}</td>; })}</tr>
    </tbody></table></div>
  </Panel>;
}
