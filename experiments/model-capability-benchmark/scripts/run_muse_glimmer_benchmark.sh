#!/usr/bin/env bash
# Run against the exact, already-downloaded Muse Glimmer 1.5 GGUF. Never download or
# replace model weights, and do not change the standard suite settings.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODEL="${MODEL:-muse-glimmer-1.5-30b-q4k}"
case "$MODEL" in
  muse-glimmer-1.5-30b-q4k)
    REPO="meta-models/Muse-Glimmer-1.5-30B-GGUF"
    EXPECTED="ded20b3bb3e98b9872a53e6e4c59b4b2e4c77d793c9559ac5c534d415addeb91"
    ;;
  muse-glimmer-1.5-30b-q4k-lmstudio|muse-glimmer-1.5-30b-q4k-lmstudio-thinking-low|muse-glimmer-1.5-30b-q4k-lmstudio-thinking-medium|muse-glimmer-1.5-30b-q4k-lmstudio-thinking-high|muse-glimmer-1.5-30b-q4k-lmstudio-thinking-low-32|muse-glimmer-1.5-30b-q4k-lmstudio-thinking-medium-64)
    REPO="lmstudio-community/Muse-Glimmer-1.5-30B-GGUF"
    EXPECTED="84af091514b304c0ca3aee7ab4dbb69e1ea83cc52e805ccb82e4a1b3c66b127c"
    ;;
  *) echo "Unsupported Muse Glimmer model key: $MODEL" >&2; exit 2 ;;
esac
GGUF="$HOME/.lmstudio/models/$REPO/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf"
PROFILE="${PROFILE:-smoke}"
case "$PROFILE" in smoke|core) ;; *) echo "PROFILE must be smoke or core" >&2; exit 2;; esac
test -f "$GGUF" || { echo "Missing local Muse Glimmer 1.5 GGUF: $GGUF" >&2; exit 2; }
ACTUAL="$(shasum -a 256 "$GGUF" | awk '{print $1}')"
[[ "$ACTUAL" == "$EXPECTED" ]] || {
  echo "GGUF revision mismatch: $ACTUAL (expected $EXPECTED). Do not silently replace or relabel the artifact." >&2
  exit 2
}
export KORGIS_BASE_URL="${KORGIS_BASE_URL:-http://127.0.0.1:1235/v1}"
export KORGIS_CONTROL_TIMEOUT_SECONDS="${KORGIS_CONTROL_TIMEOUT_SECONDS:-660}"
export MCB_RESOURCE_TELEMETRY=1
export MCB_RESOURCE_SAMPLE_INTERVAL_MS="${MCB_RESOURCE_SAMPLE_INTERVAL_MS:-250}"
CAMPAIGN="${CAMPAIGN:-${MODEL}-$(date -u +%Y%m%dT%H%M%SZ)}"
cd "$ROOT"
curl -fsS "${KORGIS_BASE_URL%/v1}/health" >/dev/null
uv run model-bench validate-config --models "$MODEL"
uv run model-bench plan --capabilities all --profile "$PROFILE"
for CAP in structured-output qa-abstention mathematical-reasoning intent-classification oos-calibration; do
  RUN_ID="$CAMPAIGN-$CAP-$PROFILE"
  args=(--models "$MODEL" --capabilities "$CAP" --profile "$PROFILE" --run-group "$CAMPAIGN" --run-id "$RUN_ID" --resume --progress)
  if [[ "$PROFILE" == smoke ]]; then
    args+=(--output-dir "results/scratch/$RUN_ID")
  fi
  uv run model-bench run "${args[@]}"
done
if [[ "$PROFILE" == core ]]; then
  echo 'Core runs completed. Review reports and verify full historical evidence before rebuilding/publishing.'
fi
