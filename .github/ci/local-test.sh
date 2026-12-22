#!/usr/bin/env bash
# Bounded static guards; individual benchmark workflows still own all substantive suites.
set -euo pipefail

bash -n experiments/redactguard-local-anonymization/scripts/run_realistic_local.sh
python3 -m compileall -q \
  packages/benchmark-core/src/benchmark_core/persistence \
  packages/benchmark-core/src/benchmark_core/runner \
  experiments/model-capability-benchmark/src/model_capability_bench/runner

# New independent inference lab: no model, no network, no Korgis import.
(
  cd experiments/local-inference-efficiency
  python3 -m unittest discover -s tests -v
  python3 native/llama-cpp/scripts/native/run_expert_reader_smoke.py
)

# One-shot contract check for exact MCB/Korgis pin; no models or inference.
git submodule update --init --depth 1 korgis
expected="$(git ls-tree HEAD korgis | awk '{print $3}')"
actual="$(git -C korgis rev-parse HEAD)"
[[ "$actual" == "$expected" ]] || { echo "Korgis submodule does not match pinned commit"; exit 2; }
command -v uv >/dev/null
scratch="$(mktemp -d "${RUNNER_TEMP:-/tmp}/loyal-mcb-contract.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
export UV_PROJECT_ENVIRONMENT="$scratch/venv"
cd experiments/model-capability-benchmark
uv run --frozen --extra dev pytest -q tests/test_loyal_registry.py
KORGIS_BASE_URL=http://127.0.0.1:1235/v1 uv run --frozen model-bench validate-config --models loyal-6gb,loyal-6gb-thinking
