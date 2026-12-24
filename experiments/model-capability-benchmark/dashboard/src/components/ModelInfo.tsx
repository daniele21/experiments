import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { BookOpen, Cpu, Info, Layers3, Settings2, X } from 'lucide-react';
import { comparisonScopes, rawOverview } from '../data';
import { configurationPresentation, evidenceHref, familyPresentation } from '../modelPresentation';
import type { DecisionModelSummary } from '../types';
import { AppLink } from './Shell';

/** Every model summary we know about: aligned scopes first (richest), then the full archive. */
function allSummaries(): Map<string, DecisionModelSummary> {
  const map = new Map<string, DecisionModelSummary>();
  for (const scope of Object.values(comparisonScopes ?? {})) for (const m of scope.decision.model_summaries) if (!map.has(m.model_signature)) map.set(m.model_signature, m);
  for (const m of rawOverview.decision?.model_summaries ?? []) if (!map.has(m.model_signature)) map.set(m.model_signature, m);
  return map;
}
const SUMMARIES = allSummaries();
export const modelSummary = (signature: string) => SUMMARIES.get(signature);

const Ctx = createContext<{ open: (signature: string) => void }>({ open: () => {} });
export const useModelInfo = () => useContext(Ctx);

const gib = (b: unknown) => typeof b === 'number' && Number.isFinite(b) ? (b / 1073741824).toFixed(1) + ' GiB' : '—';
const QUANT: Array<[RegExp, string]> = [
  [/^BF16$/i, '16-bit brain float — full-precision weights, largest and slowest.'],
  [/^Q8_0$/i, '8-bit quantization — close to full precision, about half the size of BF16.'],
  [/^UD-/i, 'Unsloth “dynamic” quantization — mixed precision chosen per layer to preserve quality.'],
  [/^Q4_K_M$|^Q4_K$/i, '4-bit K-quant (medium) — the common size/quality sweet spot.'],
  [/Q2|IQ1|Q1|TQ1/i, 'Very low-bit quantization — smallest footprint, highest risk of quality loss.'],
  [/Routed-BF16/i, '4-bit experts with BF16 routing layers (mixture-of-experts specific).'],
];
const quantHelp = (q?: string | null) => q ? QUANT.find(([re]) => re.test(q))?.[1] ?? 'Weight precision of the model artifact.' : null;
const RUNTIME: Record<string, string> = {
  'korgis-local': 'Local llama.cpp server managed by Korgis on this machine (GGUF artifacts).',
  'korgis-native-local': 'Korgis native engine running the model locally.',
  'openai-api': 'Hosted OpenAI-compatible API (provider infrastructure, not local hardware).',
  'gemini-api': 'Hosted Google Gemini API.',
  'transformers-local': 'Hugging Face Transformers running locally.',
  'vllm-local': 'vLLM server running locally.',
};

