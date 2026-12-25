# Model Capability Benchmark

For day-to-day execution, start with **[HOW_TO_USE.md](HOW_TO_USE.md)**. It describes the recommended model-by-model flow: preflight → estimate → scratch smoke → canonical core verticals → projection → comparison → share rendering.

**Advanced v2:** [96 challenging cases, 48-case Quick screening and deterministic coding](ADVANCED_V2.md). Independent lineage, local inference, no paid judge.


A reusable benchmark suite for comparing local and API-hosted models across multiple
capabilities, datasets and evaluators.

The suite is being built on top of the shared `benchmark-core` package extracted from
`jev-vs-llm`.

For controlled Korgis llama.cpp v0.3/v1 **external endpoint** release regression,
see [Korgis llama v1 comparison protocol](KORGIS_LLAMA_V1_ENDPOINT_REGRESSION.md).
This protocol is not a completed measurement or a hardware-safety attestation.

## Publisher-recommended sampling (explicit opt-in)

Use `--sampling-policy model-card` with `run` (one reviewed model per run) or
`sweep`. The checked-in [model-card catalog](model-card-sampling.json) records
the publisher source, retrieval date, revision when known, task/mode scope,
explicit settings and exact model aliases. Unreviewed aliases fail closed. No
settings are inferred from the family name. Omitted sampling settings still
use the runtime defaults rather than guesses; metadata lists them explicitly.

`legacy` remains the default to preserve historical results. Model-card runs
retain the suite's dataset, seed, correction/evaluation policy and resource
limits, while explicit inference settings receive a separate configuration ID
and are included in run signatures. Do not mix controlled historical scores
with publisher-sampling performance as if they were unchanged.

For the Qwen reasoning experiment, use the same policy for qualification and
the sweep; sampling stays constant while reasoning budgets change:

```bash
CAMPAIGN=qwen38-model-card-budget-v1
python3 scripts/qualify_qwen_reasoning_budget.py \
  --sampling-policy model-card --budgets 64,128,256,512 \
  --output "results/scratch/$CAMPAIGN/qualification.json" && \
uv run --frozen model-bench --suite advanced sweep \
  --sampling-policy model-card --model qwen3.8-27b-ud-q4km-compare-on \
  --reasoning-budgets 64,128,256,512 --profile smoke \
  --run-group "$CAMPAIGN" --progress
```

Add `--plan-only` to a sweep to see its requested settings and card
provenance without inference. The initial coverage is 22 reviewed Korgis
aliases (explicit Qwen modes, Muse Glimmer and LiquidAI). The reviewed Native
Qwen4 Low/High/XHigh profile is documented in [Qwen4 Native comparison](QWEN_THINKING_COMPARISON.md). Other variants require review of backend controls as well as their cards;
task-specialized alternatives are not silently selected. Parameters such as
the publisher's suggested large context/output length are documented by the
source, not substituted for the benchmark's controlled local limits. This
policy governs MCB requests, not standalone Korgis defaults.

### Muse Glimmer Medium (experimental strength 128), Advanced v1

The [publisher card](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B)
recommends temperature 1.0, top-p 0.95 and top-k 64. Keep the existing
sampling profile (re-reviewed 2026-12-25) and leave unspecified sampling
parameters to the runtime. The [publisher chat template](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B/blob/main/chat_template.jinja)
preserves an explicit first-system-message strength and suppresses its default.
This source-level contract permits an experimental strength 128; neither
the numeric value nor the custom Medium label is a publisher-defined effort
level or an enforced reasoning-token budget. No change to prior aliases.

After stopping other inference servers and updating the repository, load the
MCB-owned Muse registry overlay and the same pinned LM Studio GGUF:

```bash
cd "$HOME/Personal/experiments/korgis"
export LOCAL_LLM_REGISTRY_PATHS="$HOME/Personal/experiments/experiments/model-capability-benchmark/korgis-muse-glimmer.yaml"
uv run --frozen local-llm serve --model muse-glimmer-1.5-30b-q4k-lmstudio \
  --enable-admin-api --no-download --inference-cache-max-entries 0 --port 1235
```

