import type { DecisionModelSummary } from '../types';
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
