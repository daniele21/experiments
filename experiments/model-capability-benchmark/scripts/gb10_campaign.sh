#!/usr/bin/env bash
# One explicit model/capability per invocation; never starts or installs a runtime.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mode="${1:-plan}"
model="${2:-qwen3.5-4b-q4km}"
cap="${3:-structured-output}"
[[ $# -le 3 ]] || { echo "Usage: bash scripts/gb10_campaign.sh [plan|smoke|estimate|core] [model] [capability]" >&2; exit 2; }
case "$model" in
  qwen3.5-4b-q4km|qwen3.8-27b-q40|qwen3.8-27b-ud-q4km) ;;
  *) echo "Model not in initial GB10 qualification campaign" >&2; exit 2 ;;
esac
case "$cap" in
  structured-output|qa-abstention|mathematical-reasoning|intent-classification|oos-calibration) ;;
  *) echo "Unknown campaign capability" >&2; exit 2 ;;
esac
if [[ "$mode" == plan ]]; then
  exec uv run --frozen model-bench plan --models "$model" --capabilities "$cap" --profile core
fi
case "$mode" in smoke|estimate|core) ;; *) echo "Unknown mode" >&2; exit 2 ;; esac
[[ "${GB10_CONFIRM_EXCLUSIVE:-}" == 1 ]] || { echo "Confirm reviewed GB10 preflight, capacity and exclusive host use first" >&2; exit 2; }
# Intentionally reuse the existing Korgis provider/runtime and artifact keys.
export KORGIS_BASE_URL="${KORGIS_BASE_URL:-http://127.0.0.1:1235/v1}"
[[ "$KORGIS_BASE_URL" == http://127.0.0.1:1235/v1 ]] || { echo "Use the dedicated loopback endpoint (or SSH tunnel) on port 1235" >&2; exit 2; }
export MCB_RESOURCE_TELEMETRY=1
export MCB_RESOURCE_SAMPLE_INTERVAL_MS=250
uv run --frozen python - "$model" <<'PY'
import json
import re
import sys
import urllib.request

with urllib.request.urlopen("http://127.0.0.1:1235/v1/runtime/identity", timeout=10) as response:
    identity = json.load(response)
key = sys.argv[1]
record = identity.get("models", {}).get(key, {})
hardware = record.get("hardware", {})
runtime = record.get("runtime", {})
artifact = record.get("model", {})
if (
    identity.get("protocol_version") != "local-llm-identity-v1"
    or hardware.get("accelerator") != "nvidia-gb10"
    or hardware.get("system") != "linux"
    or hardware.get("machine") not in {"aarch64", "arm64"}
    or runtime.get("name") != "llama_server"
    or runtime.get("evidence_grade") != "verified"
    or not runtime.get("fingerprint")
    or not re.fullmatch(r"sha256:[0-9a-f]{64}", artifact.get("artifact_digest") or "")
):
    raise SystemExit("Required verified resident GB10 llama-server identity missing; stop.")
print("Verified GB10 runtime identity found; actual CUDA execution is a separate qualification.")
PY
uv run --frozen model-bench validate-config --models "$model"
if [[ "$mode" == estimate ]]; then
  exec uv run --frozen model-bench estimate --models "$model" --capabilities "$cap" --profile core --pilot-cases 3
fi
if [[ "$mode" == smoke ]]; then
  scratch="results/scratch/gb10-$model-$cap-$(uv run --frozen python -c 'import uuid; print(uuid.uuid4().hex)')"
  exec uv run --frozen model-bench run --models "$model" --capabilities "$cap" --profile smoke --run-group "gb10-$model-$cap-smoke" --output-dir "$scratch"
fi
[[ "${GB10_CONFIRM_SMOKE_AND_ESTIMATE:-}" == 1 ]] || { echo "Review successful smoke and budget estimate before core" >&2; exit 2; }
exec uv run --frozen model-bench run --models "$model" --capabilities "$cap" --profile core --run-group "gb10-$model-$cap-core"
