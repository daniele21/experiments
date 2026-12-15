#!/usr/bin/env bash
# Sequential local-only ON/OFF campaign; never launch on shared CI.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export CAMPAIGN="${CAMPAIGN:-qwen-m6-qwen35-$(date -u +%Y%m%dT%H%M%SZ)}"
export PROFILE="${PROFILE:-smoke}"
export PLAN_ONLY="${PLAN_ONLY:-yes}"
if [[ "$PROFILE" == core && "$PLAN_ONLY" != yes && "${CONFIRM_RUN:-no}" != yes ]]; then
  echo "Review smoke evidence first; core requires CONFIRM_RUN=yes" >&2
  exit 2
fi
if [[ $# == 0 ]]; then set -- 4 9; fi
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
    case "$size" in
      4)
        export QWEN35_GGUF="${QWEN35_4B_GGUF:-$HOME/.lmstudio/models/lmstudio-community/Qwen3.5-4B-GGUF/Qwen3.5-4B-Q4_K_M.gguf}"
        export QWEN35_SHA256="25082a7dd3776cc3c741c6347d3bd04523f05796607b3fbc32fa3a25dfa1418c"
        ;;
      9)
        export QWEN35_GGUF="${QWEN35_9B_GGUF:-$HOME/.lmstudio/models/lmstudio-community/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf}"
        export QWEN35_SHA256="cd76ec205963b3b33350093e6904d9de16c4e666fd104e1f632d25c7f15f2a13"
        ;;
      2)
        export QWEN35_GGUF="${QWEN35_2B_GGUF:?Provide registered local 2B artifact}"
        export QWEN35_SHA256="${QWEN35_2B_SHA256:?Provide provenance-verified 2B SHA256}"
        ;;
      0.8)
        export QWEN35_GGUF="${QWEN35_08B_GGUF:?Provide registered local 0.8B artifact}"
        export QWEN35_SHA256="${QWEN35_08B_SHA256:?Provide provenance-verified 0.8B SHA256}"
        ;;
    esac
    test -f "$QWEN35_GGUF"
  fi
  for mode in off on; do
    arm=$((arm + 1))
    echo "=== ARM $arm/$arm_total | Qwen 3.5 ${size}B | Thinking $mode | $PROFILE ==="
    if bash scripts/run_qwen35_comparison.sh "$size" "$mode"; then
      echo "=== ARM $arm/$arm_total | runner finished | review evidence ==="
    else
      rc=$?
      echo "=== ARM $arm/$arm_total | FAILED (exit $rc) ===" >&2
      exit "$rc"
    fi
  done
done
