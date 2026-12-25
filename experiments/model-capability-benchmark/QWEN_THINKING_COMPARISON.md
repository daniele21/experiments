# Qwen4 Native vs Qwen3.8 Korgis — controlled campaign

This is a research comparison of **model + artifact + runtime**, not attribution
of speed to the engine. Preserve old MCB/DwarfStar entries. New comparison arms
use the same prompts, dataset revision, seed 42, temperature 0, output caps and
no forced response_format. Actual hardware and backend must match the stated
conditions; no concurrent model inference. Native static2 is not P0 phase-D.

| Engine | Mode | Registry key suffix | Meaning |
|---|---|---|---|
| Native | off | native-static2-off | Chat alias; think false |
| Native | low/medium/high | native-static2-low/medium/high | Reasoner alias, native effort prompt conditioning |
| Korgis | off/on | compare-off/on | Explicit enable_thinking false/true |

Native effort is **not a hard token cap**. The ordinary Korgis comparison
exposes on/off; no unsupported effort level is invented. The optional Qwen3.8
reasoning-budget candidate below is a separate, explicitly opted-in experiment. The optional thinking-total-budget sweep
varies **total completion cap** (256/1024/2048/4096), not a reasoning budget.
A length finish, absent final answer or thinking leakage in an off arm is
invalid evidence, retained as such. Reasoning-token counts are used only when
the backend reports them; otherwise unknown. Final answer is scored separately.
Raw responses and requested modes remain available in the evidence store.
No token-level reasoning cap or answer reserve is claimed for ordinary comparison runs.

## 1. Native

