# Native predictive staging prototype

A bounded C++ one-generation asynchronous staging worker reads speculative
tensor/expert ranges into private memory; exact generation, key and length
matching is required to consume. No cache-map mutation. Read failure discards
the generation; stale predictions and unused bytes are explicitly discarded.
Tests cover stale keys, duplicates, partial failure, lifetime and byte counters.
Issued bytes count planned payload, not measured physical reads. Prototype
is separate from llama.cpp's current selected-wave lookahead. Next integrate
a causal next-layer predictor only after real public trace screening, and
charge staging inside the existing 64 MiB pool. No model or physical speed
claim.
