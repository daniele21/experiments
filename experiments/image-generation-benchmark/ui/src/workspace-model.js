import { selectBaseline, selectVariant, pipelineMetrics } from "./studio-model.js";

export function workspacePair(current, manifest, generator, size, reference) {
  const highres = Object.values(manifest?.parameters?.benchmark_mapping ?? {}).some(m => m.highres);
  const prefix = highres ? "hr" : "eff";
  const family = current?.families.find(f => f.base.model_key === `${prefix}-${generator}-native-${size}`);
  const scale = highres ? 4 : 1024 / size;
  const original = family?.base ?? null;
  const refined = family ? selectVariant(family, scale, manifest) : null;
  const control = !highres && family && scale !== 1 ? selectBaseline(family, scale, manifest) : null;
  const standard = !highres && reference === "standard" && scale !== 1;
  const before = standard ? control : original;
  const anchor = current?.families.find(f => f.base.model_key === `${prefix}-${generator}-native-1024`)?.base;
  const timings = pipelineMetrics(original, refined, null, null, manifest);
  const nativeMs = pipelineMetrics(anchor, null, null, null, manifest).generation;
  return {original, refined, control, before, standard, scale, highres, timings, nativeMs,
    delta: !highres && timings.total != null && nativeMs > 0 ? (1 - timings.total / nativeMs) * 100 : null};
}

export function workspaceGenerators(cases) {
  return ["flux", "qwen"].filter(g => cases.some(c => c.families.some(f => ["eff","hr"].some(prefix => f.base.model_key.startsWith(`${prefix}-${g}-native-`)))));
}

export function clampPan(point, zoom) {
  if (zoom <= 1) return { x: 0, y: 0 };
  const edge = (zoom - 1) / 2;
  return { x: Math.max(-edge, Math.min(edge, point.x)), y: Math.max(-edge, Math.min(edge, point.y)) };
}
