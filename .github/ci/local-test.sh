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

# Focused Qwen reasoning-budget qualification: deterministic, no model/network.
python3 -m unittest discover \
  -s experiments/model-capability-benchmark/tests \
  -p 'test_qwen_reasoning_budget_qualification.py' -v

# Qualification progress and telemetry contract (read-only, mocked HTTP).
python3 -m unittest discover \
  -s experiments/model-capability-benchmark/tests \
  -p 'test_qualification_monitor.py' -v

# Publisher sampling policy, provenance, fail-closed alias mapping and qualifier parity.
python3 -m unittest discover \
  -s experiments/model-capability-benchmark/tests \
  -p 'test_model_card_sampling.py' -v

# Backend HTTP failures are excluded from model-output quality metrics.
python3 -m unittest discover \
  -s experiments/model-capability-benchmark/tests \
  -p 'test_inference_failures.py' -v

# Diagnostic matrix contract: no network or model in CI.
python3 -m unittest discover \
  -s experiments/model-capability-benchmark/tests \
  -p 'test_diagnose_qwen_budget_http.py' -v


# Reviewed configurations preserve archive identities and require full campaign coverage.
python3 -m unittest discover \
  -s experiments/model-capability-benchmark/tests \
  -p 'test_advanced_configuration_admission.py' -v
(
  cd experiments/model-capability-benchmark/dashboard
  node --experimental-strip-types --test src/advancedConfigurations.test.ts
)
