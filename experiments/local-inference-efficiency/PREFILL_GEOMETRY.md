# OPT-005 / OPT-006 — prefill geometry first

`python3 prefill_geometry.py --experts 256 --active 8 --slots 108 216 256 --ubatch 8 16 32 64 128 256 --waves 1 2 3 4`

The 108-slot example comes from the historic layer-39 refusal, not an assertion
that all cache banks have that geometry. At 108 slots, 8 experts/token, 256 total:
32 tokens may require three waves, so the existing two-wave ceiling can only
guarantee 27 tokens. Three waves cover the whole layer. This is a geometric
necessary condition, not a throughput estimate or support claim. Attention/KV,
graph size, backend kernels, zero-output handling, bank fences, and weighted
reduction still constrain execution. The existing native sparse planner already
supports arbitrary wave counts; the graph builder and copy lifecycle do not.
Next: generalize those together with exact route ownership, wave-specific slot
maps, failure atomicity, quantized Metal equivalence and graph cap calibration.
No serving or allocation changes in this slice.

## Three-wave candidate
The opt-in `prefill-compact-3w` profile keeps the current 32-token request ceiling and 1 GiB cache, allocates a third independent slot map, checks strict copy order, advances the recency clock only on the last wave, and keeps the existing two-wave default. Lookahead is intentionally incompatible with three waves for the first experiment. Native build, graph execution on physical Metal, numerical parity and actual microbatch size still require qualification. No production settings or memory policies change.
