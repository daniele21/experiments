#!/usr/bin/env bash
# Existing DwarfStar server, no model load/download or admin API.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export DWARFSTAR_BASE_URL="${DWARFSTAR_BASE_URL:-http://127.0.0.1:8080/v1}"
[[ "$DWARFSTAR_BASE_URL" =~ ^http://127\.0\.0\.1:[0-9]+/v1$ ]] || { echo "Use a private IPv4 loopback endpoint" >&2; exit 2; }
export BENCHMARK_MAX_RETRIES=0
export BENCHMARK_TIMEOUT_SECONDS="${BENCHMARK_TIMEOUT_SECONDS:-180}"
MODEL=qwen4-35b-a3b-dwarfstar-q4
PROFILE="${PROFILE:-smoke}"
CAPABILITIES="${CAPABILITIES:-structured-output}"
RUN_ID="dwarfstar-$PROFILE-$(date -u +%Y%m%dT%H%M%SZ)"
curl --noproxy '*' -fsS --max-time 10 "$DWARFSTAR_BASE_URL/models" | python3 -c 'import json,sys; assert any(x.get("id")=="qwen4-35b-a3b-chat" for x in json.load(sys.stdin)["data"]), "DwarfStar chat alias not advertised"'
uv run --frozen model-bench validate-config --models "$MODEL"
uv run --frozen model-bench plan --profile "$PROFILE" --capabilities "$CAPABILITIES"
case "$PROFILE" in
 smoke)
   uv run --frozen model-bench run --models "$MODEL" --capabilities "$CAPABILITIES" --profile smoke --max-output-tokens 512 --run-group "$RUN_ID" --run-id "$RUN_ID" --output-dir "results/scratch/$RUN_ID" --max-consecutive-failures 3 --progress
   ;;
 core)
   # Canonical output budget; operator must verify server context beforehand.
   [[ "${CONFIRM_CORE_CONTEXT:-}" == yes ]] || { echo "Verify context >= prompt + canonical output budget, then set CONFIRM_CORE_CONTEXT=yes" >&2; exit 2; }
   uv run --frozen model-bench run --models "$MODEL" --capabilities "$CAPABILITIES" --profile core --run-group "$RUN_ID" --run-id "$RUN_ID" --max-consecutive-failures 3 --progress
   ;;
 *) echo "PROFILE must be smoke or core" >&2; exit 2;;
esac
