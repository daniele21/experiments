import { pipelineMetrics, selectVariant } from "./studio-model.js";

export function impactReference(family, mode, scale) {
  // Do not substitute an original when the selected control is missing.
  if (mode === "lanczos" && scale !== 1) return { row: family.baseline ?? null, label: "Lanczos", sameResolution: true };
  return { row: family.base, label: "Original", sameResolution: scale === 1 };
}

export function nativePixelShare(input, output) {
  if (!input?.w || !input?.h || !output?.w || !output?.h) return null;
  return input.w * input.h / (output.w * output.h) * 100;
}

export function efficiencyMatrix(current, manifest, hidden = [], control = "kandinsky", variants = {}, enhance1k = false) {
  const mapping = manifest?.parameters?.benchmark_mapping ?? {};
  const groups = new Map();
  for (const f of current?.families ?? []) {
    const spec = mapping[f.base.model_key];
    if (!spec?.efficiency || spec.treatment !== "native" || ![256,512,1024].includes(spec.native_size)) continue;
    const generator = f.base.model_key.split("-")[1];
    if (!groups.has(generator)) groups.set(generator, { id: generator, label: f.label.replace(/ · \d+²$/, ""), sources: new Map() });
    groups.get(generator).sources.set(spec.native_size, f);
  }
  return [...groups.values()].map(g => {
    const anchor = g.sources.get(1024);
    const anchorMs = pipelineMetrics(anchor?.base, null, null, null, manifest).generation;
    const cells = [1024,512,256].map(size => {
      const f = g.sources.get(size);
      if (!f || hidden.includes(f.base.model_key)) return {size, row: null, reason: f ? "Hidden by model filter" : "Source not run"};
      const scale = 1024/size;
      const refined = size !== 1024 || control === "kandinsky" && enhance1k;
      const row = !refined ? f.base : control === "lanczos"
        ? f.baselines?.find(r => mapping[r.model_key]?.upscale_factor === scale)
        : selectVariant(f, scale, manifest, variants[current.id+":"+f.id+":"+scale]);
      const metrics = pipelineMetrics(f.base, refined ? row : null, null, null, manifest);
      const total = refined ? metrics.total : metrics.generation;
      return { size, row: row ?? null, total, pixelShare: size*size/1024**2*100,
        delta: total != null && anchorMs > 0 ? (1-total/anchorMs)*100 : null };
    });
    return { id:g.id, label:g.label, cells };
  });
}
