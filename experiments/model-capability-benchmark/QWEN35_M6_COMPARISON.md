# Qwen 3.5 extension — controlled M6 campaign

Status: implementation prepared for local validation; no physical inference or new
benchmark result is asserted. Extends [the 3.8/4 protocol](QWEN_THINKING_COMPARISON.md).
Keep the M3 Pro historical results intact. Compare configurations, not architecture
in isolation.

## First wave

| New model key | Artifact | Mode | Core cases |
| --- | --- | --- | ---: |
| qwen3.5-0.8b-q4km-compare-off | Q4_K_M | off | 468 |
| qwen3.5-2b-q4km-compare-off | Q4_K_M | off | 468 |
| qwen3.5-4b-q4km-compare-off | Q4_K_M | off | 468 |
| qwen3.5-9b-q4km-compare-off | Q4_K_M | off | 468 |

Start with 4B and 9B, then 0.8B/2B. Total 1,872 core cases. A second wave may
study thinking on and other quantizations, separately.

Use the same physical Apple M6 / 32 GiB, pinned Korgis revision and runtime
binary as qwen-m6-core-01. Stop the Native server, other inference processes and
competing workloads. Reuse the local Korgis registry aliases, no automatic model
downloads. Pin each actual GGUF path/hash, verify provenance/quantization and
record runtime identity. The runtime adapter checks activated alias, path,
SHA256, context 8192, thinking off, show_thinking and concurrency 1; provider
uses the comparison controls, no forced response_format. A locally measured
hash pins the bytes, but does not establish upstream provenance. Retain all
invalid/truncated outputs and failures.

From this directory, with dependencies and local Korgis server prepared:

```bash
bash scripts/run_qwen35_comparison.sh 4  # plan only by default
uv run --frozen --extra dev pytest tests/test_qwen_comparison.py
```

In Korgis, start the already-installed alias on port 1235 with admin API and
no-download (see existing protocol). In a second terminal:

```bash
export QWEN35_GGUF=/absolute/path/to/actual-4B-Q4_K_M.gguf
# Check this against the artifact provenance; record it before inference.
export QWEN35_SHA256="$(shasum -a 256 "$QWEN35_GGUF" | awk '{print $1}')"
PLAN_ONLY=no PROFILE=smoke bash scripts/run_qwen35_comparison.sh 4
# Only after inspecting smoke evidence, actual runtime and host:
PLAN_ONLY=no PROFILE=core CONFIRM_RUN=yes bash scripts/run_qwen35_comparison.sh 4
```

Repeat for 9, 0.8 and 2, resetting the two artifact variables each time. Use a
fresh CAMPAIGN value for reruns, never reuse run IDs. Do not mix the legacy
mathematical-reasoning-v2 capability into the five-capability comparison.

## Acceptance gate before publication

- Five tasks with case counts 154/154/60/60/40, seed 42, temperature 0,
  same prompts, dataset selections, evaluator and generation caps as the M6
  baseline. Compare the full per-capability benchmark signatures, not just
  the case counts; if any mismatch, re-run the relevant reference arms or
  keep the cohort separate. Confirm Korgis host/binary and configuration.
- Review run completeness, requested/effective thinking and any failure or
  leakage. Preserve raw evidence. New keys keep historic model entries intact.
- Compare paired accuracy by capability and latency p50/p95. Use the existing
  paired comparison helper when raw case evidence is available. Report memory
  and resource measures only with documented scope. No universal winner.
- Only after review rebuild the dashboard with
  `uv run --frozen model-bench project --rebuild --export-dashboard` and
  `uv run --frozen model-bench dashboard-build`. Update the editorial asset
  pack from validated results; no synthetic points.

For the local-AI editorial story, the initial questions are whether a smaller
model is sufficient for a narrow workload, how latency changes on the same host,
and whether a quality/cost trade-off is meaningful for a specific use case.
