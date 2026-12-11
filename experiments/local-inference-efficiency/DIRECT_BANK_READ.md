# Native direct shared Metal bank read

Fixed opt-in serial-direct-1g uses the same cache and staging budget as
serial-1g for matched screening. Pinned Metal backend exposes a versioned
private experimental span procedure only for actual shared, contiguous,
non-view tensors whose complete extent fits their buffer. Private storage
or absent capability refuses; no silent staged fallback. Synchronize before
CPU writes; direct pread selected missing expert payload into its reserved
bank slot. Existing scale transfers, logical miss tracking and graph order
are unchanged. Abort on any partial read. Keep original staging allocation
for first matched test, so no claimed memory reduction. Telemetry must
confirm all expert logical reads used the direct path. Hosted smoke checks
span boundaries and byte parity if shared GPU storage is available; actual
Qwen4 inference and exact greedy output parity remain required. This is
not an assertion that the entire storage/kernel path is zero-copy.
