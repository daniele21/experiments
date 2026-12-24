# MCB Advanced Coding companion v1

Status: implementation/pilot. Coding is opt-in and **does not change Advanced v1 (300 cases) or Core v3 (468)**. No historical dataset, metric, signature, score or published snapshot is rewritten. Promotion to a six-capability Advanced v2 is a separate decision after calibration.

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

Set `MCB_CODING_JUDGE_API_KEY` securely in the current terminal (or use existing `OPENAI_API_KEY`). Do not put keys in the repository or command history:

```bash
if [ -z "${MCB_CODING_JUDGE_API_KEY:-${OPENAI_API_KEY:-}}" ]; then
  printf 'OpenAI judge API key: '
  read -rs MCB_CODING_JUDGE_API_KEY
  printf '\n'
  export MCB_CODING_JUDGE_API_KEY
fi
```

Review sends only the problem and generated code to OpenAI using the pinned `gpt-4.1-2025-04-14` snapshot, with storage disabled in the request. This is a paid external judge even when the candidate model runs locally. No tools, hidden tests, candidate identity, credentials or reference solutions are sent. There is no automatic judge substitution. An optional **one paid judge request** checks the actual API and rubric before starting any candidate inference:

```bash
uv run --frozen python - <<'PYJUDGE'
from model_capability_bench.coding.judge import review_code
r = review_code({"problem": "Implement add(a, b) for integers."},
                "def add(a, b):\n    return a + b\n", model="gpt-4.1-2025-04-14")
print({k: r.get(k) for k in ("status", "observed_model", "engineering_score", "error_type")})
raise SystemExit(0 if r["status"] == "completed" else 1)
PYJUDGE
```

Keep the existing Korgis server running with admin API enabled (see HOW_TO_USE.md; if not running, start `uv run --frozen local-llm serve --model qwen3.5-2b-q4km --enable-admin-api --no-download` from the Korgis checkout). The managed runtime switches among locally available model artifacts. In the MCB terminal, start one configuration at a time:

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235/v1
export MCB_RESOURCE_TELEMETRY=1
export MCB_RESOURCE_SAMPLE_INTERVAL_MS=250
curl -fsS http://127.0.0.1:1235/health
MODEL=qwen3.5-2b-q4km-compare-off
uv run --frozen model-bench --suite coding validate-config --models "$MODEL"
uv run --frozen model-bench --suite coding run \
  --models "$MODEL" --profile smoke --run-group mcb-coding-smoke-v1 \
  --run-id "${MODEL}-coding-smoke-v1" --progress
```

Monitor from a second MCB terminal (read-only; no judge key needed):

```bash
uv run --frozen model-bench --suite coding watch \
  --campaign mcb-coding-smoke-v1 --profile smoke \
  --expect-capabilities advanced-coding --interval 3
