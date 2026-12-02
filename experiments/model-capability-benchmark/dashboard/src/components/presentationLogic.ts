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
