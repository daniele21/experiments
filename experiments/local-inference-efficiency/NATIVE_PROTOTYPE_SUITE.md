# Native optimization prototype suite

Consolidates #167 (shared Metal transfer), #168 (transactional bank migration)
and #169 (bounded speculative staging). Independently green hosted tests.
The Metal probe observed exact GPU output in 16/16 synthetic transfers on
hosted macOS (run 48263610264, job 148163345144). Timing is not a physical
Qwen4 benchmark. The migration and staging tests use synthetic CPU buffers.
These are independently testable contracts, not serving implementations.
Actual direct bank reads and predictive cache integration are separate
guarded candidate workstreams; live resizing still requires GGML graph,
allocator and quiescence integration.

From the lab directory:
```sh
python3 -m unittest discover -s tests -v
clang++ -std=c++17 -O2 -fobjc-arc -framework Foundation -framework Metal prototypes/metal/shared_transfer.mm -o /tmp/qwen-shared-transfer
/tmp/qwen-shared-transfer
```
No model downloads, production or admission changes.
