import assert from "node:assert/strict";
import test from "node:test";

import { groupPromptFamilies, humanModelLabel, resolveBaseModelKey } from "./family-grouping.js";

test("groups paired FLUX and Qwen base models with their Kandinsky ImageSR refiners", () => {
  const manifest = {
    requested_models: {
      model_keys: [
        "flux-3-image-klein-gguf-q5km",
        "flux-3-image-klein-gguf-q5km+kandinsky-sr-x1",
        "qwen-image-2.1-turbo-gguf-q4km",
        "qwen-image-2.1-turbo-kandinsky-sr-x1",
      ],
    },
    parameters: {
      benchmark_mapping: {
        "qwen-image-2.1-turbo-kandinsky-sr-x1": {
          base_model: "qwen-image-2.1-turbo-gguf-q4km",
        },
      },
    },
  };

  const rows = [
    { model_key: "qwen-image-2.1-turbo-kandinsky-sr-x1", provider_metadata: {} },
    { model_key: "flux-3-image-klein-gguf-q5km", provider_metadata: {} },
    {
      model_key: "flux-3-image-klein-gguf-q5km+kandinsky-sr-x1",
      provider_metadata: { kandinsky_imagesr: { base_model_key: "flux-3-image-klein-gguf-q5km" } },
    },
    { model_key: "qwen-image-2.1-turbo-gguf-q4km", provider_metadata: {} },
  ];

  const grouped = groupPromptFamilies(rows, manifest);
  assert.equal(grouped.hasPairedFamilies, true);
  assert.equal(grouped.families.length, 2);
  assert.equal(grouped.families[0].baseKey, "flux-3-image-klein-gguf-q5km");
  assert.equal(grouped.families[0].label, "FLUX.3 Image Klein (Q5_K_M)");
  assert.deepEqual(
    grouped.families[0].refiners.map((r) => r.model_key),
    ["flux-3-image-klein-gguf-q5km+kandinsky-sr-x1"],
  );
  assert.equal(grouped.families[1].baseKey, "qwen-image-2.1-turbo-gguf-q4km");
  assert.deepEqual(
    grouped.families[1].refiners.map((r) => r.model_key),
    ["qwen-image-2.1-turbo-kandinsky-sr-x1"],
  );
});

test("keeps standalone showcase columns ungrouped when referenced base model is absent", () => {
  const manifest = {
    requested_models: {
      model_keys: ["01-baseline", "02-kandinsky-sr-c4", "03-kandinsky-sr-c7", "04-reference-1k"],
    },
  };
  const rows = [
    { model_key: "01-baseline", provider_metadata: {} },
    {
      model_key: "02-kandinsky-sr-c4",
      provider_metadata: { kandinsky_imagesr: { base_model_key: "flux-3-image-klein-gguf-q5km" } },
    },
    {
      model_key: "03-kandinsky-sr-c7",
      provider_metadata: { kandinsky_imagesr: { base_model_key: "flux-3-image-klein-gguf-q5km" } },
    },
    { model_key: "04-reference-1k", provider_metadata: {} },
  ];

  const grouped = groupPromptFamilies(rows, manifest);
  assert.equal(grouped.hasPairedFamilies, false);
  assert.equal(grouped.families.length, 4);
  assert.deepEqual(
    grouped.families.map((f) => f.baseKey),
    ["01-baseline", "02-kandinsky-sr-c4", "03-kandinsky-sr-c7", "04-reference-1k"],
  );
});

test("resolves multiple refiners deterministically and derives fallback labels", () => {
  const rows = [
    { model_key: "base-a", provider_metadata: {} },
    { model_key: "ref-z", provider_metadata: { kandinsky_imagesr: { base_model_key: "base-a" } } },
    { model_key: "ref-a", provider_metadata: { kandinsky_imagesr: { base_model_key: "base-a" } } },
  ];
  assert.equal(resolveBaseModelKey({ model_key: "foo+kandinsky-sr-x1" }, {}), "foo");
  assert.equal(humanModelLabel("custom-model", {}), "custom-model");

  const grouped = groupPromptFamilies(rows, {});
  assert.equal(grouped.hasPairedFamilies, true);
  assert.equal(grouped.hasUpscaling, false);
  assert.deepEqual(
    grouped.families[0].refiners.map((r) => r.model_key),
    ["ref-a", "ref-z"],
  );
});

test("resolves x2 and x4 upscaling suffixes, numeric sort order, and Base labels", () => {
  const rows = [
    {
      model_key: "flux-3-image-klein-256+kandinsky-sr-x4",
      provider_metadata: { kandinsky_imagesr: { upscale_factor: 4 } },
    },
    {
      model_key: "flux-3-image-klein-256+kandinsky-sr-x2",
      provider_metadata: { kandinsky_imagesr: { upscale_factor: 2 } },
    },
    { model_key: "flux-3-image-klein-256", provider_metadata: {} },
    { model_key: "qwen-image-2.1-turbo-256", provider_metadata: {} },
    {
      model_key: "qwen-image-2.1-turbo-256+kandinsky-sr-x2",
      provider_metadata: { kandinsky_imagesr: { upscale_factor: 2 } },
    },
  ];
  assert.equal(resolveBaseModelKey(rows[0], {}), "flux-3-image-klein-256");
  assert.equal(humanModelLabel("flux-3-image-klein-256", {}), "FLUX.3 Image Klein · Base 256×256");
  assert.equal(humanModelLabel("qwen-image-2.1-turbo-256", {}), "Qwen Image 2.1 Turbo · Base 256×256");

  const grouped = groupPromptFamilies(rows, {});
  assert.equal(grouped.hasPairedFamilies, true);
  assert.equal(grouped.hasUpscaling, true);
  assert.deepEqual(
    grouped.families[0].refiners.map((r) => r.model_key),
    [
      "flux-3-image-klein-256+kandinsky-sr-x2",
      "flux-3-image-klein-256+kandinsky-sr-x4",
    ],
  );
});
