# MCB Advanced Coding companion (v1 corpus, functional-only suite v2)

Status: local functional pilot. LLM-as-a-judge is **deferred**: normal coding runs never call it or require an API key. The coding CLI accepts explicitly selected local candidates only. The same 60-case v1 corpus is preserved; suite/evaluator v2 and new benchmark signatures separate these runs from the earlier hybrid proposal. Coding is opt-in and **does not change Advanced v1 (300 cases) or Core v3 (468)**. No historical dataset, metric, signature, score or published snapshot is rewritten.

## Frozen cohort

| Family | Medium | Hard | Challenge | Total | Source |
|---|---:|---:|---:|---:|---|
| Code generation | 8 | 7 | 5 | 20 | 14 HumanEval+ / 6 MBPP+ |
| Algorithmic reasoning | 3 | 5 | 7 | 15 | LiveCodeBench |
| Bug fixing | 5 | 5 | 5 | 15 | MCB Original |
| Practical programming | 4 | 3 | 3 | 10 | 5 BigCodeBench / 5 MCB Original |
| Total | 20 | 20 | 20 | 60 | 40 public + 20 original |

The frozen smoke sample selects one task per family × difficulty (12); the full profile selects all 60, seed 42. Labels are authored/provisional, not empirical. `data/coding-sources-v1.json` pins exact upstream revisions, selected IDs, artifact SHA-256, source license notes and materialized checksum. The selected public prompts, references and test material are fetched locally into git-ignored `data/cache` (LiveCodeBench's dataset card specifies only "cc", not an exact subtype; do not redistribute the upstream content). Original cases are committed as authored test data. They are not human-reviewed.

* EvalPlus: all selected tasks' base inputs and up to 32 deterministic, evenly spaced plus inputs; reference outputs are computed in a separate disposable sandbox. This is an MCB adaptation, **not** official HumanEval+/MBPP+ scores.
* LiveCodeBench: stdin/stdout AtCoder tasks with unambiguous output; published examples plus up to eight size-stratified private tests capped at 512,000 input/output characters per private test, including the largest eligible private test. The importer parses the pickle **string opcodes only**, never invokes pickle deserialization. Output compares whitespace-separated tokens. Private here means omitted from the prompt, not confidential or contamination-proof.
* BigCodeBench: five standard-library-only Instruct tasks with original unittest suites. The corresponding upstream reference must pass all tests. These are selected tasks, not the full/official BigCodeBench score.
* MCB Original: explicit expected answers for distinct application requirements and compact bug-fixing tasks. These require preserving the public function interface and edge-case behavior. Reference validation is required before publishing real pilot scores.

## Setup and run locally

From the experiment directory (after switching to the coding branch), validate the immutable cohort and Docker before inference:

```bash
uv sync --frozen --extra dev
uv run --frozen python -m model_capability_bench.coding.prepare
# About 130 MB upstream downloads; all pinned by checksum.
docker info --format '{{.Architecture}}'
docker pull python@sha256:2199a62885a12290dc9c5be3ca0681d367576ab7bf037da120e564723292a2f0
uv run --frozen python -m model_capability_bench.coding.validate
uv run --frozen model-bench --suite coding plan --profile smoke
```

Start Docker Desktop on the Mac before `docker info`. Validation must exit 0 with `reference_passed: 45`, `reference_failed: 0`, `no_reference: 15` (the LiveCodeBench tasks have upstream tests but no supplied reference solution). This checks all available references, not candidate model skill. The materialized SHA-256 must be `0a3eae56ebe00df806907163b1f7813462341f6ba0c7560c9e41d96640711691`.

No OpenAI API key or external code review is needed. A configured `OPENAI_API_KEY` is ignored for the coding evaluator. The coding CLI refuses API candidate models and implicit `--models all` in executing commands, to avoid unexpected usage charges. Local inference needs your own configured runtime and electricity; this is not a claim that hardware operation has zero cost.

Keep the existing Korgis server running with admin API enabled (see HOW_TO_USE.md; if not running, start `uv run --frozen local-llm serve --model qwen3.5-2b-q4km --enable-admin-api --no-download` from the Korgis checkout). The managed runtime switches among locally available model artifacts. In the MCB terminal, start one configuration at a time:

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235/v1
export MCB_RESOURCE_TELEMETRY=1
export MCB_RESOURCE_SAMPLE_INTERVAL_MS=250
curl -fsS http://127.0.0.1:1235/health
MODEL=qwen3.5-2b-q4km-compare-off
uv run --frozen model-bench --suite coding validate-config --models "$MODEL"
uv run --frozen model-bench --suite coding run \
  --models "$MODEL" --profile smoke --run-group mcb-coding-functional-smoke-v2 \
  --run-id "${MODEL}-coding-functional-smoke-v2" --progress
```

Monitor from a second MCB terminal (read-only; no judge key needed):

```bash
uv run --frozen model-bench --suite coding watch \
  --campaign mcb-coding-functional-smoke-v2 --profile smoke \
  --expect-capabilities advanced-coding --interval 3
```

`--progress` shows case progress and ETA in the run terminal; the watcher shows campaign progress/quality. Repeat preflight and the run with other registered keys, such as `qwen3.5-2b-q4km-compare-on`, `qwen3.8-27b-ud-q4km-compare-off`, and `qwen3.8-27b-ud-q4km-compare-on`, only if the corresponding local assets/runtime are ready. Keep the same seed, sampling policy and token budget; no parallel inference on the Mac. The smoke profile uses 12 cases per candidate, with zero judge requests. Do not retry failed responses to improve a result; resume interrupted runs with the same exact run ID, model and profile.

For a safe local smoke dashboard, use an isolated scratch projection instead of replacing the tracked historical snapshot (Bash or zsh; run at least one smoke campaign before this block):

```bash
PILOT=results/scratch/coding-pilot
RUN_ARGS=()
for D in results/runs/*-coding-functional-smoke-v2; do
  if [ -f "$D/run_manifest.json" ]; then RUN_ARGS+=(--run-dir "$D"); fi
done
uv run --frozen model-bench project --results-root "$PILOT" \
  "${RUN_ARGS[@]}" --rebuild --export-dashboard
(cd dashboard && npm ci)
uv run --frozen model-bench dashboard-build --results-root "$PILOT" \
  --capability advanced-coding --output "$PILOT/dashboard.html"
open "$PILOT/dashboard.html"
```

Select **Coding Capability**, then the **Smoke · 12 cases** profile. This isolated preview contains only the supplied runs; it intentionally does not rewrite or claim to contain archived Advanced v1 evidence. Use the existing coverage-checked `model-bench publish` preview (without `--push`) when preparing a complete combined snapshot after pilot validation.

After smoke validation, launch 60 cases per selected model in the separate functional-only full campaign:

```bash
uv run --frozen model-bench --suite coding run \
  --models "$MODEL" --profile advanced --run-group mcb-coding-functional-v2 \
  --run-id "${MODEL}-coding-functional-v2" --progress
# Monitor from another terminal:
uv run --frozen model-bench --suite coding watch \
  --campaign mcb-coding-functional-v2 --profile advanced --expect-capabilities advanced-coding
```

Historical Advanced stays separate. A controlled provisional 4096 total output token budget is deliberately separate from Advanced's 2048. Modified budgets, seeds or sampling policies produce different lineages and remain non-aligned evidence rather than quietly replacing canonical comparisons. The existing inference estimate is candidate-only; there are no judge tokens or latency. Real local duration and resource consumption must be calibrated.

## Functional and static methodology

Candidate output is a single JSON code string, respecting MCB's existing provider transport; this tests the transport as well as writing code. No second generation or self-repair; no code runs on the host. Syntax is parsed (AST only) and reported separately. Standard-library Python execution uses a pinned Python 3.12.8 multi-architecture image, no network/host mounts, non-root, read-only filesystem, bounded tmpfs, no capabilities, no-new-privileges, bounded PIDs, 512 MiB/1 CPU, output and wall time limits. Do not mount the Docker socket or credentials. Start Docker locally; missing Docker/image/data fails preflight rather than returning fake scores. Container identity/architecture and objective details are recorded. Docker is defense in depth, not proof of adversarial isolation; use a disposable VM for hostile code. Function and stdin oracles are not supplied to the candidate process; BigCodeBench's native unittest harness shares the candidate interpreter, so the pilot assumes non-adversarial candidates (not a tamper-proof grader). Public corpus contamination remains possible.

Pass@1 = all selected tests pass in a single generation. Syntax, timeout, runtime failures, test pass fraction, heuristic total branch complexity and static risk flags are side metrics. Technical failures (e.g. unavailable container or broken reference) do not count as bad model answers and invalidate aligned coverage. A failed model response is scored incorrect where the runner has valid nontechnical evidence. Static risk flags are not security certification.

## LLM review (deferred, not part of this benchmark)

Functional Score (Pass@1) is the primary result. Report mean test pass fraction, syntax validity, runtime errors, timeouts, code lines, AST branch complexity and static risk flags as independent diagnostics. These do not replace a subjective code review. Engineering Score and Qualified Solution Rate are not computed (null, never zero or inferred from static metrics).

Generated code is preserved in the private local raw inference evidence; no code or test content is projected into the public coding insight payload. A later paid experiment can review those saved outputs without regenerating them. The experimental `coding.review_run` utility remains separate, requires an explicit judge model and explicit payment confirmation, and does not enter canonical scores. No paid review should be launched for the current pilot. Any future review protocol must be versioned and calibrated; the previous unvalidated judge choice is not automatically reused.

## Dashboard and promotion gate

Coding view: profile and model filters, Pass@1 and test pass fraction, syntax validity, per-task/difficulty matrix, failure modes, code lines and static diagnostics; functional Pareto versus inference latency/peak process RSS/model size; coding vs Advanced v1 math matched by exact model signature. Resource metrics are observational across hosts; no fake zero for missing telemetry. Only complete exact functional-v2 profiles enter comparisons; smoke is diagnostic. Old hybrid evidence is non-aligned, not silently reclassified. Engineering review is explicitly marked deferred.

Before promotion: validate Docker references on the intended Mac; execute smoke with several size classes and thinking configurations; verify output budget, timeouts, difficulty/discrimination and reference quality. Freeze a new explicit methodology before any combined Advanced version; do not rename or re-average v1. A human or LLM review can be considered later independently, without making it a prerequisite or a cost for the present functional pilot.
