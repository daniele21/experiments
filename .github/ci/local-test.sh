#!/usr/bin/env bash
# Cheap native sanity gate on the central Mac; portable tests run in their
# owning hosted PR workflow, not a second time on every push.
set -euo pipefail

bash -n experiments/redactguard-local-anonymization/scripts/run_realistic_local.sh
python3 -m compileall -q \
  packages/benchmark-core/src/benchmark_core/persistence \
  packages/benchmark-core/src/benchmark_core/runner \
  experiments/model-capability-benchmark/src/model_capability_bench/runner

# Small real native build/read smoke; no model, API, or network.
(
  cd experiments/local-inference-efficiency
  python3 native/llama-cpp/scripts/native/run_expert_reader_smoke.py
)
