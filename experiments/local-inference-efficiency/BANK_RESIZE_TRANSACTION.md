# Transactional native bank resize prototype

Native C++ isolated migration planner and callback transaction. Computes old+new
payload peak, rejects duplicate keys/slots or pinned entries exceeding capacity,
preserves pinned/hot entries, copies to a shadow bank, fences on all issued
transfers (including failure), verifies payload and publishes only by a
no-throw commit. CPU synthetic rollback/byte parity tests; no GGML graph,
GPU allocation, KV preservation or real live resize. Production integration
requires real quiescence, tensor/scale relocation, graph recreation, complete
allocation accounting and new physical qualification. Payload cap is not
actual device admission. No production changes.
