# OPT-007 — bounded grouped upload fences

The current native pipeline synchronizes after each expert chunk. The new
run_fenced primitive groups at most the existing staging slot count, enqueues
uploads in original order and fences before reusing slabs, including read and
enqueue failures. It does not allocate extra staging payload. The mock delayed
consumer tests check lifetime, order, partial failure and one-at-a-time control.
It is intentionally not wired into the live backend yet. The next slice must
bind it to Metal under an explicit profiled candidate, compare enqueue/fence
counts and end-to-end throughput, and verify quantized outputs. Group barriers
can also reduce read overlap, so a lower fence count is not proof of speedup.

## Opt-in backend wiring
The fixed `pipeline-batched-2w` profile now selects grouped upload fences in the native cache, retaining the original two-worker profile as control. Counters report chunk and fence counts separately. No production config changes. Physical comparison pending; measured throughput and greedy/quality parity must determine promotion.