Qualification first checks the active artifact digest, native template rendering
(default 512 and explicit 64/128/256, with no duplicate strength) and a clean
Korgis completion at strength 128. It requires the actual resident runtime;
offline contract tests are not a real inference pass. No monotonicity or exact
128-token enforcement is required or inferred. The native-only mode
(`--via native`) tests the same template and directive without Korgis translation.

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
export KORGIS_BASE_URL=http://127.0.0.1:1235/v1
export MCB_RESOURCE_TELEMETRY=1
CAMPAIGN=muse-glimmer-medium128-advanced-v1
python3 scripts/qualify_muse_reasoning_strength.py --via korgis \
  --output "results/scratch/$CAMPAIGN/qualification.json" && \
uv run --frozen model-bench --suite advanced run \
  --sampling-policy model-card --models muse-glimmer-1.5-30b-q4k-lmstudio-thinking-medium-128 \
  --profile advanced --capabilities all --run-group "$CAMPAIGN" \
  --max-consecutive-failures 3 --progress
```

Only `pass_conditioning` starts the 300-case run. Use a fresh campaign if
repeating qualification (evidence is written exclusively, never overwritten).
Monitor in a separate terminal:

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
uv run --frozen model-bench --suite advanced watch \
  --campaign muse-glimmer-medium128-advanced-v1 --profile advanced
```

When the full run has passed, preview publication with
`model-bench publish --require-advanced-model-card muse-glimmer-1.5-30b-q4k-lmstudio-thinking-medium-128`
and add `--push` only after a green coverage report. The new alias has its
own configuration identity and label in the Advanced and Pareto views.

## Current status

- MCB-0 baseline: complete;
- MCB-1 generic contracts: complete;
- MCB-2 benchmark-core extraction: complete;
- MCB-3 unified model/runtime/provider registry: complete;
- MCB-4 task plugin registry: complete;
- MCB-5 dataset registry/adapters: complete;
- MCB-6 five-capability suite: complete;
- MCB-7 unified matrix runner: implemented and CI-covered; controlled real Korgis + API validation pending;
- MCB-8 neutral capability reporting: complete;
- MCB-9 Jev consolidation/migration: complete;
- MCB-10 vertical benchmark hardening: implemented on the v2 task-vertical suite and covered by consolidation gates; controlled real-provider validation remains an operational gate;
- MCB-11 observability/results explorer: core complete with immutable evidence, deterministic projection, multi-capability analysis, model/run history, disagreement explorer, Compare UI and a dedicated Python/frontend CI gate;
- MCB-12 efficiency telemetry/share renderer: core complete with Korgis CPU/RSS telemetry, hardware-aware execution lineage, Model/Run/Compare efficiency surfaces, immutable 5-card PNG/PDF rendering and a real-Chrome CI gate.
- MCB-13 premium decision dashboard: core complete and CI-green; decision-first Overview, Models/Model, Capability, Dataset, Compare, Runs/Run, Disagreements and Share surfaces, quality × latency/cost trade-offs, data-driven Pareto frontiers, human-readable local execution context, premium progressive-disclosure UX and multi-route Chrome visual gates.
- MCB-14 parameter sensitivity/frontier lab: implemented; controlled OVAT/factorial sweeps, real Korgis runtime overrides, sensitivity evidence isolated from canonical CURRENT selection, family/compression Pareto analytics, /sensitivity and /frontier React routes, and a dedicated Python/frontend/visual CI gate.

## Registry

The first operational configuration is `models.yaml`.

The registry deliberately separates three identities:

```text
ModelSpec
   ↓ runtime
RuntimeSpec
   ↓ provider
ProviderSpec
```

A model can therefore move between runtimes without redefining task or dataset logic. The same registry also carries the shared multimodal capability flags used by the VLM and image-generation tracks.

For local models, `model_id` is the canonical model identity while
`runtime_model_id` is the alias exposed by the serving runtime.

Example:

```text
model_key:        qwen3.5-2b-q4km
model_id:         unsloth/qwen3.5-2b
runtime_model_id: qwen3.5-2b-q4km
runtime:          korgis-local
deployment:       local
```

