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

## Native trace import

The exact upstream commit 1579b02545274244eb159d204218d8dfab37baf0 already writes
MCT1 via LLAMA_MOE_CACHE_TRACE. The importer validates bank/layer topology,
payload strides and route IDs, with explicit input-size and record bounds:

```sh
python3 native_trace.py /local/public-fixture.mct --confirm-standard-public-fixture > trace.jsonl
python3 cache_replay.py trace.jsonl --slots 54 108 216 432
```

The diagnostic launcher deliberately does not enable that environment variable
yet. Wire opt-in capture only into a reviewed public fixture campaign and
retain locally; routing traces can still reveal information about inputs.
Do not enable on user prompts or publish trace files. Use the standard path,
not compact waves (IDs are modified before the trace hook). The converter
does not reconstruct actual allocated slot counts; collect those separately.

## Guarded capture
The fixed public raw-greedy smoke can now opt in with `lab.py guarded-infer ... --profile pipeline-2w --require-single-runner --capture-public-trace`. Strict policy only, exact existing binary checks, no user prompts, no document/compact mode. The raw MCT1 remains in the child temporary directory; only aggregate hypothetical replay results appear in the report. It is not a timing-comparable run or native-policy parity proof. File/route caps bound the smoke replay. A separately reviewed central runner request is still required.

## Native policy reference
Pinned llama.cpp uses eight ClassLRU frequency classes, CRF half-life 128 tokens, a per-layer clock and an age/2^class victim score. The smoke aggregate now includes a Python approximation of that policy in addition to the generic LRU, LFU and future-aware references. It uses token counts from MCT1 records. Float rounding, actual per-bank slots and native hit/miss parity still require verification; this is not a measured improvement over native.
