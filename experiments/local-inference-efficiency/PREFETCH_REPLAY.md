# Predictive expert staging replay

Causal transition predictor learns the next layer/bank and its hot experts
from a chronological prefix and updates only after actual lookup. Candidate
weights occupy a bounded staging payload for exactly one lookup; speculative
weights never enter resident cache. Replay tracks demand miss payload,
potentially nonblocking misses, wasted prefetch reads, staging high water and
precision. Compare no prefetch versus 4–64 MiB staging on the same holdout.
The cache model is LRU, not native ClassLRU, and the predictor assumes that
a staged read can finish before the next lookup. No actual latency, SSD
throughput, GPU overlap, device allocation or native improvement is claimed.
Native asynchronous prefetch comes only after a real trace demonstrates
useful precision at a feasible staging budget. Explicit public fixtures only.
