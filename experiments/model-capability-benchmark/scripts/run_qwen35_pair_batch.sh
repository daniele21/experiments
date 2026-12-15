#!/usr/bin/env bash
# Sequential local-only ON/OFF campaign; never launch on shared CI.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
source scripts/qwen35_local_artifacts.sh
export KORGIS_BASE_URL="${KORGIS_BASE_URL:-http://127.0.0.1:1235/v1}"
[[ "$KORGIS_BASE_URL" =~ ^http://127\.0\.0\.1:[0-9]+/v1$ ]] || exit 2
export CAMPAIGN="${CAMPAIGN:-qwen-m6-qwen35-$(date -u +%Y%m%dT%H%M%SZ)}"
export PROFILE="${PROFILE:-smoke}"
export PLAN_ONLY="${PLAN_ONLY:-yes}"
if [[ "$PROFILE" == core && "$PLAN_ONLY" != yes && "${CONFIRM_RUN:-no}" != yes ]]; then
  echo "Review smoke evidence first; core requires CONFIRM_RUN=yes" >&2
  exit 2
fi
if [[ $# == 0 ]]; then set -- 4 9 2; fi
for size in "$@"; do
  case "$size" in
    4|9|2|0.8) ;;
    *) echo "Unsupported Qwen3.5 size: $size" >&2; exit 2 ;;
  esac
done
arm=0
arm_total=$(($# * 2))
for size in "$@"; do
  if [[ "$PLAN_ONLY" != yes ]]; then
    qwen35_artifact "$size"
  fi
  for mode in off on; do
    arm=$((arm + 1))
    echo "=== ARM $arm/$arm_total | Qwen 3.5 ${size}B | Thinking $mode | $PROFILE ==="
    if [[ "$PLAN_ONLY" != yes ]]; then
      # The MCB runtime releases the last model at the end of each run.
      # Explicitly activate before each subsequent run so /health has a default.
      curl -fsS --max-time "${KORGIS_CONTROL_TIMEOUT_SECONDS:-660}" \
        -X POST "${KORGIS_BASE_URL%/v1}/api/v1/models/activate" \
        -H 'Content-Type: application/json' \
        -d "{\"model\":\"qwen3.5-${size}b-q4km\",\"no_download\":true}" |
        jq -e '.ok == true' >/dev/null
    fi
    if bash scripts/run_qwen35_comparison.sh "$size" "$mode"; then
      echo "=== ARM $arm/$arm_total | runner finished | review evidence ==="
    else
      rc=$?
      echo "=== ARM $arm/$arm_total | FAILED (exit $rc) ===" >&2
      exit "$rc"
    fi
  done
done
