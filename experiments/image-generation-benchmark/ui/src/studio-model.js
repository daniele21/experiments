import { humanModelLabel, resolveBaseModelKey, resolveUpscaleFactor } from "./family-grouping.js";

export function buildCases(rows, manifest) {
  const cases = new Map();
  for (const row of rows ?? []) {
    const sample = Number(row.sample_index ?? 0);
    const id = JSON.stringify([row.prompt_id, sample]);
    if (!cases.has(id)) cases.set(id, { id, sample, promptId: row.prompt_id, category: row.category, prompt: row.prompt, rows: [] });
    cases.get(id).rows.push(row);
  }
  return [...cases.values()].map(item => {
    const bases = item.rows.filter(row => !resolveBaseModelKey(row, manifest));
    const families = bases.map((base, index) => ({ id: base.model_key + ":" + index, base, label: humanModelLabel(base.model_key, manifest), refiners: [], baselines: [] }));
    const standalone = [];
    for (const row of item.rows) {
      const key = resolveBaseModelKey(row, manifest);
      if (!key) continue;
      const source = row.provider_metadata?.kandinsky_imagesr?.source_artifact_id ?? row.provider_metadata?.interpolation?.source_artifact_id;
      const spec = manifest?.parameters?.benchmark_mapping?.[row.model_key] ?? {};
      const isBaseline = spec.treatment === "lanczos" || row.provider_metadata?.interpolation?.method === "lanczos";
      const matches = families.filter(f => f.base.model_key === key && (!source || f.base.artifact_id === source));
      if (matches.length === 1 && (!(spec.efficiency || spec.highres) || !row.valid || source)) (isBaseline ? matches[0].baselines : matches[0].refiners).push(row);
      else standalone.push(row);
    }
    const order = manifest?.requested_models?.model_keys ?? [];
    const rank = key => order.includes(key) ? order.indexOf(key) : Infinity;
    families.sort((a,b) => rank(a.base.model_key) - rank(b.base.model_key) || a.label.localeCompare(b.label));
    return { ...item, families, standalone, scales: [...new Set(families.flatMap(f => [...f.refiners,...f.baselines].map(r => resolveUpscaleFactor(r, manifest))))].sort((a,b)=>a-b) };
  });
}
export function variantsFor(family, scale, manifest) {
  return family.refiners.filter(r => resolveUpscaleFactor(r, manifest) === scale).sort((a,b) => Number(a.provider_metadata?.kandinsky_imagesr?.creativity ?? 0) - Number(b.provider_metadata?.kandinsky_imagesr?.creativity ?? 0) || a.model_key.localeCompare(b.model_key));
}
export function selectVariant(family, scale, manifest, key) {
  const variants = variantsFor(family, scale, manifest);
  return key ? variants.find(r => r.model_key === key) ?? null : variants[0] ?? null;
}
export function selectBaseline(family, scale, manifest) {
  return family.baselines?.find(r => resolveUpscaleFactor(r, manifest) === scale) ?? null;
}
export function dimensions(row) {
  const md = row?.provider_metadata ?? {};
  const sr = md.kandinsky_imagesr ?? {};
  const candidates = [[sr.output_width,sr.output_height],[md.image_dimensions?.width,md.image_dimensions?.height],[md.korgis?.width,md.korgis?.height]];
  for (const [w,h] of candidates) if (Number(w)>0 && Number(h)>0) return {w:Number(w),h:Number(h)};
  return null;
}
export function inputLabel(row, manifest) {
  const config = row?.generation_config ?? {};
  const mapping = manifest?.parameters?.benchmark_mapping?.[row?.model_key] ?? {};
  if (config.source_model_key || mapping.source_model_key) return "Downsampled input";
  if (row?.model_key === "01-baseline" || row?.provider_id === "showcase-baseline") return "Conventional baseline";
  if (row?.model_key === "04-reference-1k") return "Reference";
  return "Original output";
}
export function pipelineMetrics(base, refined, baseDims, srDims, manifest) {
  const ms = row => row?.valid && row.latency_ms != null && row.latency_ms !== "" && Number.isFinite(Number(row.latency_ms)) && Number(row.latency_ms)>=0 ? Number(row.latency_ms) : null;
  const generation = inputLabel(base,manifest) === "Original output" ? ms(base) : null;
  const refinement = ms(refined);
  return { generation, refinement, total: generation !== null && refinement !== null ? generation+refinement : null,
    pixelGain: baseDims?.w && baseDims?.h && srDims?.w && srDims?.h ? srDims.w*srDims.h/(baseDims.w*baseDims.h) : null };
}
