# 64-token native prefill screen

Two explicit 1 GiB / 2-worker diagnostic profiles process the identical
64-token public prefix: baseline requests ubatch 8; compact requests 64
and uses the existing 3-wave graph. The native capacity bound may reduce
actual ubatch according to the least-capable bank before memory/graph
allocation. Existing 8/32 profiles and caps remain unchanged. No general
64-token admission, 128/256 support, or N-wave runtime claim.
Both profiles require native guarded-prefill and reclaim-sweep. Compare
sampled token ID and actual ubatch, exact artifacts, complete cleanup and
memory evidence; a single sampled ID is screening, not full parity.
No physical run or serving activation in hosted CI. New receipt is required.
