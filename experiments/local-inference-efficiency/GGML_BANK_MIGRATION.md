# GGML bank migration qualification

The existing C++ shadow-bank transaction is now exercised on actual GGML
CPU and, when available, Metal backend buffers. Migrate a synthetic bank
from four slots to two and then six, retaining pinned/hot entries, copying
F32 weights, scale rows and Q4_0-encoded bytes. The old bank remains intact
on deliberately injected mid-transfer failure. Rebuild a fresh gather/scale
graph for the remapped keys, verify exact output and exact copied bytes
before publication, then destroy the old buffer. Explicit small allocation
caps apply to actual backend buffers as well as payload planning.

This is a backend migration oracle, not the live Qwen4 cache allocator.
Uses bounded synchronous host transfers, not zero-copy migration. Q4_0
is checked byte-for-byte, whereas the graph computes F32 + scales.
KV preservation, real model graph lifecycle, native per-bank allocator
accounting and physical Qwen4 inference remain unqualified. No live resize
or serving approval. Run in the existing isolated candidate build.
