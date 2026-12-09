# Metal direct shared-buffer transfer probe

Compile on Apple Silicon from the lab:

```sh
clang++ -std=c++17 -O2 -fobjc-arc -framework Foundation -framework Metal prototypes/metal/shared_transfer.mm -o /tmp/qwen-shared-transfer
/tmp/qwen-shared-transfer
```

A bounded synthetic 1/8 MiB fixture compares POSIX pread into a shared Metal
buffer against pread into CPU staging followed by memcpy into the same Metal
buffer. Four matched AB/BA repetitions, explicit GPU synchronization before
reuse and exact GPU output validation. Reports read/copy/GPU wall time;
filesystem caching is uncontrolled, and no physical SSD throughput, true
end-to-end zero-copy or llama.cpp integration is claimed. Hosted virtual
Metal may be absent; explicit skip is not qualification. Production path
must additionally prove actual GGML cache storage/stride/offset capability,
graph synchronization, scale metadata and admission accounting. No model
load or production mutation.
