# Qwen 3.5 extension — controlled M6 campaign

Status: implementation prepared for local validation; no physical inference or new
benchmark result is asserted. Extends [the 3.8/4 protocol](QWEN_THINKING_COMPARISON.md).
Keep the M3 Pro historical results intact. Compare configurations, not architecture
in isolation.

## Paired thinking campaign

| New model key | Artifact | Mode | Core cases |
| --- | --- | --- | ---: |
| qwen3.5-0.8b-q4km-compare-off | Q4_K_M | off | 468 |
| qwen3.5-2b-q4km-compare-off | Q4_K_M | off | 468 |
| qwen3.5-4b-q4km-compare-off | Q4_K_M | off | 468 |
| qwen3.5-9b-q4km-compare-off | Q4_K_M | off | 468 |

Each OFF key has a matching `-compare-on` key using the same runtime alias,
artifact and core profile. Start with 4B and 9B, then 2B and 0.8B. Total 3,744
core cases (1,872 in each mode). Keep other quantizations separate. Thinking
ON uses the same total completion caps as OFF; truncations remain invalid
observations, not silently retried. No separate reasoning budget is asserted.

Use the same physical Apple M6 / 32 GiB, pinned Korgis revision and runtime
binary as qwen-m6-core-01. Stop the Native server, other inference processes and
competing workloads. Reuse the local Korgis registry aliases, no automatic model
downloads. Pin each actual GGUF path/hash, verify provenance/quantization and
record runtime identity. The runtime adapter checks activated alias, path,
SHA256, context 8192, requested thinking mode, show_thinking and concurrency 1; provider
uses the comparison controls, no forced response_format. A locally measured
hash pins the bytes, but does not establish upstream provenance. Retain all
invalid/truncated outputs and failures.

From this directory, with dependencies and local Korgis server prepared:

```bash
bash scripts/run_qwen35_comparison.sh 4 off  # plan only by default
bash scripts/run_qwen35_comparison.sh 4 on
uv run --frozen --extra dev pytest tests/test_qwen_comparison.py
```

In Korgis, start the already-installed alias on port 1235 with admin API and
no-download (see existing protocol). In a second terminal:

```bash
export QWEN35_GGUF=/absolute/path/to/actual-4B-Q4_K_M.gguf
# Check this against the artifact provenance; record it before inference.
export QWEN35_SHA256="$(shasum -a 256 "$QWEN35_GGUF" | awk '{print $1}')"
PLAN_ONLY=no PROFILE=smoke bash scripts/run_qwen35_comparison.sh 4 off
PLAN_ONLY=no PROFILE=smoke bash scripts/run_qwen35_comparison.sh 4 on
# Only after inspecting smoke evidence, actual runtime and host:
PLAN_ONLY=no PROFILE=core CONFIRM_RUN=yes bash scripts/run_qwen35_comparison.sh 4 off
PLAN_ONLY=no PROFILE=core CONFIRM_RUN=yes bash scripts/run_qwen35_comparison.sh 4 on
```

Repeat for 9, 2 and 0.8 in both modes, resetting the two artifact variables each time. Use a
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

## Sequential local batch

With the pinned Korgis server already running, admin API enabled, response cache
disabled, and no competing inference, run `bash scripts/run_qwen35_pair_batch.sh`
for the first-wave smoke plan. To execute: `PLAN_ONLY=no PROFILE=smoke bash
scripts/run_qwen35_pair_batch.sh 4 9`. After reviewing all smoke evidence, use
`PLAN_ONLY=no PROFILE=core CONFIRM_RUN=yes bash scripts/run_qwen35_pair_batch.sh 4 9`.
The current batch uses pinned Unsloth hashes for 2B/4B/9B, and stops on a nonzero runner exit. See the updated Unsloth instructions below. The 0.8B requires a registered local alias and provenance-verified `QWEN35_08B_GGUF` / `QWEN35_08B_SHA256`. No downloads or
remote execution are authorized by the script. Core acceptance still requires
reviewing actual evidence; the batch does not certify publication readiness.

## Live progress (read-only)

The normal MCB renderer now keeps cumulative run counters alongside current-task
progress. For the entire paired campaign, including the already-running Terminal
session, use the standard-library-only observer in a separate terminal:

```bash
cd ~/Projects/experiments
git fetch origin experiment/qwen35-m6-comparison
git show FETCH_HEAD:experiments/model-capability-benchmark/scripts/watch_qwen35_progress.py > /tmp/watch_qwen35_progress.py
python3 /tmp/watch_qwen35_progress.py "$HOME/Library/Application Support/Experiments/qwen35-m6/qwen35-smoke-20261215-01"
```

