# Metal versus CUDA — cross-hardware efficiency campaign

Status: implementation preview; no real GB10 measurements. Existing Qwen4
guarded-loader experiments remain unchanged. The native import and external
HTTP diagnostic are separate evidence scopes, neither feeds canonical quality
rankings or the existing Qwen4 history.

## Day one: controlled native throughput

Use the same verified small GGUF (Qwen3.5 4B Q4_K_M canary) on both machines,
same upstream commit, reviewed build options, cache types, batch/ubatch,
threads, attention and requested GPU offload. Record actual backend offload logs
and binary digest independently. Do not start with the 35 GB Qwen4 bundle on
the 32 GiB Mac; existing streaming/cache experiments are a separate cohort.

```bash
python3 cross_hardware.py plan --profile canary
```

This prints a command template only, based on the upstream
[llama-bench documentation](https://github.com/ggml-org/llama.cpp/blob/master/tools/llama-bench/README.md).
Review exact binary flags, available memory, swap, device, model digest and
exclusive host use before running any native command. The operator owns the
physical admission and supervision; this importer never starts inference.
Stop if admission refuses, pressure rises, or other work is running.
Do not start a second model concurrently. No automatic retries.

| Profile | Prompt sizes | Generation | Context depths | Repeats |
|---|---|---|---|---|
| canary | 128, 512 | 128 | 0 | 3 |
| context | 512, 2048 | 128 | 0, 2048, 8192 | 5 |

The context profile is deferred until both hosts pass the canary and each
context fits. Synthetic pp/tg tests are not conversational latency or quality.
Use the same workload matrix and repeat count. Store raw native JSON and
startup logs privately. Do not infer native throughput from SSE chunks.

## Import and compare

Prepare a separate operator-reviewed receipt for each completed arm:

```json
{
  "arm": "metal",
  "profile": "canary",
  "model": "Qwen/Qwen3.5-4B",
  "quantization": "Q4_K_M",
  "source_commit": "REPLACE_WITH_EXACT_40_HEX",
  "binary_sha256": "REPLACE_WITH_EXACT_64_HEX",
  "artifact_manifest_sha256": "REPLACE_WITH_EXACT_64_HEX",
  "reviewed_exclusive_run": true,
  "reviewed_full_offload": true
}
```

The other arm is `cuda-gb10`. Hash the same canonical ordered weight manifest
for both arms; different binary digests are expected. The receipt fields are
operator assertions backed by separately retained evidence, not proof by
the importer. It validates build-commit prefix, reported backend/GPU,
workload completeness, repetitions and effective config fields. It strips
raw native paths and does not claim independent identity verification.

```bash
python3 cross_hardware.py import-native metal.json metal-receipt.json
python3 cross_hardware.py import-native cuda.json cuda-receipt.json
python3 cross_hardware.py compare results/cross-hardware/METAL_RUN.json \
  results/cross-hardware/CUDA_RUN.json
```

Report median, mean and sample standard deviation from native repetitions.
Comparison produces descriptive CUDA/Metal ratios only for matched rows,
artifact manifest, upstream commit and settings. Hardware-specific backend
build flags and effective offload still require review; no ranking from
unmatched inputs. No artificial memory or energy values.

## HTTP latency diagnostic (separate)

Run on the actual serving host with an already qualified, idle, loopback-only
endpoint, a small model, verified headroom, one operator and no concurrent
jobs. The helper does not load/unload models, start services or retry.

```bash
python3 stream_probe.py --endpoint http://127.0.0.1:1235 \
  --model YOUR_ACTUAL_SERVED_ID --confirm-qualified-exclusive-runtime
```

The fixed public prompt and 128 output-token cap measure first nonempty
content event and first reasoning event separately, elapsed request time,
provider-reported token counts and completion tokens divided by total
elapsed time. They are not native TTFT/decode rate. Missing usage stays null.
The diagnostic checks memory/swap before and during event processing,
uses short socket timeouts and a best-effort 60-second event-loop budget;
a socket read can delay the next guard and closing the connection is not
proof of GPU cancellation. If it refuses or times out, verify the external
runtime is idle before any further request. No raw text or prompts are saved.
A single observation does not establish a performance baseline.

## Next qualification gates

1. First physical GB10 runner/preflight and small native canary.
2. Native matched repetitions and actual context scaling.
3. Dedicated time-series observer for device power and memory: distinguish
   NVIDIA sensor readings, host available memory and process RSS. Integrate
   only qualified power samples; no wall-power or per-process energy claim.
4. Qualified concurrent endpoint workload (bounded 1/2/4 clients) and
   cancellation; keep separate from single-request native throughput.
5. Curate matched cross-hardware cohorts into the public Result Explorer.
   Current JSON results are isolated, not yet rendered by that dashboard.
6. Use MCB for quality; join only compatible artifact/workload identities.

No central physical workflow is activated by this change. Local-runner-infra
owns runner enrollment, allowlisted exact-source execution and exclusivity.
