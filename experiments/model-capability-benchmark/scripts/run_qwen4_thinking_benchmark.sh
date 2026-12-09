#!/usr/bin/env bash
# Compare registered thinking variants using the original canonical benchmark.
# No model download, runtime restart, prompt edits, or dashboard publication.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export DWARFSTAR_BASE_URL="${DWARFSTAR_BASE_URL:-http://127.0.0.1:8080/v1}"
[[ "$DWARFSTAR_BASE_URL" =~ ^http://127\.0\.0\.1:[0-9]+/v1$ ]] || { echo "Use a private IPv4 loopback endpoint" >&2; exit 2; }
export BENCHMARK_MAX_RETRIES=0
export BENCHMARK_TIMEOUT_SECONDS="${BENCHMARK_TIMEOUT_SECONDS:-600}"
PROFILE="${PROFILE:-core}"
CAPABILITIES="${CAPABILITIES:-qa-abstention,mathematical-reasoning-v2,mathematical-reasoning}"
CAMPAIGN="${CAMPAIGN:-qwen4-thinking-$(date -u +%Y%m%dT%H%M%SZ)}"
[[ "$CAMPAIGN" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || { echo "Invalid campaign ID" >&2; exit 2; }
case "$PROFILE" in smoke|core) ;; *) echo "PROFILE must be smoke or core" >&2; exit 2;; esac
[[ "${CONFIRM_CORE_CONTEXT:-}" == yes ]] || { echo "Verify DwarfStar context fits prompt plus 2048 output tokens, then set CONFIRM_CORE_CONTEXT=yes" >&2; exit 2; }
curl --noproxy '*' -fsS --max-time 10 "$DWARFSTAR_BASE_URL/models" | python3 -c 'import json,sys; assert any(x.get("id")=="qwen4-35b-a3b-reasoner" for x in json.load(sys.stdin)["data"]), "DwarfStar reasoner alias not advertised"'
MODELS=qwen4-35b-a3b-dwarfstar-q4-thinking-low,qwen4-35b-a3b-dwarfstar-q4-thinking-high
uv run --frozen model-bench validate-config --models "$MODELS"
uv run --frozen model-bench plan --profile "$PROFILE" --capabilities "$CAPABILITIES"
OUTPUT="$ROOT/results/scratch/$CAMPAIGN"
mkdir -p "$OUTPUT"
echo "OUTPUT_DIR=$OUTPUT"
for EFFORT in low high; do
  MODEL="qwen4-35b-a3b-dwarfstar-q4-thinking-$EFFORT"
  RUN_ID="$CAMPAIGN-$PROFILE-$EFFORT"
  DEST="$OUTPUT/$RUN_ID"
  [[ ! -e "$DEST" ]] || { echo "Run already exists: $DEST; choose a fresh CAMPAIGN" >&2; exit 2; }
  echo "RUN=$RUN_ID"
  uv run --frozen model-bench run --models "$MODEL" --capabilities "$CAPABILITIES" --profile "$PROFILE" --run-group "$CAMPAIGN" --run-id "$RUN_ID" --output-dir "$DEST" --seed 42 --no-resume --max-consecutive-failures 10 --progress
done
echo "THINKING_CAMPAIGN_COMPLETE=$OUTPUT"
