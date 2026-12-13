#!/usr/bin/env bash
# Run only one engine at a time; uses the existing MCB runner.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
ENGINE="${1:-}"
MODE="${2:-}"
PROFILE="${PROFILE:-smoke}"
CAPABILITIES="${CAPABILITIES:-mathematical-reasoning}"
CAMPAIGN="${CAMPAIGN:-qwen-comparison-$(date -u +%Y%m%dT%H%M%SZ)}"
case "$PROFILE" in smoke|core) ;; *) echo "PROFILE must be smoke or core" >&2; exit 2;; esac
[[ "$CAMPAIGN" =~ ^[a-zA-Z0-9_-]+$ ]] || { echo "Invalid campaign identifier" >&2; exit 2; }
export BENCHMARK_MAX_RETRIES=0
export BENCHMARK_TIMEOUT_SECONDS="${BENCHMARK_TIMEOUT_SECONDS:-600}"
export KORGIS_CONTROL_TIMEOUT_SECONDS="${KORGIS_CONTROL_TIMEOUT_SECONDS:-660}"
export MCB_RESOURCE_TELEMETRY=1
case "$ENGINE:$MODE" in
  native:off|native:low|native:medium|native:high)
    MODEL="qwen4-35b-a3b-native-static2-$MODE"
    export KORGIS_NATIVE_BASE_URL="${KORGIS_NATIVE_BASE_URL:-http://127.0.0.1:8081/v1}"
    : "${KORGIS_NATIVE_MANIFEST:?Set to the running native launcher manifest.json}"
    [[ "$KORGIS_NATIVE_BASE_URL" =~ ^http://127\.0\.0\.1:[0-9]+/v1$ ]] || exit 2
    if pgrep -x llama-server >/dev/null; then echo "Stop other inference first" >&2; exit 2; fi
    ;;
  korgis:off|korgis:on)
    MODEL="qwen3.8-27b-ud-q4km-compare-$MODE"
    export KORGIS_BASE_URL="${KORGIS_BASE_URL:-http://127.0.0.1:1235/v1}"
    [[ "$KORGIS_BASE_URL" =~ ^http://127\.0\.0\.1:[0-9]+/v1$ ]] || exit 2
    if pgrep -x ds4-server >/dev/null || pgrep -x ds4-bench >/dev/null; then echo "Stop native inference first" >&2; exit 2; fi
    export QWEN38_VERIFIED_GGUF="${QWEN38_GGUF:-$HOME/.lmstudio/models/unsloth/Qwen3.8-27B-GGUF/Qwen3.8-27B-UD-Q4_K_M.gguf}"
    test -f "$QWEN38_VERIFIED_GGUF"
    ACTUAL="$(shasum -a 256 "$QWEN38_VERIFIED_GGUF" | awk '{print $1}')"
    [[ "$ACTUAL" == "322e194ff79741c7baa497c240f677f54b201b0efab44ca8e50f122b39123482" ]] || {
      echo "Qwen3.8 artifact mismatch; no download or substitution" >&2; exit 2;
    }
    ;;
  *) echo "Usage: $0 native off|low|medium|high OR korgis off|on" >&2; exit 2;;
esac
uv run --frozen model-bench validate-config --models "$MODEL"
uv run --frozen model-bench plan --profile "$PROFILE" --capabilities "$CAPABILITIES"
if [[ "${SWEEP:-no}" == yes ]]; then
  args=(--model "$MODEL" --sweep thinking-total-budget --profile "$PROFILE" --capabilities "$CAPABILITIES" --run-group "$CAMPAIGN-$ENGINE-$MODE")
  if [[ "$PROFILE" == smoke ]]; then args+=(--output-root "results/scratch/$CAMPAIGN-$ENGINE-$MODE-sweep"); fi
  uv run --frozen model-bench sweep "${args[@]}" --plan-only
  [[ "${CONFIRM_RUN:-no}" == yes ]] || { echo "Plan only; set CONFIRM_RUN=yes"; exit 0; }
  uv run --frozen model-bench sweep "${args[@]}"
else
  RUN_ID="$CAMPAIGN-$ENGINE-$MODE-$PROFILE"
  args=(--models "$MODEL" --capabilities "$CAPABILITIES" --profile "$PROFILE" --run-group "$CAMPAIGN" --run-id "$RUN_ID" --max-consecutive-failures 3)
  if [[ "$PROFILE" == smoke ]]; then args+=(--output-dir "results/scratch/$RUN_ID"); fi
  if [[ "$PROFILE" == core && "${CONFIRM_RUN:-no}" != yes ]]; then
    echo "Core requires CONFIRM_RUN=yes after successful smoke and runtime review" >&2; exit 2
  fi
  uv run --frozen model-bench run "${args[@]}"
fi
