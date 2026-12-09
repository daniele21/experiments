# Original DwarfStar local benchmark

Use the original MIT upstream `antirez/ds4` at
`807d81acad0eef16bf07fd2b15bc2c502b68e5e3`. Korgis PR #310 provides
the build helper and metadata-only check for the existing GGUF.
The exact upstream artifact is
`antirez/qwen4-35b-a3b-gguf/Qwen4-35B-A3B-Q4_K-Routed-BF16.gguf`
(65,350,746,112 bytes, 60.86 GiB). The pinned upstream download script
records SHA256 `53075caab1fd45822600dddcfe3ffcf9ba4de7b10ebcafacf9b69a1e47bb64b3`.
The benchmark enforces both pins and never downloads.

From this lab: `python3 dwarfstar_benchmark.py --plan`.
After building upstream and obtaining a trusted local artifact, execute:
```sh
python3 dwarfstar_benchmark.py --ds4-root "$DS4_ROOT" \
  --model "$DS4_MODEL" \
  --bench-sha256 "$DS4_BENCH_SHA256" --evidence-dir "$DS4_EVIDENCE" \
  --profile auto --smoke-only --confirm-local-rehash
```
For the full sequential ten-trial capacity screen omit the two filtering
flags and use a new evidence directory. Auto first, then 2/4/8/12 GB
requested expert cache. Fixed public upstream prose, 128 and 2048 prompt
tokens with up to 64 output tokens; native benchmark CSV is the source
of throughput. Context allocations 1024/4096. PLE stays file-backed.
Reuse original memory planner with existing reclaim-aware host monitoring,
zero active GitHub workers and no external guard bypass. A failed trial
stops the campaign; no automatic higher allocation following a failure.
Pinned upstream full file verification once (no-cache read) and stamp checks
between runs. Local pathful native logs are not public evidence.
No MTP: the pinned ds4-bench parser does not expose native Qwen4 --mtp.
MTP parity should use the upstream ds4 CLI in a separate matched test.
The benchmark does not qualify output quality, effective cache size,
serving memory admission, or a recommendation. All filesystem caching
is uncontrolled. No release authorization.
