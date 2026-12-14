# DGX Spark GB10 — first benchmark campaign

Status: prepared; no representative GB10 results. Scope: one qualified
external Korgis endpoint, same MCB suite and model keys as Mac where possible.
No runtime implementation or automated model downloads in Experiments.

## P0: baseline

| Order | Model key | Purpose |
| --- | --- | --- |
| 1 | qwen3.5-4b-q4km | Small canary |
| 2 | qwen3.8-27b-q40 | Matched Mac/GB10 artifact |
| 3 | qwen3.8-27b-ud-q4km | Second matched quantization |
| 4 | Qwen4 35B-A3B | Pending matching CUDA profile and verified shard manifest |
| 5 | GPT-OSS 120B | Pending registered artifact/engine/capacity |
| 6 | DeepSeek Flash and GLM Flash | Pending exact model/quantization, engine and capacity |

Do not reuse the Qwen4 native or DwarfStar alias for a different CUDA runtime.
No invented artifact hashes or sizes. Candidate large models are research targets,
not supported registry entries.

## Procedure

Use Korgis's [GB10 qualification guide](https://github.com/daniele21/korgis/blob/feat/dgx-spark-gb10-preview/docs/dgx-spark.md).
Start the selected, verified resident model using Korgis on loopback with admin
API enabled (required by the existing MCB lifecycle). Verify actual CUDA offload,
capacity, exclusive use and cleanup before inference. No guard bypass.

Install the normal locked MCB environment; actual Linux ARM64 dependency
availability remains a physical installation gate. From this directory:

```bash
bash scripts/gb10_campaign.sh plan qwen3.5-4b-q4km structured-output
export GB10_CONFIRM_EXCLUSIVE=1
bash scripts/gb10_campaign.sh smoke qwen3.5-4b-q4km structured-output
bash scripts/gb10_campaign.sh estimate qwen3.5-4b-q4km structured-output
# Only after inspecting smoke and estimate and rechecking the resident model:
export GB10_CONFIRM_SMOKE_AND_ESTIMATE=1
bash scripts/gb10_campaign.sh core qwen3.5-4b-q4km structured-output
```

Re-establish resident identity if the benchmark releases the model. The helper
fails closed on absent or partial GB10 runtime identity. Its confirmation flags
are operator assertions, not a proof of device safety. Prefer running the client
on Spark; Mac via SSH tunnel is suitable for quality but includes network
latency. Keep server and client location explicit.

Repeat for qa-abstention, mathematical-reasoning, intent-classification and
oos-calibration, following the normal model-by-model procedure (468 core cases
total). Preserve each immutable run. Smoke remains under results/scratch.
Use the normal MCB projector and dashboard; do not merge Mac and Spark arms
through consolidation. Use the existing hardware/execution fingerprints instead
of inventing a second provider ID for the same Korgis interface.

## Measurement and acceptance

Compare exact source revisions, GGUF bytes/shards, context, thinking, sampling,
case hashes, output limits, warmup and engine versions. Keep hardware as the
intentional variable in matched comparisons. Track per-capability quality, error
rate, observed latency and resource provenance. RSS is not total UMA or GPU
memory. Native prefill/decode, power and thermal metrics require separate
qualified Local Inference Efficiency measurements; do not infer them from
HTTP latency or response chunks. Keep native efficiency work independent.

The suite's existing local hard time guardrails may refuse larger reasoning
models. Record refusals; use a distinct explicitly reviewed budget lineage
rather than silently changing the canonical comparison.
