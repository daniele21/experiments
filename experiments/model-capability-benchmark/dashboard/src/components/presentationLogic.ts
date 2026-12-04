import type { DecisionModelSummary } from '../types';
import { observedDominates } from './frontierSelection.ts';
import { cockpitMetricValue } from './compareCockpitLogic.ts';
export type PlotMetric = 'speed' | 'memory';

export function plotPoints(field: DecisionModelSummary[], metric: PlotMetric) {
  return field.flatMap(model => {
    const value = cockpitMetricValue(model, metric);
    const quality = cockpitMetricValue(model, 'quality');
    return value == null || quality == null ? [] : [{ model, value, quality, x: metric === 'speed' ? Math.log10(value) : value / 1024 ** 3 }];
  });
}
export function togglePinned(keys: string[], key: string, multi: boolean): string[] {
  if (!multi) return keys.length === 1 && keys[0] === key ? [] : [key];
  if (keys.includes(key)) return keys.filter(item => item !== key);
  return [...keys, key].slice(-3);
}
export function activeKeys(hovered: string | null, pinned: string[], valid: string[]): string[] {
  return [...new Set([...pinned, ...(hovered ? [hovered] : [])])].filter(key => valid.includes(key)).slice(-3);
}


// Explicit aliases for the reviewed models, preserving the original model key
// in the UI title/accessible description. Other models retain their identity.
export function presentationName(model: DecisionModelSummary): string {
  const aliases: Record<string,string> = {
    'qwen3.8-27b-ud-q4km-thinking':'Qwen 27B Thinking',
    'inkling-2-mini-ud-q4km':'Inkling 2 Mini',
  };
  return aliases[model.model_key] ?? model.model_key;
}
export function observedDifferences(model: DecisionModelSummary, reference: DecisionModelSummary) {
  const q = cockpitMetricValue(model,'quality'), rq = cockpitMetricValue(reference,'quality');
  const speed = cockpitMetricValue(model,'speed'), rs = cockpitMetricValue(reference,'speed');
  const memory = cockpitMetricValue(model,'memory'), rm = cockpitMetricValue(reference,'memory');
  return {
    qualityPoints: q == null || rq == null ? null : q-rq,
    latencyPercent: speed == null || rs == null ? null : (speed/rs-1)*100,
    latencyMs: speed == null || rs == null ? null : speed-rs,
    memoryGiB: memory == null || rm == null ? null : (memory-rm)/1024**3,
  };
}


// Fixed reference direction across hover states: B relative to A, never the
// inverse merely because A is the currently focused point.
export function presentationPair(selected: DecisionModelSummary[], shown: DecisionModelSummary[]) {
  if(selected.length!==2||!shown.every(m=>selected.some(s=>s.model_signature===m.model_signature)))return null;
  return {reference:selected[0],compared:selected[1]};
}
export function chartLabel(model: Pick<DecisionModelSummary,'model_key'>): string {
  const aliases:Record<string,string>={'qwen3.8-27b-ud-q4km-thinking':'Qwen Thinking','inkling-2-mini-ud-q4km':'Inkling Mini'};
  return aliases[model.model_key]??(model.model_key.length>18?model.model_key.slice(0,17)+'…':model.model_key);
}
export function presentationPage(value:string|null,count:number,size=4):number {
  const n=Number(value??0);
  return Number.isInteger(n)&&n>=0?Math.min(n,Math.max(0,Math.ceil(count/size)-1)):0;
}


export type ScatterPoint = ReturnType<typeof plotPoints>[number];
export type ContextEvidence = {
  points: ScatterPoint[];
  efficient: ScatterPoint[];
  excluded: number;
  eligible: boolean;
  reason: string;
};
/** Context and frontier use the SAME CURRENT decision snapshot and points.
 * Restrict to local configurations with the selected quality/result policy.
 * Equal policy is not proof of matched cases or controlled hardware.
 */
export function scatterContext(field:DecisionModelSummary[],selected:DecisionModelSummary[],metric:PlotMetric):ContextEvidence {
  const policy=selected[0]?.quality_policy_id;
  const resultPolicy=selected[0]?.result_policy??'standard';
  const samePolicy=(m:DecisionModelSummary)=>m.deployment==='local'&&Boolean(policy)&&m.quality_policy_id===policy&&(m.result_policy??'standard')===resultPolicy;
  const measured=plotPoints(field,metric);
  const local=measured.filter(p=>samePolicy(p.model));
  const eligible=selected.length>=2&&selected.every(m=>samePolicy(m)&&local.some(p=>p.model.model_signature===m.model_signature));
  // Do not silently drop a selected model when a coherent cohort is impossible.
  const points=eligible?local:measured;
  const efficient=eligible?points.filter(p=>!points.some(other=>observedDominates(other.value,other.quality,p.value,p.quality))).sort((a,b)=>a.value-b.value||a.quality-b.quality||a.model.model_signature.localeCompare(b.model.model_signature)):[];
  return {points,efficient,eligible,excluded:measured.length-points.length,reason:eligible?'Current local configurations · same reported quality/result policy':'Frontier unavailable: selected models require measured local results and the same reported quality/result policy.'};
}
export function contextStatus(context:ContextEvidence,signature:string):'efficient'|'dominated'|'unavailable' {
  if(!context.eligible||!context.points.some(p=>p.model.model_signature===signature))return 'unavailable';
  return context.efficient.some(p=>p.model.model_signature===signature)?'efficient':'dominated';
}
export function contextDominator(context:ContextEvidence,signature:string):ScatterPoint|undefined {
  const target=context.points.find(p=>p.model.model_signature===signature);
  if(!target||!context.eligible)return undefined;
  // Choose only an actual non-dominated configuration that dominates the target.
  // Stable order is by observed resource, not a recommendation score.
  return context.efficient.find(p=>observedDominates(p.value,p.quality,target.value,target.quality));
}