No credentials or machine-specific filesystem paths belong in this registry.

## Inspect the registry

From `experiments/jev-vs-llm`, where the current locked development environment already
installs `benchmark-core`:

```bash
uv run --frozen python ../model-capability-benchmark/scripts/registry_inspect.py
```

Select specific models:

```bash
uv run --frozen python ../model-capability-benchmark/scripts/registry_inspect.py \
  --models qwen3.5-2b-q4km,gpt-5.6-luna
```

Filter declaratively:

```bash
uv run --frozen python ../model-capability-benchmark/scripts/registry_inspect.py \
  --models all \
  --deployment local \
  --tag open-weight \
  --max-parameters-b 4 \
  --quantization Q4_K_M
```

## Preflight

Preflight checks only dependencies needed by the selected models.

For a local Korgis model:

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235/v1

uv run --frozen python ../model-capability-benchmark/scripts/registry_inspect.py \
  --models qwen3.5-2b-q4km \
  --preflight
```

For an OpenAI API model, `OPENAI_API_KEY` must be present before execution. The key is
read from the environment and is never written to the registry or manifest.

See `.env.example` for the currently supported environment variables.

## Capability suite

`suite.yaml` now composes five capability families: BANKING77 intent classification,
BANKING77 + CLINC150 OOS/top-label calibration, structured output with real JSON Schema
validation, QA with abstention, and final-answer-only mathematical reasoning.

The v3 suite retains the task-vertical core profile: 154 intent-classification cases, 154 OOS/calibration cases, 60 structured-output cases, 60 QA/abstention cases and 40 reasoning cases, for 468 cases per model.

Mathematical reasoning now uses the **v3 repository-authored dataset** by default (72 new problems across six families; 12 smoke / 40 core / 72 extended). It includes more multistep numerical reasoning, algebra, logic/combinatorics and integer constraints. v1 and v2 remain registered and unchanged for reproducing earlier runs. All v3 answers are final numeric answers; difficulty labels are provisional and not human-reviewed. Changing from v2 to v3 creates a different dataset revision, checksum and case fingerprint, so compare models on matching v3 cases, not v2 versus v3.

Inspect the same suite across a local and API model without provider calls:

```bash
uv run python scripts/suite_inspect.py \
  --models qwen3.5-2b-q4km,gpt-5.6-luna \
  --capabilities all
```

## Plan and estimate before running

Inspect exact case counts and configured budgets without provider calls:

~~~bash
uv run model-bench plan --profile core --capabilities all
~~~

Run a small real pilot to project runtime/cost before committing to the full matrix:

~~~bash
uv run model-bench estimate \
  --models qwen3.5-2b-q4km,gpt-5.6-luna \
  --profile core \
  --capabilities all \
  --pilot-cases 5
~~~

The core configuration targets 28 minutes and has a 45-minute local hard guardrail per model. Its API target is USD 0.45 and hard guardrail USD 1.00 per model. API token cost is enriched from `pricing_snapshot.json` when a versioned price exists; otherwise it remains unknown rather than guessed.

See `MCB_10_VERTICAL_BENCHMARK_HARDENING.md` for benchmark-science details.

## Unified runner

The `model-bench` CLI executes the same capability matrix across local and API
models:

```bash
uv run model-bench run \
  --run-group capability-smoke \
  --models qwen3.5-2b-q4km,gpt-5.6-luna \
  --capabilities structured-output,mathematical-reasoning \
  --profile smoke
