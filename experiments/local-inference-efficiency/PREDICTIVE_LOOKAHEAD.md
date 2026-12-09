# Native predictive next-lookup prefetch candidate

Opt-in pipeline-predictive-2w learns the last actual successor of each layer
and the last observed unique experts in that successor. Reserve up to 16 MiB
inside the existing 64 MiB staging pool. One contiguous missing predicted
projection range, one background read, no speculative slot-map mutation.
At the next actual lookup join the reader; consume only overlap with exact
tensor identity and demanded expert range. Incorrect predictions or failed
speculative reads are discarded, demand reads remain authoritative.
Drain final pending read before stats and destruction. Export successful
prefetched/reused/wasted bytes, failed jobs and wait time. Logical read bytes
include successful speculative traffic; partial failed syscall bytes are not
accounted. History is online and bounded by model geometry; no raw routes in
reports. Compare 64 greedy IDs and paging to pipeline-2w before any speed claim.
Not the offline hot-frequency predictor and not production integration.
