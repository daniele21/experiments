# Offline optimization suite

Consolidates the independently tested cache allocation, prefill planning,
predictive staging and residency transition workstreams. Includes the bank
geometry parser as an offline dependency; actual native telemetry remains
in the separately qualified native workstream.

- `bank_budget_replay.py`: payload-weighted bank allocation with holdout.
- `native_policy_replay.py`: measured-geometry screening of the three exact
  candidate class-head score formulas (Python approximate, not parity).
- `prefetch_replay.py`: causal staging and wasted read accounting.
- `adaptive_prefill_plan.py`: safe bounded profile geometry.
- `residency_plan.py`: evidence-gated between-context recommendations.

No raw routing records in public artifacts; explicitly opted-in public
fixtures only. Native policy replay needs genuine recorded geometry before
it can be applied to a physical trace. No serving changes, live resizing,
performance claims or model download.