See [native launcher protocol](https://github.com/daniele21/korgis-native/blob/experiment/qwen4-http-capability/docs/research/QWEN4-HTTP-CAPABILITY.md).
Start the guarded native server on the same Mac, 8192 context, and export the
manifest path it prints. Do not start Korgis/llama-server at the same time.

```bash
export KORGIS_NATIVE_MANIFEST=/path/to/http-static2-run/manifest.json
export KORGIS_NATIVE_BASE_URL=http://127.0.0.1:8081/v1
export CAMPAIGN=qwen-m6-pilot-01
for mode in off low medium high; do
  bash scripts/run_qwen_comparison.sh native "$mode" || break
done
```

Review native manifest, server log and results/scratch. Stop server with Ctrl-C;
check worker audit. Native per-request RSS is sampled from the server PID (not total unified memory). Native CPU, TTFT, GPU and SSD counters remain unavailable; do not infer them.

## 1a. Advanced model-card campaign: Low, High and XHigh

The [Qwen4 publisher card](https://huggingface.co/Qwen/Qwen4-35B-A3B) recommends
temperature 1.0, top_p 0.95, top_k 20, min_p 0 and presence_penalty 0.
The frozen Native parser does not expose repetition_penalty (publisher value
1.0, neutral), so it is recorded but not sent. Use three distinct reviewed
registry keys. In this exact native source, the historical Medium arm maps
to High; keep its historical evidence, but do not rerun it as a new effort.
XHigh remains distinct at context 8192. These are prompt conditioning levels,
not numerical reasoning-token limits.

Start the exact Static2 launcher (see native protocol above). Set KN_MODEL to
the verified original artifact, not the smaller DwarfStar or LM Studio GGUF.
Use a fresh output directory and keep the strict memory guard enabled.

```bash
cd "$HOME/Personal/korgis-native"
git switch experiment/qwen4-http-capability
git pull --ff-only
python3 scripts/serve-qwen4-research.py --self-test
NATIVE_RUN="$HOME/Personal/korgis-native-results/http-static2-qwen4-card-advanced-v1"
python3 scripts/serve-qwen4-research.py --model "$KN_MODEL" --out "$NATIVE_RUN" \
  --profile static2 --ctx 8192 --port 8081 --quiet-host --max-seconds 43200
```

Wait for KN_HTTP_READY. In another terminal, with the same fresh manifest,
qualify all three real requests before executing any of the 300 cases per
effort. Qualification checks exact identity, card settings, clean completion
and valid final JSON; it does not claim token-count enforcement.

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
export KORGIS_NATIVE_BASE_URL=http://127.0.0.1:8081/v1
export KORGIS_NATIVE_MANIFEST="$HOME/Personal/korgis-native-results/http-static2-qwen4-card-advanced-v1/manifest.json"
export MCB_RESOURCE_TELEMETRY=1
export BENCHMARK_TIMEOUT_SECONDS=1200
export BENCHMARK_MAX_RETRIES=0
CAMPAIGN=qwen4-native-model-card-advanced-v1
uv run --frozen python scripts/qualify_qwen4_native_efforts.py \
  --output "results/scratch/$CAMPAIGN/qualification.json" && \
for mode in low high xhigh; do
  uv run --frozen model-bench --suite advanced run \
    --sampling-policy model-card --models "qwen4-35b-a3b-native-static2-$mode" \
    --profile advanced --capabilities all --seed 42 \
    --run-group "$CAMPAIGN" --run-id "$CAMPAIGN-$mode" \
    --max-consecutive-failures 3 --progress || break
  python3 -c 'import json,sys; from pathlib import Path; r=json.loads((Path("results/runs")/sys.argv[1]/"run_manifest.json").read_text())["run"]; assert r["planned_cases"] == r["completed_cases"] == 300 and not r["failed_cases"] and not r["model_failures"], "Incomplete arm; inspect evidence before continuing"' "$CAMPAIGN-$mode" || break
done
```

For an explicitly requested research-only warning-override campaign, the Native
launcher accepts `--force` (critical or unknown memory pressure still stops the
launcher). Use its actual printed manifest path and a fresh campaign and
qualification output path, and export `MCB_NATIVE_ALLOW_MEMORY_WARNINGS=1` in
the MCB shell. Both the qualifier and the runtime reject warning-override
manifests without this opt-in. The request qualification does not qualify
memory behavior; the override is recorded in execution identity and
limitations. Treat latency and memory comparisons against strict runs with
caution; retain the launcher's host samples.

The launcher has a 12-hour maximum lease. If the memory guard or lease stops
it, inspect the incomplete evidence before relaunching with a fresh native
directory and resuming explicitly with the same run ID and verified runtime.
Do not start other inference while the launcher is active.

In a third terminal:

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
uv run --frozen model-bench --suite advanced watch \
  --campaign qwen4-native-model-card-advanced-v1 --profile advanced --full-suite --interval 2
```

The monitor displays the actual benchmark once the first run is announced;
the qualification prints its own results in the launch terminal. Publish
only after all three complete, retaining all prior historical evidence:

```bash
uv run --frozen model-bench publish \
  --require-advanced-model-card qwen4-35b-a3b-native-static2-low \
  --require-advanced-model-card qwen4-35b-a3b-native-static2-high \
  --require-advanced-model-card qwen4-35b-a3b-native-static2-xhigh
```

## 2. Korgis

Stop native first. In the Korgis checkout, use the existing MCB-owned registry
overlay (not part of Korgis main). Point MCB_ROOT to this benchmark directory.

```bash
export LOCAL_LLM_REGISTRY_PATHS="$MCB_ROOT/korgis-qwen38.yaml"
uv run --frozen local-llm models
uv run --frozen local-llm serve --model qwen3.8-27b-ud-q4km --enable-admin-api --no-download --port 1235
```

In MCB terminal:

```bash
export CAMPAIGN=qwen-m6-pilot-01
for mode in off on; do
  bash scripts/run_qwen_comparison.sh korgis "$mode" || break
done
```

The launcher hashes the local GGUF before the campaign. Activation must expose
the matching path and requested config. Inspect each smoke result; a successful
CLI invocation alone is not proof of quality, mode application or completion.

## 2a. Experimental Qwen3.8 per-request reasoning budget

The MCB-pinned Korgis revision `e2465de938310959b7f0c3051c5acb947271ffcc`
already forwards `reasoning_budget` to llama-server as
`reasoning_budget_tokens` independently of `max_tokens`. Its engine requires
validated llama-server build b13501 or newer for reasoning controls. The normal
Qwen overlay intentionally does not declare budget support.

Use the additional **candidate layer** only for the pinned UD-Q4_K_M thinking
alias; it does not change model weights, context size, normal on/off selection,
the inference defaults, or any other family's parser. The HTTP capability
declaration is not proof of enforcement. In particular, do not enable budget
support indiscriminately for Qwen variants, Muse Glimmer or older binaries.

Before running the candidate, stop any previous Korgis/native inference server,
ensure the experiment checkout's Korgis submodule is clean and pinned to the
revision above, and use the validated llama-server binary (set
`LOCAL_LLM_SERVER_BIN` to its absolute path if needed). No concurrent inference.
Start Korgis in terminal 1:

```bash
export MCB_ROOT="$HOME/Personal/experiments/experiments/model-capability-benchmark"
cd "$MCB_ROOT/../../korgis"
export LOCAL_LLM_REGISTRY_PATHS="$MCB_ROOT/korgis-qwen38.yaml:$MCB_ROOT/korgis-qwen38-reasoning-budget.yaml"
uv run --frozen local-llm serve \
  --model qwen3.8-27b-ud-q4km-thinking \
  --enable-admin-api --no-download --port 1235 \
  --inference-cache-max-entries 0
```

In terminal 2, run the qualification and only on a successful exit start the
Advanced smoke sweep. Use matching `--sampling-policy model-card` flags for
both stages to test the publisher-sampling configuration; omit both flags
only when reproducing the historical legacy protocol. The synthetic uncapped
control and capped probes share a
prompt, seed and total cap. Qualification verifies the active model, advertised
controls, disabled response cache and exact local artifact SHA256. Every capped
response must retain a short numeric final answer after reasoning. Evidence is
kept under scratch, not as a canonical benchmark result.

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
export KORGIS_BASE_URL=http://127.0.0.1:1235/v1
export QWEN38_VERIFIED_GGUF="$HOME/.lmstudio/models/unsloth/Qwen3.8-27B-GGUF/Qwen3.8-27B-UD-Q4_K_M.gguf"
export KORGIS_CONTROL_TIMEOUT_SECONDS=660
export BENCHMARK_TIMEOUT_SECONDS=600
export BENCHMARK_MAX_RETRIES=0
CAMPAIGN="qwen38-reasoning-budget-$(date +%Y%m%d-%H%M%S)"
python3 scripts/qualify_qwen_reasoning_budget.py \
  --sampling-policy model-card \
  --budgets 64,128,256,512 \
  --output "results/scratch/$CAMPAIGN/qualification.json" && \
uv run --frozen model-bench --suite advanced sweep \
  --sampling-policy model-card \
  --model qwen3.8-27b-ud-q4km-compare-on \
  --reasoning-budgets 64,128,256,512 \
  --profile smoke --run-group "$CAMPAIGN" --progress
```

In terminal 3, use the same campaign name printed/selected in terminal 2:

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
uv run --frozen model-bench --suite advanced watch \
  --campaign "$CAMPAIGN" --profile smoke --full-suite --interval 2
```

Set `CAMPAIGN` explicitly in this independent shell (it is not inherited
from terminal 2). The monitor discovers the qualification's atomic
`qualification.progress.json` before any benchmark run exists, shows the
validation/uncapped/budget stages, completion and reasoning usage after each
probe, and keeps the qualification summary when MCB starts. The original
`qualification.json` remains the authoritative pass/fail evidence.

During an active non-streaming probe, the monitor optionally polls local
Korgis health/status and llama-server's loopback `/slots` endpoint. The native
`next_token.n_decoded` count is live **combined decoding**, not a reasoning-only
counter. Korgis output chunks are never interpreted as tokens. This requires
exclusive inference and an available single active slot; unavailable or
ambiguous telemetry is displayed as `--` without modifying server settings.
No inference payloads are read or persisted by the monitor. Old qualifier
processes do not produce the new progress sidecar; start a fresh campaign to
use the feature. Closing the monitor never stops qualification or MCB.

A measured pass needs trustworthy provider-reported reasoning token counts and
an uncapped control that exceeds the budget. If the provider doesn't expose
reasoning counts, the test can only pass behaviorally: combined completion
tokens must be bounded by the requested budget plus a 32-token allowance for
the short answer and delimiters, and the control must exceed that bound.
This does not establish a token-exact cap; reasoning-token counts in MCB
remain unavailable rather than being inferred. An inconclusive or failing
probe returns nonzero and the sweep does not start. If the uncapped control
does not stress a higher budget, treat the corresponding point as
inconclusive rather than claiming enforcement. Keep all evidence, including
failures. A pass proves behavior only for the tested artifact, runtime and prompt,
not universal cap enforcement across every task.

## 3. Core and sensitivity

After successful smoke and host review, set new CAMPAIGN, PROFILE=core,
CAPABILITIES=all and CONFIRM_RUN=yes. Start with off and representative on
(native medium, Korgis on). Do not run every core combination blindly.
For total-budget sensitivity choose reasoning/QA/structured output, SWEEP=yes.
Without CONFIRM_RUN=yes the sweep only prints its plan. Smoke goes to scratch;
core sensitivity is isolated from canonical CURRENT. Keep budget truncations,
failures and mismatches visible. If a capability's default generation budget
differs from the sweep, label it accordingly.

After accepted core evidence:

```bash
uv run --frozen model-bench project --rebuild --export-dashboard
uv run --frozen model-bench dashboard-build
```

Use Compare for selected profile keys, Sensitivity for total-token-cap curves.
Dashboard is reused; no fabricated data or new default winner. Follow-up:
native streaming timing/resource telemetry, hard-budget negotiation, wider
reasoning/coding tasks, paired same-weight HTTP qualification and phase-D
request lifecycle. No physical run or full CI result is asserted by this change.

## Korgis pinned-revision activation evidence

The 2026-12-14 pilot stopped before inference because the pinned Korgis revision
`dde8104b4e4cc7dc3266abb3538db8388d585919` omits `max_concurrent_requests` from
`/health` and activation `cfg`. The comparison adapter now reads the activated
model's scoped `/status` snapshot when the field is missing. It still requires
an observed integer value of 1, exact model/alias identity, verified artifact
and requested thinking/context settings. Missing/mismatched values fail closed.
Keep the failed zero-case run as diagnostic evidence outside canonical runs
before repeating under the same run ID. No Korgis submodule change is needed.
