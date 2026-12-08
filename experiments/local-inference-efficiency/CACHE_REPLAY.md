# OPT-003 / OPT-004 / OPT-009 — offline cache screening

Run from the lab: `python3 cache_replay.py trace.jsonl --slots 54 108 216 432`.
Trace contract: one JSONL record per actual routed bank lookup, bank and layer
integer IDs, experts in original route order. No prompts, text or private paths.
Use synthetic or explicitly opted-in public workloads only. Collector wiring and
native slot geometry extraction are separate tasks; do not infer traces from
aggregate hit rates. Compare LRU, LFU and future-aware eviction on the same trace.
The future-aware result is an idealized reference, not a byte-aware optimal bound.
Capacity is slots per bank; do not map GiB to slots without verified bank geometry.
Duplicate expert requests within one lookup are counted once. Atomic batches that
exceed capacity are infeasible, not silently split. No device performance, memory
admission, production runtime or policy changes. Next: verify native trace parity,
then select candidates for the existing exclusive Mac campaign.
