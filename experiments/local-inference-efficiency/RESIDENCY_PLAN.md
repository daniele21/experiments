# Dynamic expert residency planning — bounded first stage

Plan transitions among existing 1/2/4/6/8 GiB guarded cache profiles using
three recent host samples, native pressure, actual paging, exclusive-worker
checks, hysteresis and exact-identity replicated throughput/quality evidence.
A growth recommendation is a one-step proposal only, requiring a fresh
guarded context and full admission. Warning prevents growth, pressure/paging
may propose a smaller context, and critical or unknown pressure stops.
Active contexts cannot resize. No live GPU bank relocation, tensor residency
mutation or additional memory authorization. Available-estimate delta is
only a screening input, never a proof of reclaimable physical RAM.
This is the policy foundation for a later transactional native resize;
rebuilding a context must preserve semantics and requalify memory/quality.
