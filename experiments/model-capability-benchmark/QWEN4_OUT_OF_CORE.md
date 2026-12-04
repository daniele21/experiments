# Qwen4 out-of-core benchmark (experimental)

Status: integration candidate; no real inference or memory qualification yet.

Reuse MCB's Korgis managed lifecycle, provider, datasets, immutable evidence
and dashboard. Korgis owns native binary selection, complete artifact
verification and host admission. The local user inventory reported two shards,
35,184,587,040 bytes, 912 tensors, 11,520,258,048 PLE bytes and 20,703,084,544
routed expert bytes. These are metadata-only, not resident memory or a digest.
The projector is excluded. No automatic download, no raw model upload.

The model key is `qwen4-35b-a3b-ud-q4km`. MCB requires the exact official
llama.cpp v1.1.1 commit 1579b02545274244eb159d204218d8dfab37baf0,
a verified numbered-GGUF manifest for both shards, aggregate verified size,
activation fingerprint and actual resolved mmap + lazy on settings, auto expert
placement, context 8192, batches 128, one slot and thinking off from
`GET /v1/runtime/identity`. Reject mismatches before inference. No legacy
first-shard-size fallback for this artifact. This registry size is the
operator's observed variant. The operator's subsequent verification and
both native fit reports confirmed ordered bundle manifest
`sha256:ec0f689348a300bad004fb50feccb67914a5ca1263111c33d544a2f2d82e250c`.
The canonical MCB entry pins that exact manifest. CPU expert placement,
cache experiments and other artifacts require separately qualified runtime
configurations and result lineage, not an override to make the check pass.

## Preconditions (blocking)

Korgis PR #298 must be integrated and the exact binary and both local shards
verified. Run `local-llm verify-artifact qwen4-35b-a3b-ud-q4km` on Korgis.
The conservative envelope still counts all 32.77 GiB; do not lower or disable
the canonical admission guard to run MCB. On 32 GiB the full model is expected
to be rejected until a lazy envelope is calibrated and qualified on the real
Mac. The separate physical-device qualification belongs to Korgis. No paired
baseline with lazy off on an unsuitable host. Do not mix future hybrid expert
streaming, reasoning-on or different context into the same result lineage.

## Commands after qualification

Use the usual dedicated Korgis endpoint, loopback and admin API, with the
registered model, no-download and canonical 8192 context. Use the same
hardware and dataset revisions as the existing local benchmark.

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235/v1
export MCB_RESOURCE_TELEMETRY=1
export MCB_RESOURCE_SAMPLE_INTERVAL_MS=250
export KORGIS_CONTROL_TIMEOUT_SECONDS=900
export MODEL=qwen4-35b-a3b-ud-q4km
uv run --frozen model-bench validate-config --models "$MODEL"
uv run --frozen model-bench run --models "$MODEL" --capabilities structured-output \
  --profile smoke --run-group qwen4-ple-lazy-smoke \
  --output-dir results/scratch/qwen4-ple-lazy-smoke
```

Run the other smoke capabilities individually, then core individually in
the canonical order in HOW_TO_USE.md; publish only core results via
`model-bench project --rebuild --export-dashboard`. Report 468 cases only
after all five core capabilities finish. Preserve separate run IDs and
fingerprints; no fake or partial benchmark presented as success.

Per-case raw telemetry now preserves observed swap peak/delta and host guard
pressure/source when available. They are host-wide, sampled, not model-attributed
SSD I/O; no extrapolation of RAM savings from RSS. Native llama.cpp timing fields now project per-case prefill/decode durations
and rates with cached vs processed prompt counts, when actually emitted.
Start Korgis with --inference-cache-max-entries 0; MCB rejects an enabled or
unknown response cache before activation for this Qwen4 entry. Native slot
cache remains distinct from the Korgis response cache. No TTFT is inferred
from prefill or a nonstreaming response. TTFT, SSD I/O, actual Metal peak
and expert cache hit rate remain unqualified or unavailable. DuckDB projects nullable host metrics into current cells and run audit.
The run detail exposes the sampled swap peak, maximum signed per-case delta,
worst observed pressure and evidence case counts. Never sum case swap deltas.
Older projections are migrated additively; use the standard rebuild to reproject
existing JSONL evidence. No changes to quality or Pareto scoring.


Korgis Darwin resource observation also provides process physical footprint
and cumulative disk-read/page-in counters. MCB accepts these only for an
owned backend process; read deltas require the same measured kernel process
epoch throughout the case and nondecreasing measured values. The run audit
shows sampled peak footprint, mean case OS-accounted read rate, maximum
page-in delta and coverage. These are not exclusive Metal allocations or
physical SSD bandwidth. No automatic safety/fit claim is derived.
