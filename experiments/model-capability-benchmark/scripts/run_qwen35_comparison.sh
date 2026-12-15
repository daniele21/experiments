#!/usr/bin/env bash
# Qwen3.5 controlled extension of qwen-m6-core-01. Run one arm at a time.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SIZE="${1:-}"
case "$SIZE" in 0.8|2|4|9) ;; *) echo "Usage: $0 0.8|2|4|9 [off|on]" >&2; exit 2;; esac
MODE="${2:-off}"
case "$MODE" in off|on) ;; *) echo "Thinking mode must be off or on" >&2; exit 2;; esac
PROFILE="${PROFILE:-smoke}"
case "$PROFILE" in smoke|core) ;; *) echo "PROFILE must be smoke or core" >&2; exit 2;; esac
CAMPAIGN="${CAMPAIGN:-qwen-m6-qwen35-01}"
[[ "$CAMPAIGN" =~ ^[a-zA-Z0-9_-]+$ ]] || exit 2
MODEL="qwen3.5-${SIZE}b-q4km-compare-$MODE"
CAPABILITIES="intent-classification,oos-calibration,structured-output,qa-abstention,mathematical-reasoning"
export KORGIS_BASE_URL="${KORGIS_BASE_URL:-http://127.0.0.1:1235/v1}"
[[ "$KORGIS_BASE_URL" =~ ^http://127\.0\.0\.1:[0-9]+/v1$ ]] || exit 2
uv run --frozen model-bench validate-config --models "$MODEL"
uv run --frozen model-bench plan --profile "$PROFILE" --capabilities "$CAPABILITIES"
if [[ "${PLAN_ONLY:-yes}" == yes ]]; then
  echo "Plan only. Set PLAN_ONLY=no with a locally pinned GGUF to run."
  exit 0
fi
[[ "$(uname -s)" == Darwin && "$(sysctl -n machdep.cpu.brand_string)" == "Apple M6" && "$(sysctl -n hw.memsize)" == "34359738368" ]] || {
  echo "Expected Apple M6 / 32 GiB; do not mix host cohorts." >&2; exit 2;
}
if pgrep -x ds4-server >/dev/null || pgrep -x ds4-bench >/dev/null; then
  echo "Stop native inference first" >&2; exit 2
fi
# Default to the provenance-verified Unsloth artifact. Explicit pairs remain
# supported for separately qualified cohorts; the runtime checks actual SHA.
if [[ -z "${QWEN35_GGUF:-}" && -z "${QWEN35_SHA256:-}" ]]; then
  source scripts/qwen35_local_artifacts.sh
  qwen35_artifact "$SIZE"
fi
: "${QWEN35_GGUF:?Path to the exact local Q4_K_M GGUF}"
: "${QWEN35_SHA256:?Pinned SHA256 of that local GGUF}"
test -f "$QWEN35_GGUF"
[[ "$QWEN35_SHA256" =~ ^[a-f0-9]{64}$ ]] || exit 2
export QWEN35_VERIFIED_GGUF="$QWEN35_GGUF"
export QWEN35_EXPECTED_SHA256="$QWEN35_SHA256"
export BENCHMARK_MAX_RETRIES=0
export BENCHMARK_TIMEOUT_SECONDS="${BENCHMARK_TIMEOUT_SECONDS:-600}"
export KORGIS_CONTROL_TIMEOUT_SECONDS="${KORGIS_CONTROL_TIMEOUT_SECONDS:-660}"
export MCB_RESOURCE_TELEMETRY=1
RUN_ID="$CAMPAIGN-korgis-qwen35-${SIZE//./p}b-$MODE-$PROFILE"
args=(--models "$MODEL" --capabilities "$CAPABILITIES" --profile "$PROFILE" --run-group "$CAMPAIGN" --run-id "$RUN_ID" --max-consecutive-failures 3)
if [[ "$PROFILE" == smoke ]]; then
  args+=(--output-dir "results/scratch/$RUN_ID")
elif [[ "${CONFIRM_RUN:-no}" != yes ]]; then
  echo "Core requires CONFIRM_RUN=yes after successful smoke and runtime review" >&2
  exit 2
fi
uv run --frozen model-bench run "${args[@]}"
