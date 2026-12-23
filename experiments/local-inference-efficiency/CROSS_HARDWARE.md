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

## Device time series

```bash
python3 device_timeline.py --seconds 60 --interval 1
```

This is a read-only observation, not an inference trigger. Run on the physical
serving host during an independently qualified workload. The sampler uses
one bounded nvidia-smi command per sample on Linux ARM64 and the existing host
memory observer. NVIDIA fields that are unsupported, invalid or missing are
null. macOS currently exposes swap and native memory pressure only; there is
no macOS power claim. Sampled minimum available host memory and peak swap,
temperature and reported power are not exact peaks or per-model allocations.
Sensor readings are device-wide, not AC wall power. Trapezoidal integration
does not bridge missing or excessive gaps; coverage is reported explicitly.

## Concurrent serving screening

Use a small, already qualified, idle model on a dedicated host. Start with one
client; inspect its output and device evidence, check the endpoint idle and
capacity before explicitly advancing to two and then four clients. Do not run
automatic sweeps or simultaneous other benchmarks. Example (replace actual
served ID and quantization with your reviewed deployment):

```bash
python3 concurrency_probe.py --endpoint http://127.0.0.1:8000 \
  --model YOUR_ACTUAL_SERVED_ID --engine vLLM --arm cuda-gb10 \
  --quantization NVFP4 --clients 1 --confirm-qualified-exclusive-runtime
# Only after reviewing the lower stage and checking idle/capacity:
python3 concurrency_probe.py --endpoint http://127.0.0.1:8000 \
  --model YOUR_ACTUAL_SERVED_ID --engine vLLM --arm cuda-gb10 \
  --quantization NVFP4 --clients 2 --confirm-qualified-exclusive-runtime \
  --confirm-lower-concurrency-reviewed
```

Four clients require the same confirmation after the two-client stage.
These flags are operator assertions; they do not prove the configured
checkpoint or enforce a server-side scheduler. Each wave is one request per
client, with fixed versioned public prompts and a 128-token cap. Different
slots have different topics; same client count uses the same slot prompts.
Record the effective server config, verified artifact, cache policy and model
identity separately. Do not infer native throughput, general scaling or p95
from one small wave. Repeat matched waves and review cache effects before
publishing comparisons.

The probe measures total wall time, completion tokens from backend usage,
aggregate tokens per wave second, successful/failed requests, and median
first visible content/elapsed latency. Missing usage or a failed request
prevents an aggregate token-rate claim. A monitor samples the device and
checks memory and swap independently of SSE arrival. Short socket timeouts
and cooperative stop are best effort; closing a connection does not prove
backend cancellation. After any failed/refused run, verify the runtime idle
before proceeding. No inference server lifecycle or memory guard is bypassed.

A GB10 sensor energy/token **estimate** is emitted only for an observed wave,
with a nonzero backend-reported completion count, at least three device
samples and full valid power coverage bracketing the wave. It includes
device idle/base consumption and prompt processing and uses completion
tokens as denominator. No per-process attribution, baseline subtraction or
wall-power claim; unavailable otherwise. Sampling itself adds overhead.

## Local Result Explorer

```bash
python3 lab.py ui
```

Open http://127.0.0.1:8765. The read-only Hardware & serving comparison
section discovers the bounded local cross-hardware reports, with filters for
hardware, engine and model. Native pair bars only use the matching contract;
serving observations and sensor timelines remain separate. Model labels
are short with quantization secondary. Unknown values stay as a dash;
no synthetic results. Existing Qwen4 diagnostics remain intact. This is
the local lab explorer, not the published React dashboard or MCB frontier.
The public dashboard still needs a reviewed evidence promotion.

## Next qualification gates

1. First physical GB10 runner/preflight and small native canary.
2. Native matched repetitions and actual context scaling.
3. Physically qualify the device observer, power sensor and sampling overhead;
   exact peak unified memory and per-process energy remain unavailable.
4. Physically qualify the bounded 1/2/4-client waves and cancellation.
5. Curate matched cross-hardware cohorts into the public Result Explorer;
   local explorer support is implemented, public promotion remains pending.
6. Use MCB for quality; join only compatible artifact/workload identities.

No central physical workflow is activated by this change. Local-runner-infra
owns runner enrollment, allowlisted exact-source execution and exclusivity.
