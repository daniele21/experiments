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
