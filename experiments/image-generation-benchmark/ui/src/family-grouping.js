const MODEL_LABELS = {
  "flux-3-image-klein-gguf-q5km": "FLUX.3 Image Klein (Q5_K_M)",
  "qwen-image-2.1-turbo-gguf-q4km": "Qwen Image 2.1 Turbo (Q4_K_M)",
  "qwen-image-2.1-local-gguf-q4km": "Qwen Image 2.1 (Q4_K_M)",
  "qwen-image-2.1-local": "Qwen Image 2.1 (MLX Q8)",
  "openai-sunburst": "GPT Image · Sunburst",
  "gemini-pro-image": "Gemini 3 Pro Image",
};

const REFINER_SUFFIX_RE = /\+kandinsky-sr-x\d+$/;

export function humanModelLabel(modelKey, manifest) {
  const efficiency = /^(?:eff|hr)-(flux|qwen)-native-(256|512|1024)(?:-(sr[124]|lanczos))?$/.exec(String(modelKey||""));
  if (efficiency) {
    const [, generator, size, method] = efficiency;
    const model = generator === "flux" ? "FLUX.3 Klein" : "Qwen Image 2.1 Turbo";
    const treatment = method === "lanczos" ? " + Lanczos" : method ? " + Kandinsky ×"+method.slice(2) : "";
    return model+" · "+size+"²"+treatment;
  }
  if (MODEL_LABELS[modelKey]) return MODEL_LABELS[modelKey];
  const fluxMatch = /^flux-3-image-klein-(\d+)$/.exec(String(modelKey || ""));
  if (fluxMatch) {
    return `FLUX.3 Image Klein · Base ${fluxMatch[1]}×${fluxMatch[1]}`;
  }
  const qwenMatch = /^qwen-image-2\.1-turbo-(\d+)$/.exec(String(modelKey || ""));
  if (qwenMatch) {
    return `Qwen Image 2.1 Turbo · Base ${qwenMatch[1]}×${qwenMatch[1]}`;
  }
  const mapping = manifest?.parameters?.benchmark_mapping?.[modelKey];
  if (mapping?.family && mapping?.quantization) {
    return `${mapping.family} (${mapping.quantization})`;
  }
  return modelKey;
}

export function resolveBaseModelKey(row, manifest) {
  const fromMeta = row?.provider_metadata?.kandinsky_imagesr?.base_model_key;
  if (typeof fromMeta === "string" && fromMeta.trim()) {
    return fromMeta.trim();
  }
  const fromMapping = manifest?.parameters?.benchmark_mapping?.[row?.model_key]?.base_model;
  if (typeof fromMapping === "string" && fromMapping.trim()) {
    return fromMapping.trim();
  }
  if (typeof row?.model_key === "string" && REFINER_SUFFIX_RE.test(row.model_key)) {
    return row.model_key.replace(REFINER_SUFFIX_RE, "");
  }
  return null;
}

export function resolveUpscaleFactor(row, manifest) {
  const fromMeta = row?.provider_metadata?.kandinsky_imagesr?.upscale_factor;
  if (fromMeta != null && Number.isFinite(Number(fromMeta))) {
    return Number(fromMeta);
  }
  const fromMapping = manifest?.parameters?.benchmark_mapping?.[row?.model_key]?.upscale_factor;
  if (fromMapping != null && Number.isFinite(Number(fromMapping))) {
    return Number(fromMapping);
  }
  const suffixMatch = /-x(\d+)$/.exec(String(row?.model_key || ""));
  return suffixMatch ? Number(suffixMatch[1]) : 1;
}

export function groupPromptFamilies(promptRows, manifest) {
  const rows = Array.isArray(promptRows) ? promptRows : [];
  const presentKeys = new Set(rows.map((row) => row.model_key));
  const requestedOrder = manifest?.requested_models?.model_keys ?? [];
  const orderIndex = new Map(requestedOrder.map((key, index) => [key, index]));

  const refinersByBase = new Map();
  const baseRows = [];

  for (const row of rows) {
    const baseKey = resolveBaseModelKey(row, manifest);
    if (baseKey && presentKeys.has(baseKey) && baseKey !== row.model_key) {
      if (!refinersByBase.has(baseKey)) refinersByBase.set(baseKey, []);
      refinersByBase.get(baseKey).push(row);
    } else {
      baseRows.push(row);
    }
  }

  baseRows.sort((a, b) => {
    const idxA = orderIndex.has(a.model_key) ? orderIndex.get(a.model_key) : Number.MAX_SAFE_INTEGER;
    const idxB = orderIndex.has(b.model_key) ? orderIndex.get(b.model_key) : Number.MAX_SAFE_INTEGER;
    if (idxA !== idxB) return idxA - idxB;
    return String(a.model_key).localeCompare(String(b.model_key));
  });

  const families = baseRows.map((baseRow) => ({
    baseKey: baseRow.model_key,
    label: humanModelLabel(baseRow.model_key, manifest),
    baseRow,
    refiners: (refinersByBase.get(baseRow.model_key) ?? [])
      .slice()
      .sort((a, b) => {
        const scaleA = resolveUpscaleFactor(a, manifest);
        const scaleB = resolveUpscaleFactor(b, manifest);
        if (scaleA !== scaleB) return scaleA - scaleB;
        const creatA = Number(a?.provider_metadata?.kandinsky_imagesr?.creativity ?? 0);
        const creatB = Number(b?.provider_metadata?.kandinsky_imagesr?.creativity ?? 0);
        if (creatA !== creatB) return creatA - creatB;
        return String(a.model_key).localeCompare(String(b.model_key));
      }),
  }));

  const hasPairedFamilies = families.some((family) => family.refiners.length > 0);
  const hasUpscaling = families.some((family) =>
    family.refiners.some((refiner) => resolveUpscaleFactor(refiner, manifest) > 1),
  );

  return {
    hasPairedFamilies,
    hasUpscaling,
    families,
  };
}
