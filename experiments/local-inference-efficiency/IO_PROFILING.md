# OPT-001 / OPT-007 — transfer measurement

The serial cache fill previously measured selected reads but not upload/sync
duration: upload_us=0 in historical serial results is missing instrumentation,
not zero overhead. Time the serial staging-to-bank upload plus synchronization
using the same monotonic clock as the pipeline. This changes instrumentation
only. Pipeline upload includes scale-bank copies, while the serial metric
covers weight upload/sync; report this asymmetry rather than claim identical
scope. Both are cumulative durations, not exclusive critical-path time.
Do not compare old serial upload_us with the new artifact.

Qualification: pinned upstream patch apply and native builds, reader smoke,
then matched short and document trials on the exclusive reviewed Mac lane.
Record exact artifact, cache warmth, logical bytes, worker count, synchronized
native timing and host telemetry. No changed allocation, staging lifetime,
GPU fence, admission, or automatic runner dispatch. Next: separate enqueue,
fence waits, scale copies and GPU compute using bounded phase counters;
only then evaluate shared-buffer and batched synchronization alternatives.