```

The runner persists `state.jsonl`, `raw.jsonl`, `evaluation.jsonl`,
`aggregates.jsonl`, `report_index.jsonl`, `events.jsonl`,
`environment.json` and `run_manifest.json` incrementally.

New runs are stored by default under `results/runs/<run-id>`, while `run_group` remains a logical label. This preserves immutable cross-run history. To resume the exact same run, pass its existing `--run-id`; use `--retry-failures` to rerun only terminal failed cases.

Korgis model residency is managed through its admin API; the Korgis server process itself
is intentionally external to this benchmark.

`model-bench consolidate` creates an immutable latest-attempt result from base and
recovery runs, deduplicating logical samples and recalculating metrics without
inference. Dashboard exports prefer explicitly consolidated results by default and
label mixed budgets; `--result-view standard` retains the uniform-configuration
CURRENT view. Source evidence is preserved. See [the consolidation runbook](HOW_TO_USE.md#consolidate-runs-by-latest-sample-attempt).

See `MCB_7_UNIFIED_RUNNER.md` for architecture, failure semantics and the controlled
real-provider validation runbook.

Dashboard exports also atomically update `results/published/dashboard-data.json`,
a public bundle containing every view's data. Set `window.__MCB_DATA_URL__` before
loading the dashboard to fetch that single file from a stable hosting URL.
See [the public-data runbook](HOW_TO_USE.md#one-public-json-file-for-every-dashboard-view)
for the schema, automatic refresh commands and hosting setup.

## Capability report

Every run now produces a neutral capability × model report without an overall score or
winner ranking:

```text
report.html
report.json
```

The HTML includes the declared primary metric for each capability, secondary metrics,
paired same-case comparisons, family/difficulty breakdowns for controlled suites,
model/runtime metadata, exact case-attempt drill-down and infrastructure events.

A persisted run can be rendered again without provider credentials or a running runtime:

```bash
uv run model-bench report \
  --run-dir results/runs/<run-id>