```

`--progress` shows case progress and ETA in the run terminal; the watcher shows campaign progress/quality. Repeat preflight and the run with other registered keys, such as `qwen3.5-2b-q4km-compare-on`, `qwen3.8-27b-ud-q4km-compare-off`, and `qwen3.8-27b-ud-q4km-compare-on`, only if the corresponding local assets/runtime are ready. Keep the same seed, sampling policy and token budget; no parallel inference on the Mac. The smoke profile uses 12 cases and up to 12 judge requests per candidate. Do not retry failed responses to improve a result; resume interrupted runs with the same exact run ID, model and profile.

For a safe local smoke dashboard, use an isolated scratch projection instead of replacing the tracked historical snapshot (Bash or zsh; run at least one smoke campaign before this block):

```bash
PILOT=results/scratch/coding-pilot
RUN_ARGS=()
for D in results/runs/*-coding-smoke-v1; do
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

After smoke validation, launch 60 cases per selected model in the separate full campaign (up to 60 judge calls per model):

```bash
uv run --frozen model-bench --suite coding run \
  --models "$MODEL" --profile advanced --run-group mcb-coding-v1 \
  --run-id "${MODEL}-coding-v1" --progress
# Monitor from another terminal:
uv run --frozen model-bench --suite coding watch \
  --campaign mcb-coding-v1 --profile advanced --expect-capabilities advanced-coding
```

Historical Advanced stays separate. A controlled provisional 4096 total output token budget is deliberately separate from Advanced's 2048. Modified budgets, seeds or sampling policies produce different lineages and remain non-aligned evidence rather than quietly replacing canonical comparisons. The existing inference estimate is candidate-only; judge token usage is separately tracked, not included in candidate cost/latency. Real run cost and duration must be calibrated.

## Functional and static methodology

Candidate output is a single JSON code string, respecting MCB's existing provider transport; this tests the transport as well as writing code. No second generation or self-repair; no code runs on the host. Syntax is parsed (AST only) and reported separately. Standard-library Python execution uses a pinned Python 3.12.8 multi-architecture image, no network/host mounts, non-root, read-only filesystem, bounded tmpfs, no capabilities, no-new-privileges, bounded PIDs, 512 MiB/1 CPU, output and wall time limits. Do not mount the Docker socket or credentials. Start Docker locally; missing Docker/image/data/key fails preflight rather than returning fake scores. Container identity/architecture and objective details are recorded. Docker is defense in depth, not proof of adversarial isolation; use a disposable VM for hostile code. Function and stdin oracles are not supplied to the candidate process; BigCodeBench's native unittest harness shares the candidate interpreter, so the pilot assumes non-adversarial candidates (not a tamper-proof grader). Public corpus contamination remains possible.

Pass@1 = all selected tests pass in a single generation. Syntax, timeout, runtime failures, test pass fraction, heuristic total branch complexity and static risk flags are side metrics. Technical failures (e.g. unavailable container or broken reference) do not count as bad model answers and invalidate aligned coverage. A failed model response is scored incorrect where the runner has valid nontechnical evidence. Static risk flags are not security certification.

## Independent LLM review

Rubric `coding-review-v1`, temperature 0, fixed judge snapshot, prompt+schema+weights SHA-256 are in the capability identity. Rubric dimensions score 0–4 with short evidence: design 20%, maintainability 20%, robustness 20%, requirements 15%, readability 15%, simplicity 10%. Judge receives the same problem and syntactically valid code, not identity or test result; strict schema validated locally. A model that writes functioning but poor code is distinguishable from a model that writes elegant nonfunctional code.

* **Functional Score**: Pass@1 on all evaluated cases (primary; aligned only with exact coverage).
* **Engineering Score**: rubric weighted mean over successfully reviewed code only. Coverage (reviewed/eligible) is always visible; different reviewed subsets are not controlled comparisons.
* **Qualified Solution Rate**: functional pass AND engineering >=75% AND no blocking issue, divided by all cases. Nonfunctional attempts are 0. A missing review of a functional pass is unknown, not 0; no full rate if there are unknowns or incomplete evidence. Threshold is a proposed pilot policy, not validated.
* **Static analysis**: AST branch count and flags are independent observations (not weighted into an arbitrary overall score). Judge cost and tokens are separate from candidate inference. Store raw review, response ID, observed/requested model, prompt hash, tokens, latency, dimensions and errors in private evaluation evidence. A judge failure does not invalidate objective evidence.

Re-review saved code without re-running candidate inference:

```bash
uv run --frozen python -m model_capability_bench.coding.review_run \
  --run-dir "results/runs/${MODEL}-coding-v1" \
  --output "results/private/${MODEL}-coding-review-rerun-v1.jsonl"
```

This produces an exclusive new private audit file with run/case/attempt IDs and candidate SHA-256. Alternate judge experiments (`--judge-model`) are allowed as separate reviews. They do **not** overwrite canonical evaluation or automatically enter dashboard scores; admission requires method versioning/calibration. No source code or free-form review rationale is projected into the public coding insight payload.

## Dashboard and promotion gate

Coding view: profile and model filters; functional vs engineering vs qualified, judge coverage, per-task/difficulty matrix, failure modes, review dimensions and static diagnostics; functional Pareto versus inference latency/peak process RSS/model size; coding vs Advanced v1 math matched by exact model signature. Resource metrics are observational across hosts; no fake zero for missing telemetry. Only complete exact canonical profiles enter comparisons; smoke is diagnostic. Non-aligned evidence stays visible separately. Candidate and review measurements must remain separate from Advanced v1.

Before promotion: run real Docker reference validation on the intended Mac; execute smoke with multiple size classes and thinking configurations; verify output budget, timeouts, difficulty/discrimination and reference quality; human-review a stratified sample and compare blind judge reviews (rubric agreement/rater bias); calibrate threshold and review coverage/cost; freeze Advanced v2 with new suite IDs, case counts and explicit lineage. Do not rename or re-average v1.