export function ModelInfoProvider({ children }: { children: ReactNode }) {
  const [signature, setSignature] = useState<string | null>(null);
  useEffect(() => {
    if (!signature) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSignature(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [signature]);
  return <Ctx.Provider value={{ open: setSignature }}>
    {children}
    {signature && <ModelDrawer signature={signature} onClose={() => setSignature(null)} />}
  </Ctx.Provider>;
}

/** A model name with an info affordance that opens the second-level detail drawer. */
export function ModelName({ m, short, children }: { m: DecisionModelSummary; short?: string; children?: ReactNode }) {
  const { open } = useModelInfo();
  return <span className="mi-name">
    <i className="mi-dot" style={{ background: familyPresentation(m.family, m.model_key).color }} />
    <span>{children ?? short ?? configurationPresentation(m).label}</span>
    <button type="button" className="mi-info" aria-label={'Details for ' + m.model_key} title="Model details & naming"
      onClick={e => { e.stopPropagation(); open(m.model_signature); }}><Info size={13} /></button>
  </span>;
}

function Row({ k, v, help }: { k: string; v: ReactNode; help?: string | null }) {
  return <div className="mi-row"><dt>{k}</dt><dd>{v}{help && <small>{help}</small>}</dd></div>;
}

function ModelDrawer({ signature, onClose }: { signature: string; onClose: () => void }) {
  const m = SUMMARIES.get(signature);
  if (!m) return null;
  const p = configurationPresentation(m);
  const fam = familyPresentation(m.family, m.model_key);
  const env = m.execution_environments_observed?.[0] ?? m.execution_environment;
  const gen = { ...m.generation_parameters, ...m.inference_config } as Record<string, unknown>;
  const card = m.model_card_profile as { id?: string; scope?: string; retrieved_on?: string } | undefined;
  const thinking = m.requested_thinking ?? (p.mode ? (p.mode === 'Off' ? 'off' : 'on') : null);
  const parts: Array<[string, string]> = [
    [p.name, 'Model family and size'],
    ...(p.mode ? [[p.mode, p.mode === 'Off' ? 'Reasoning (“thinking”) disabled' : p.mode === 'On' ? 'Reasoning enabled with the default budget' : p.mode.startsWith('Budget') ? 'Maximum tokens the model may spend thinking before it must answer' : 'Requested reasoning effort / budget preset'] as [string, string]] : []),
    ...(p.historical ? [['legacy', 'Earlier run of the same configuration, kept for history'] as [string, string]] : []),
  ];
  return <div className="mi-overlay" onClick={onClose}>
    <aside className="mi-drawer" role="dialog" aria-modal="true" aria-label={'Model details: ' + p.label} onClick={e => e.stopPropagation()}>
      <header>
        <div><span className="mi-kicker"><i style={{ background: fam.color }} />{fam.name}</span><h2>{p.label}</h2><code>{m.model_key}</code></div>
        <button className="mi-close" aria-label="Close" onClick={onClose}><X size={18} /></button>
      </header>
      <section>
        <h3><BookOpen size={15} /> How to read the name</h3>
        <ul className="mi-parts">{parts.map(([t, d]) => <li key={t}><b>{t}</b><span>{d}</span></li>)}
          {m.quantization && <li><b>{m.quantization}</b><span>{quantHelp(m.quantization)}</span></li>}
          <li><b>{m.runtime_key}</b><span>{RUNTIME[m.runtime_key] ?? 'Serving runtime used for these results.'}</span></li>
        </ul>
      </section>
      <section>
        <h3><Layers3 size={15} /> Model & artifact</h3>
        <dl>
          <Row k="Model id" v={<code>{m.model_id}</code>} />
          <Row k="Parameters" v={m.parameters_b != null ? m.parameters_b + ' B' : '—'} />
          <Row k="Quantization" v={m.quantization ?? '—'} help={quantHelp(m.quantization)} />
          <Row k="Format · size" v={`${m.artifact_format ?? '—'} · ${gib(m.artifact_size_bytes)}`} />
          <Row k="Deployment" v={m.deployment} />
          <Row k="Tags" v={(m.tags ?? []).length ? <span className="mi-tags">{(m.tags ?? []).map(t => <span key={t}>{t}</span>)}</span> : '—'} />
        </dl>
      </section>
      <section>
        <h3><Settings2 size={15} /> Run conditions</h3>
        <dl>
          <Row k="Thinking requested" v={thinking ?? 'not specified'} />
          {m.reasoning_budget != null && <Row k="Reasoning budget" v={m.reasoning_budget + ' tokens'} help="Thinking tokens allowed before the answer; a distinct measured configuration, not a re-score." />}
          <Row k="Sampling policy" v={m.sampling_policy === 'model-card' ? 'Model card' : 'Legacy / as recorded'} help={m.sampling_policy === 'model-card' ? `Sampling settings recommended by the model card${card?.scope ? ' (' + card.scope + ')' : ''}${card?.retrieved_on ? ', retrieved ' + card.retrieved_on : ''}.` : 'Settings recorded with the run; may differ from the model card.'} />
          {gen.top_k != null && <Row k="Top-k" v={String(gen.top_k)} />}
          {gen.min_p != null && <Row k="Min-p" v={String(gen.min_p)} />}
          {gen.presence_penalty != null && <Row k="Presence penalty" v={String(gen.presence_penalty)} />}
          <Row k="Temperature" v={String(gen.temperature ?? '—')} help={gen.temperature === 0 ? 'Greedy decoding: deterministic, no sampling.' : null} />
          <Row k="Max output tokens" v={String(gen.max_output_tokens ?? '—')} help="Responses longer than this are truncated and count as failures." />
          {gen.top_p != null && <Row k="Top-p" v={String(gen.top_p)} />}
          <Row k="Seed" v={String(gen.seed ?? '—')} />
          {Object.entries((gen.extra ?? {}) as Record<string, unknown>).map(([k, v]) => <Row key={k} k={k} v={<code>{JSON.stringify(v)}</code>} />)}
          <Row k="Benchmark profile" v={m.execution_profile ?? '—'} />
        </dl>
      </section>
      <section>
        <h3><Cpu size={15} /> Hardware & runtime</h3>
        <dl>
          <Row k="Runtime" v={m.runtime_key} help={RUNTIME[m.runtime_key]} />
          <Row k="Provider" v={m.provider_key} />
          <Row k="Machine" v={env?.cpu_model ? `${env.cpu_model}${env.total_memory_bytes ? ' · ' + gib(env.total_memory_bytes) + ' RAM' : ''}` : '—'} />
          <Row k="Peak process memory" v={gib(m.resource_summary?.process_rss_bytes_peak)} help="Resident memory of the serving process; not total unified memory." />
          {(m.execution_environments_observed?.length ?? 0) > 1 && <Row k="Environments" v={`${m.execution_environments_observed!.length} different machines recorded`} />}
        </dl>
      </section>
      <section>
        <h3><Info size={15} /> Evidence</h3>
        <dl>
          <Row k="Cases observed" v={String(m.observed_case_count ?? '—')} />
          <Row k="Failed / invalid" v={String(m.failure_count ?? '—')} />
          <Row k="Last completed" v={m.latest_completed_at_utc ? new Date(m.latest_completed_at_utc).toLocaleString() : '—'} />
          <Row k="Runs" v={<span className="mi-runs">{(m.current_run_ids ?? []).map(r => <AppLink key={r} href={'/runs/' + encodeURIComponent(r)}>{r}</AppLink>)}</span>} />
          <Row k="Signature" v={<code className="mi-sig">{m.model_signature}</code>} help={m.source_model_signature ? 'Analysis identity of this configuration (model + run settings).' : 'Hash of the exact model + artifact identity; different signature = different configuration.'} />
          {m.source_model_signature && <Row k="Source model" v={<code className="mi-sig">{m.source_model_signature}</code>} help={'Underlying model artifact, shared with other configurations' + (m.run_group ? ' · campaign ' + m.run_group : '') + '.'} />}
        </dl>
      </section>
      <footer>
        <AppLink className="ins-btn" href={'/errors?model=' + encodeURIComponent(m.model_signature)}>Analyse its errors</AppLink>
        <AppLink className="ins-btn" href={evidenceHref(m)}>Full model evidence</AppLink>
      </footer>
    </aside>
  </div>;
}