```

Unknown provider cost remains `null`. The pricing snapshot is checksumed into each run manifest, and local hardware/runtime cost is intentionally separate from API token pricing.

See `MCB_8_REPORTING.md` for the evidence/report contract.

## What comes next

MCB-0…10 is implemented. The immediate gate is local automated validation followed by the controlled real-provider E2E: run `plan`, then `estimate`, and only then execute the same core slice through Korgis and an API model.

MCB-11 now provides typed lifecycle events, model/benchmark/execution signatures, latest-comparable CURRENT selection, a rebuildable DuckDB read model, typed dashboard payloads, the first Overview/Structured Output/Disagreement routes and immutable share snapshots.

MCB-13 defines the premium decision dashboard that keeps benchmark-science guardrails while making overall quality, observed latency, known provider cost, dataset performance and local execution environment immediately legible. See `MCB_13_PREMIUM_DECISION_DASHBOARD.md`.

MCB-14 adds controlled parameter sensitivity and a local deployment frontier. Use `model-bench sweep --plan-only` before running an experiment, then project the immutable runs and inspect `/sensitivity` and `/frontier`. See `MCB_14_SENSITIVITY_FRONTIER.md`.

### Compare: responsive Decision Cockpit

The **Compare** page opens a compact **Decision Cockpit** on both mobile and
desktop. Its primary viewport contains the model selector (2 or 3 models),
executive verdict, aggregate quality, observed median latency, failure rate,
scores for each dataset, Quality × Latency and Quality × Peak RAM, peak RSS and
host hardware, plus evidence/comparability status.

The dashboard draws directly from projected decision model and dataset summaries,
with the same A/B/C colors throughout. Dataset rows include the union of
datasets across selected models, and missing scores appear as unavailable:
a task winner is shown **only** where all selected models have valid scores.
A metric leader requires valid values from every selected model; otherwise a
tie/insufficient-evidence message replaces any claimed winner. Scatterplots
omit missing measurements, never use zero as fake RAM or latency.

Main insight panels fit into a responsive viewport-first grid (including
360–430 px mobile widths). Dataset rows can scroll **within** their tile when
more datasets exist than can fit without making text unreadable. Tapping a tile
opens an accessible detail dialog with full task scores, run/hardware provenance
or an expanded chart. Very short screens may fall back to page scrolling rather
than compress content below readable sizes.

The original comprehensive Compare remains available via **Full analysis**.
Switching two/three models or the selected A/B/C model persists in the shareable
URL. Browser clipboard restrictions reveal a manually selectable URL.

Regression test: `cd dashboard && npm run test:compare`.
Build validation: `cd dashboard && npm run lint && npm run build`.

### Compare: hardware and memory evidence

The Compare route supports two or three selected models. Beneath the quality,
observed latency and failure cards, **Hardware & Resource Efficiency** shows
the test-host CPU/architecture, host RAM capacity, observed **peak process RSS**
and mean process RSS (when sampled). The Quality × Peak RAM plot uses the
measured peak footprint on the x-axis and overall capability quality on the
y-axis. Missing RAM is not plotted or treated as zero.

The resource summary records the run ID, execution signature and **host of
the actual maximum RSS observation**. This host can differ from the latest
run shown in general model metadata. Older exports without provenance are
identified as unverified unless exactly one selected run matches that host.
The component also displays sample count, sample errors, measurement scope,
minimum available system RAM and accelerator memory when telemetry provides it.

RSS represents sampled resident memory of the measured process, **not** total
device memory use, exact model residency, or complete Apple Silicon unified/
Metal memory allocation. The maximum can come from any selected capability
run; quality and observed latency may aggregate results from multiple runs.
The hardware indicator therefore confirms matching *reported host specs*,
not controlled benchmarking conditions or the identity of a particular
physical device.

After updating, rebuild the projected dashboard to include the expanded
memory provenance fields:

~~~bash
uv run model-bench project --rebuild --export-dashboard
~~~

Build the cross-run read model and dashboard payloads without invoking a model:

~~~bash
uv run model-bench project --rebuild --export-dashboard
~~~

Build the single-file React dashboard using those projected payloads:

~~~bash
cd dashboard
npm ci
cd ..
uv run model-bench dashboard-build
~~~

Create an immutable result snapshot for sharing:

~~~bash
uv run model-bench share create \
  --capability structured-output \
  --models qwen3.5-2b-q4km,gpt-5.6-luna
~~~

The dashboard still falls back to clearly-labelled fixture data when no projected payload is injected, so demo numbers cannot be mistaken for real benchmark evidence. See `MCB_11_OBSERVABILITY_RESULTS_EXPLORER.md`.

Further benchmark-science enhancements remain a repeated performance microbenchmark, harder near-domain OOS cases and explicit parity-vs-native serving modes. Resource telemetry contracts are included in MCB-11 so the UI can expose local efficiency without conflating it with API cost.

Jev remains a bounded-decision suite on top of the same core. Its task semantics and rich
Jev-specific dashboard stay intentionally separate from the generic capability report.

## Qwen thinking comparison

See [Qwen4 Native vs Qwen3.8 Korgis](QWEN_THINKING_COMPARISON.md) for the guarded, separate-runtime comparison campaign and total-completion-budget sweeps.

### Provider failures in new runs

A confirmed HTTP 4xx/5xx or typed transport, authentication, timeout or configuration failure is recorded as a technical failed case; raw evidence remains available and the case is not evaluated or scored. Successful completions that cannot be parsed remain invalid model output. Unclassified legacy provider errors without status or typed transport evidence are not silently reclassified. Sweeps accept `--max-consecutive-failures N` (default 10, 0 disables) just like the run command. Existing historical run artifacts are not rewritten; previously misclassified HTTP-error runs must be excluded from comparisons or rerun.

### One-case Qwen HTTP isolation (not a benchmark)

With the Qwen reasoning-controls Korgis diagnostic branch running on loopback with admin enabled, the reviewed artifact and cache disabled, and no other inference/model resident, run from this directory:

```bash
uv run --frozen python scripts/diagnose_qwen_budget_http.py
```

The probe reconstructs case `adv-struct-57` from the actual advanced smoke task and captures the real OpenAI SDK request without sending it. It then activates/reloads the exact Qwen alias with the benchmark settings and verifies the artifact, captures the Korgis request translation offline using its separate uv environment, and makes serial bounded loopback calls to Korgis and llama-server. The live `force_json` setting is not reported by health; the reconstruction assumes false unless `--force-json` is explicitly supplied and tests the alternate if needed. The historical successful native settings are a diagnostic control only; the probe restores one field at a time and retests the previous passing payload on rejection. No benchmark or request/output files are written; native error text is bounded and shown on the local console, so review before sharing. A timeout ends probing; the Qwen model is left resident for follow-up. Unit tests are offline and do not claim real inference validation.