The viewer reads persisted events and the session status; it never restarts a
benchmark, loads models, writes evidence or changes the runner. Ctrl+C exits only
the viewer. For a core campaign specify `--profile core`; for a normal MCB
checkout pass its directory and `--campaign CAMPAIGN`. Specify `--sizes 4 9 2
0.8` for all eight arms. Non-interactive output is a plain snapshot; use
`--once` to print a single snapshot. Planned totals are configured upper bounds
until actual task events supply their observed selections. A case that completes
with an invalid response is counted as processed, not as a correct answer.
The current-task ETA uses at least three observed case durations, not an
extrapolation across different models or thinking modes. A failed or partial
run is never presented as accepted evidence.

## Verified Unsloth artifacts (December 15, 2026)

The local owner inventory contains the 2B, 4B and 9B Unsloth Q4_K_M files.
Their SHA256 values match the upstream pinned file revisions in
`korgis-qwen35-unsloth.yaml`. These supersede the earlier LM Studio Community
artifact assumption for the new local campaign; old evidence remains untouched.
The 0.8B artifact remains unqualified. The older central workflows are pinned
to their original source and must not be used for this new Unsloth cohort.

Start a fresh local Korgis process with the MCB overlay, no downloads, no response
cache, and the same Metal settings for all arms:

```bash
cd ~/Projects/experiments/korgis
export LOCAL_LLM_REGISTRY_PATHS="$HOME/Projects/experiments/experiments/model-capability-benchmark/korgis-qwen35-unsloth.yaml"
export LOCAL_LLM_SERVER_GPU_LAYERS=all
export LOCAL_LLM_SERVER_FIT=false
export LOCAL_LLM_N_THREADS="$(sysctl -n hw.logicalcpu)"
uv run --frozen local-llm serve --model qwen3.5-4b-q4km --backend llama_server \
  --host 127.0.0.1 --port 1235 --enable-admin-api --no-download --inference-cache-max-entries 0
```

With the server running, run from the MCB directory:

```bash
export CAMPAIGN="qwen35-m6-unsloth-core-$(date +%Y%m%d-%H%M%S)"
echo "$CAMPAIGN" > /tmp/qwen35-core-campaign
PLAN_ONLY=no PROFILE=smoke bash scripts/run_qwen35_pair_batch.sh 4 9 2
# Only after successful smoke evidence, use a fresh campaign ID:
export CAMPAIGN="qwen35-m6-unsloth-core-$(date +%Y%m%d-%H%M%S)"
echo "$CAMPAIGN" > /tmp/qwen35-core-campaign
PLAN_ONLY=no PROFILE=core CONFIRM_RUN=yes caffeinate -i bash scripts/run_qwen35_pair_batch.sh 4 9 2
```

The batch now preactivates the alias before each arm (the preceding run may
unload the last resident model), uses the pinned hashes and defaults to the
owner's local-llm paths, and stops on a nonzero exit. The actual activated
path must match; a user registry override is not silently accepted.
Six core arms total 2,808 configured cases. Progress:
`python3 scripts/watch_qwen35_progress.py . --profile core --campaign "$(cat /tmp/qwen35-core-campaign)" --sizes 4 9 2`.


## Inspect current results without inference

The launcher already assigns separate model keys and model signatures to each
mode. The registry alias is shared; do not group by runtime alias or base model
ID. The dashboard renders the explicit comparison keys as Qwen 3.5 + size +
quantization + thinking mode. Legacy keys without explicit mode remain unknown.

After the campaign finishes, from the benchmark directory:

```bash
uv run --frozen model-bench project --rebuild --export-dashboard
python3 scripts/inspect_qwen35_projection.py --campaign "$(cat /tmp/qwen35-core-campaign)"
uv run --frozen model-bench dashboard-build
open results/analytics/dashboard.html
```

The inspector prints requested mode, signature, planned/completed/failed case
counts, projected CURRENT capabilities for each run, and whether the model
signature is represented in the decision summary. It never writes raw evidence.
A missing or partial arm is not a measured zero or a completed result. CURRENT
continues to require completed capability evidence, and later partial attempts
do not displace a prior completed one. Review Runs for excluded or older arms.
The Thinking filter is available in Overview, Models, Compare and Frontier;
the ON filter includes explicit native effort levels. Use All modes to compare
ON and OFF side by side. Do not publish a rebuilt snapshot if historical local
run evidence is missing.
