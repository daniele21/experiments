# Bank-aware payload cache replay

Screen continuous decayed-frequency eviction against LRU/LFU/future-aware
references with **different actual per-bank slot counts**. Track misses by
bank and estimated expert payload bytes, not just hit rate. The allocation
search uses discrete measured-bank candidates and a bounded Pareto frontier
to minimize training miss payload under one common payload budget. Evaluate
on chronological holdout with a cold cache on both halves; never fit on
holdout. This is not a native policy replacement or a physical SSD estimate:
alignment, scale tensors, staging, operating-system cache and actual copy
costs are excluded. CLI requires geometry telemetry from the separate native
geometry workstream before real traces can be evaluated. Unit tests use only
synthetic data. No changes to physical memory allocation, production Korgis
or remote runner.
