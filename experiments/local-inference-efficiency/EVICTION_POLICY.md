# Native candidate eviction

Keep exact upstream ClassLRU by default. Two fixed guarded standard-prefill
profiles compare the existing class-head candidates by layer-clock age or
age/(1+continuous decayed CRF). Both preserve free-slot priority, protection
of selected experts, sorted fills, original slot maps and bounded eight-class
candidate scan; neither is full LRU nor the exhaustive offline decay policy.
No change to the allocation budget, graph, native clocks or upstream default.
Fixed loader rejects externally injected policy settings. New profile receipt
requires a fresh exact native artifact. Run matched public smoke, check all
64 greedy IDs and paging before interpreting speed. No default change,
production adoption or measured benefit yet.
