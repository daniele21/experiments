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

Native effort is **not a hard token cap**. Korgis currently exposes on/off; no
unsupported effort level is invented. The optional thinking-total-budget sweep
varies **total completion cap** (256/1024/2048/4096), not a reasoning budget.
A length finish, absent final answer or thinking leakage in an off arm is
invalid evidence, retained as such. Reasoning-token counts are used only when
the backend reports them; otherwise unknown. Final answer is scored separately.
Raw responses and requested modes remain available in the evidence store.
No token-level reasoning cap or answer reserve is claimed.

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
