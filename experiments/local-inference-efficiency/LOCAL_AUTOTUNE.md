# Local Qwen4 autotuning

Run from `experiments/local-inference-efficiency` (same laboratory, no
local-runner-infra dispatch). Start with `python3 local_autotune.py --plan`.
For execution supply the already local first GGUF shard, the independently
trusted qualified guarded native artifact directory, its exact commit/tree
and binary SHA256 pins, a new evidence directory outside the checkout, and
`--confirm-local-rehash`. The current checkout must match the artifact full
tree; a synthetic build merge checkout is acceptable only with identical
tree. The script does not discover/download model files or trust a receipt
as its own external pin.

Fixed profile screen, same public 10-input/64-output greedy workload and
reclaim-sweep guard. Require zero GitHub worker processes before and during
each trial, exact native output, completed cleanup, known memory counters
and no new swap for qualifying measurements. Full bundle hash once per
process, stamp rechecks thereafter. Capacity refusal is recoverable only
before context creation with verified cleanup and stable noncritical host.
Other failures stop; write partial evidence. No parallel physical trials.

Screen all profiles present in the exact guarded profile contract, including
capacity 1/2/4/6/8 GiB. If a candidate has >=10% objective gain and neither
throughput metric regresses >2%, run three matched baseline/candidate pairs
AB/BA/AB. Recommend only if the paired median reproduces the threshold.
Thresholds are screening choices, not statistical guarantees. Short prompt
results are not document-prefill measurements. Filesystem cache remains
uncontrolled. No candidate recommendation if stopped, missing evidence or
no qualifying screen candidate. No production authorization. Each capacity
transition destroys the prior context and loads a fresh guarded context;
this is not live cache resize or KV-preserving migration.
