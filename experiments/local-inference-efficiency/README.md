# Local inference efficiency

Research lab for native inference engineering, independent of Korgis. First campaign: Qwen4-35B-A3B UD-Q4_K_M on Apple Silicon. Keep the existing two GGUF shards; no automatic download, conversion, cache purge or production policy changes.

## Public results dashboard

[Qwen4 on Mac mini M6](https://daniele21.github.io/experiments/) shows the published comparison. The React app reads curated evidence at build time. The native Korgis/DwarfStar P0-1–P0-6A view is a separate research series from the earlier llama.cpp comparison; switch views with the navigation rather than treating their numbers as a paired comparison. No further quantization is included. Native results summarize 76 full inference trials, 20 16-token parity canaries and 240 isolated GPU measurements on real GGUF weight slices. Exact paired measurements, limitations and archive hashes are recorded in `web/src/native-evidence.json`; raw operator-owned archives, private paths and model weights are not committed. For local development, run `npm ci`, `node test-native-evidence.mjs`, then `npm run dev` in `web/`. `npm run build` creates the static dashboard. The diagnostic UI below accepts local evidence files.

The native view is an executive research case study, not a monitoring dashboard: headline paired evidence, trial distribution, three before/after diagrams, cache trade-off explorer, GPU findings, then the research decision. Technical comparisons and provenance are closed by default at the point where they become relevant. The UI uses a snapshot of the personal site's canonical `src/styles/tokens.css` (source blob `9a4a050fbcbb6f54c1e15fe663112e31cee77155`), its font families, semantic blue/neutral palette, 14 px minimum meaningful text, 44 px interaction targets and light/dark theme. No runtime dependency on the personal site or chart library. Font loading uses the same Google Fonts endpoints as the personal site, with system fallbacks.

Browser review: dashboard CI installs Playwright Chromium as test-only tooling, runs `test-executive-browser.mjs` at 1440/768/390/320 px, checks initial disclosure state, cache selection, responsive layout, theme switching and the earlier llama.cpp view, and uploads rendered screenshots for manual visual review. Automated checks are not a substitute for human visual approval. Raw physical evidence is unchanged.

## First slice

Python 3.11+ standard library; no installation or Korgis submodule required. From this directory:

```sh
python3 lab.py plan
python3 -m unittest discover -s tests -v
python3 lab.py ui
```

Open http://127.0.0.1:8765; the read-only dashboard shows planned variants and discovers local run reports. Use the file picker for additional reports. Planning entries are not observations. Three historical observations with source URLs are included in the UI and kept separate from comparable measurements. The UI never executes commands, starts models, or sends prompts.

An explicit manual smoke may query an **already running** loopback endpoint, if it is your own isolated runtime, no other workload is active, and you have verified headroom:

```sh
python3 lab.py smoke --endpoint http://127.0.0.1:1235 --model qwen4-35b-a3b-ud-q4km --variant korgis-managed --confirm-existing-runtime
```

It queries /v1/models then a single bounded non-streaming chat request, with no retries and a socket timeout. It does not activate, unload or stop an external process. On macOS, capture system swap before/after; unavailable stays null. Endpoint identity and effective configuration are **unverified** in this slice; smoke is not comparable throughput evidence. Reports go to results/raw/; no raw model text, private paths or credentials in reports. Import the generated JSON in the UI. Do not retry a refused or timed-out run until the endpoint is known idle.

## Independent input verification

Verify the existing bundle explicitly (streams both existing local files, no download; may warm the OS page cache, so do not include in timed results):

```sh
python3 lab.py verify-bundle --first-shard /path/to/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf --confirm-local-rehash
python3 lab.py verify-candidate --candidate-dir /path/to/build --expected-source EXACT_EXPERIMENTS_SHA --expected-tree EXACT_EXPERIMENTS_TREE
```

These checks do not authorize load; the first hashes both shards, the second checks build receipt and three executable hashes. No import of Korgis or private receipt. An observation is not automatically attached to an endpoint identity.

## Ownership

Experiments owns hypotheses, candidate patches, build provenance, experimental process supervision, measurements, comparison and visualization. Korgis owns production serving, admission, scheduling, artifact lifecycle and public telemetry. MCB owns task-quality comparisons. The existing root Korgis submodule is unchanged; this folder must work without it. No reverse dependency from Korgis to this experiment.

## Roadmap / gates

1. Native build, patches and synthetic reader tests ported from Korgis #304/#308 with MIT notice; hosted verification pending. See native/llama-cpp/README.md.
2. Build exact native candidates and verify model manifest, runtime configuration and numerical parity. No hardware claims from CI.
3. Implement independent bounded launch/stop supervision, continuous pressure/footprint/I/O sampling; exclusive reviewed central Mac task. Actual load blocked until that is reviewed and validated.
4. Compare E0–E3 on the same local checkpoint, context, seed, prompt tokens, and host; retain refusals. Then E4–E6; E7–E9 deferred. Use MCB for quality if needed.
5. Add measured comparable cohorts, repetitions, Pareto frontier, and drilldown; no rankings based on unverified smoke. Promote only qualified results to Korgis via explicit integration.

Historical source and evidence: https://github.com/daniele21/korgis/pull/308 and https://github.com/daniele21/local-runner-infra/actions/runs/47576302794. Latest actual loader stopped on paging growth; not a native allocation failure or proof of a 4 GiB inference footprint. Korgis security issue #286 remains separate and unresolved.

## Guarded loader qualification (implementation, not yet physical qualification)

The independent native workflow builds both serving and diagnostic binaries against the pinned upstream, retaining exact artifacts. The experimental `guarded-load` command requires an exact reviewed diagnostic artifact, existing verified shard files, explicit local rehash and exclusive host access. No server, decode or production admission change. It deliberately refuses native warning/critical pressure, missing counters, paging growth, insufficient headroom and unexpected allocator geometry. A 2 GiB single-request cap, 5 GiB cumulative request cap, 768 MiB metadata allowance, 4 GiB headroom plus 1.5x pending request, settling windows and process-group teardown remain in force. Rehash is outside the observation baseline. The lock prevents concurrent lab invocations only; central runner exclusivity must be ensured separately. Do not execute physical loading until the build, supervisor tests and separately reviewed Mac task are qualified. Results include a sampled timeline and phase/guard evidence; not inference or production memory bounds.

The dashboard run detail renders independent sampled series for available memory estimate, owned process footprint, compression, swap, native pressure and cumulative process reads. Missing samples break the line; no series is a claim of exclusive GPU memory or physical SSD traffic. It also exposes native phase completion, pending allocation and cleanup.

Central physical task must use `--require-single-runner`: refuse if the macOS worker count is not exactly one at entry, each sampled guard and post-cleanup. This is sampled evidence of other Actions workers, not proof that no unrelated application is running. Keep the 4 GiB floor, normal pressure and paging guards; no automatic retry.

## First bounded inference diagnostic

`guarded-infer` uses a separately identified v2 guarded-loader artifact and the same allocation, headroom, pressure, paging, worker-count and cleanup controls. Fixed raw prompt `Explain what local AI is.\\nAnswer:`, greedy, max 64 generated tokens, context 1024, batch 32, ubatch 8, 1 GiB expert cache, no pipeline or adaptive prefill. Native prefill and each subsequent decode call are synchronized and timed; supervisor acknowledgements between calls are excluded, inline allocation waits may be included. First sampled token comes from prefill; decode TPS counts only subsequent generated-token steps, excludes terminal EOG step. Partial progress retained on refusal. No serving, no benchmark comparability or quality claim. Token IDs are generated from the fixed public prompt, not user data. No automatic retries. Physical run only after separate native build and exact reviewed request.

## First-graph diagnostic

After physical run 47669536713 ended with unexpected EOF before a prefill completion, the v3 binary adds explicit native stage acknowledgements and a `guarded-prefill` probe using only the first token of the fixed prompt, then validates one sampled logit/token without further decoding. It preserves all memory caps. The supervisor drains stderr into a 32 KiB rolling buffer, exports only bounded source assertion facts, fixed exception categories and native exit/signal information; raw stderr and private paths never leave the process. A successful single-token probe is not a completed 64-token generation or quality proof.

### Prefill ramp

`guarded-prefill --prompt-tokens {1,4,8,32}` selects exactly N tokens from the same fixed longer raw prompt (first token shared with the original prompt), checks sampled logits, and stops without generating a continuation. Each size uses a fresh process/context, unchanged 1 GiB cache and microbatch 8. 32 is a multi-microbatch probe, not a 32-token microbatch. The central reviewed request executes 4, 8, 32 sequentially, retains each report, stops on first failure, and never retries automatically. OS cache state is not controlled; verification reads the GGUF before the baseline, so results are diagnostic, not comparable performance benchmarks. v4 receipt binds the supported probe sizes. UI labels probes separately from 64-token generation.

### 32-token batch boundary diagnostic

Physical prefill 4 and 8 passed, 32 failed with native exit 2 (`other_exception`, run 47697741491), no swap growth. The v5 candidate adds `guarded-prefill --prompt-tokens 32 --prefill-strategy chunked`: four explicit calls of 8 tokens, consecutive positions, final logits requested per chunk and synchronized. Each chunk has an acknowledged checkpoint. This is a diagnostic alternative, not a transparent fix or numerical-equivalence claim; it changes intermediate output selection and call boundaries. Native single-call 32 is retained as a distinct control. Fixed exception allowlist expanded. Historical physical aggregates are now visible without importing artifacts; no raw timelines fabricated.

### Zero-output microbatch hypothesis and generation

Run 47702491939: explicit 4x8 prefill PASS, native 32 FAIL in strict cache lookup. Upstream Qwen4 crops the last layer to requested output rows before MoE; a native batch requesting only the last logit can have earlier microbatches with zero output rows. Upstream get_slot_map rejects n_tokens==0 as well as insufficient slots. This is a falsifiable hypothesis, not a confirmed root cause. v6 diagnostic-only instrumentation records exact lookup branch, layer, routed dimensions, total experts and slot capacity without relaxing checks. `guarded-infer --prefill-strategy chunked` uses the full original raw prompt in at-most-8-token calls, then greedy generation up to 64 tokens. `guarded-prefill --prompt-tokens 32 --prefill-strategy boundary-outputs` uses one native 32-token call but requests output at every 8-token boundary. The unchanged native probe is the final control. These are isolated diagnostics, not serving or a numerical equivalence proof; no fallback to unmapped tensors is permitted.

### Confirmed zero-output boundary and conservative graph candidate

Physical run [47710498417](https://github.com/daniele21/local-runner-infra/actions/runs/47710498417): full 64-token chunked generation passed (10 prompt tokens, 3.8926 prefill t/s, 6.4250 decode t/s, 1,329,039,328 B sampled footprint, zero final swap delta, cleanup complete). Boundary-output 32 passed at 4.2692 t/s, final greedy ID 2695. Original native 32 failed exactly at layer 39 with zero tokens, 8 routed, 256 experts, 108 slots. The workflow passed because this was the explicitly expected negative control, not a successful native inference. The v7 isolated diagnostic build adds a graph-owner candidate: for causal file-only zero-output microbatches with no embedding/nextn/backend sampler request, avoid zero-row output gather, preserve complete final FFN and all state updates, omit unused final head. Graph reuse already keys on n_outputs. Other paths and cache refusal checks remain unchanged. This conservative candidate intentionally computes more than the minimum; do not promote before native 32 and native greedy continuation pass and output equivalence is assessed. No serving changes.

### P0 performance screening (v8)

Physical baseline [47727616128](https://github.com/daniele21/local-runner-infra/actions/runs/47727616128): corrected native prefill 32 = 5.9250 t/s, native decode 64 = 6.2841 t/s; all five guarded probes passed, three final prefill greedy IDs 2695 and exact 64/64 greedy token agreement. Final swap delta zero in all five. No general numerical equivalence or production claim.

Use `guarded-infer --profile serial-1g|serial-2g|pipeline-1w|pipeline-2w|pipeline-4w` with existing verified inputs and native strategy. Profiles change one factor at a time: 1/2 GiB cache with serial reads; pipeline 1/2/4 workers with 1 GiB cache. Same fixed raw prompt, context, batch, ubatch, file-only, 64 greedy tokens and existing 2 GiB single / 5 GiB cumulative caps. 2 GiB cache may refuse admission; do not override caps. 4/8 GiB deferred until separate guarded capacity qualification. Capture final cache-owner summary, logical reads/ranges, cache hits/misses, worker cumulative read time, upload time, sampled process reads and peak swap growth. Logical bytes are not SSD bytes; process reads are sampled, not exact disk totals. Missing or inconsistent pipeline evidence blocks qualification. Rehash warms OS page cache; do not call these cold disk tests. Compare output IDs and memory safety; repeat promising profiles before ranking. Adaptive/compact/wave lookahead disabled for isolated first screen.

### Bounded mapping warning recovery

Run [47756596809](https://github.com/daniele21/local-runner-infra/actions/runs/47756596809) was refused before inference during third mapping (1,671,168,000 bytes), native pressure 1→2, baseline 8,439,087,104 available estimate to 7,092,568,064 at refusal; compressor 14,319,255,552→14,989,312,000; pageouts +16,384, swap and swapouts zero. Cleanup confirmed. No new profile measurements. Experimental supervisor now allows observation-only warning during an already-admitted mapping, never a new grant or computation on warning. Child waits at allocation ACK until three normal stable samples. Cumulative warning duration <10 seconds; warning-window paging/swap growth <=4 MiB each and additional compressor growth <=256 MiB from first warning; existing hard caps and pending headroom remain, critical/unavailable pressure fails closed. A refusal is retained, no automatic bypass or Korgis policy change. Exact native subtree unchanged; previously qualified v8 binary can be reused with distinct supervisor source/tree verification.

### Prehash / posthash passive host qualification

Run [47758125683](https://github.com/daniele21/local-runner-infra/actions/runs/47758125683) was blocked before child spawn after bundle verification: pressure=2, estimated available 8,443,707,392 B, compressor 14,813,036,544 B, swap 0; no allocation, no inference. Successful zero-output regression began at approximately 9.89–10.35 GiB compressor versus 13.80 GiB in this refusal. Cause of host compression is not established, including whether rehash affects it. New supervisor passively samples up to 60 seconds before hashing and again after hashing, requires 3 stable normal samples and existing metadata headroom, preserves prehash reference across verification to reject >4MiB paging/swap growth, rejects critical/unavailable pressure and all existing hard floors. No rehash on persistent initial warning, no child or grants until posthash qualification; no pressure override, OS purge or process termination. Independent preflight_memory samples are retained even on refusal. Native build unchanged.

### Explicit reclaim-aware 1 GiB screen

`--memory-policy reclaim-aware` is an experiment, not a Korgis admission policy. Accept stable native warning (2) before/after hashing and between allocations; no requirement to return to normal just because the compressor occupies substantial memory. The child waits for a stable three-sample window with pending headroom before any grant in warning; every sample still checks the 4 GiB floor + 1.5x pending, existing 2 GiB single / 5 GiB cumulative caps, 128 MiB cumulative paging/swap and process allowance. Reject critical/unknown pressure immediately and >16 MiB paging/swap growth over a rolling 3s warning window; retain all samples. Existing strict policy remains default. Only 1 GiB cache inference profiles are eligible, 2 GiB remains strict. Stable warning is not evidence of safety for a larger model or production server. Do not purge or terminate unrelated processes.

### 2 GiB cache follow-up (v9)

Physical run [47759237285](https://github.com/daniele21/local-runner-infra/actions/runs/47759237285) qualified all four 1 GiB profiles under persistent native warning; 12 warning grants per run, 64 greedy tokens identical, zero observed peak/final swap growth, cleanup confirmed. Decode serial 5.3087, pipeline 1/2/4 workers 6.2385/6.5767/6.3702 t/s; cache hit 49.8737%, logical expert reads 21,841,346,560 bytes each. Strict 2 GiB preflight refused before launch, not a capacity failure. New v9 adds `pipeline-2w-2g` and allows reclaim-aware for reviewed 1/2 GiB inference profiles. No increase to 2 GiB single / 5 GiB cumulative caps (2 GiB cache may approach the latter). First run serial-2g, then pipeline-2w-2g if safe; compare integer token IDs against retained reference artifact 16033178193. Different build receipt and varying host cache state: single-run screening only; replicate before ranking. No serving authorization.

### Targeted cache-buffer headroom experiment

[47779944152](https://github.com/daniele21/local-runner-infra/actions/runs/47779944152) refused request 6, buffer 2,144,813,056 B after model_loaded and before context_ready. Last available estimate 6,180,896,768 B, compressor 16,146,546,688 B, native pressure 2, swap/swapouts zero. No actual cache allocation or inference. New explicit 2 GiB reclaim-aware profiles use 3 GiB + pending (including padding) only for the first 1.75–2 GiB buffer between model_loaded and context_ready; other grants and post-grant observations retain existing 4 GiB + 1.5x pending rule. Stable warning qualification, native device headroom, paging/swap guards, 2/5 GiB native caps, cleanup and exact output verification unchanged. Report the applied threshold per pending sample. Replay actual refusal in unit tests; physical qualification still required. Native binary unchanged. If device headroom or post-grant floor refuses, retain evidence rather than bypassing another control. No Korgis production change.

### Bounded multi-profile sweep (v10)

Rather than one CI cycle per cache size, the explicit `reclaim-sweep` experiment uses 2 GiB reserve + the complete pending request, stable warning, existing rolling paging and cumulative swap limits. Mappings retain their 2 GiB individual cap. Native and supervisor agree on per-profile caps: max single buffer max(2 GiB, cache); total cache+4 GiB (1 GiB=5 GiB, 2=6, 4=8, 6=10, 8=12). This is a material experiment-only relaxation, not the production admission policy. Device-local available+128MiB check remains. Run 1 GiB pipeline control, 2 GiB serial/parallel, 4/6/8 GiB parallel; fixed 10-token prompt/64 greedy outputs. Independently screen standard/adaptive/compact/lookahead prefill (32 tokens, 1 GiB, 2 workers, requested ubatch 8 or 32; report actual ubatch). Repeat top two qualified decode profiles twice more in interleaved order. Retain safe refusal records; stop on unsafe host trend, unconfirmed cleanup, unexpected protocol/native failure or exhausted campaign paging budget. Rehash each model use; no cold-cache claim. No model download, serving, or Korgis changes.

The source-owned `sweep.py` executes the fixed matrix in one exclusive central Mac job, preserves per-trial JSON and aggregate summary even when capacity is refused, uses an across-campaign paging baseline and ranks only exact-reference qualified observations. Three valid observations are required for a replicated median. The prior 64-token digest and 32-token final ID are from verified physical artifacts 16033178193 and 16020154104. A safe capacity refusal is not an infrastructure error; correctness regression and unsafe/unknown failure are. UI reports identify qualification, trial and effective geometry. Use the same arguments as guarded-infer, with `--evidence-dir`, `--confirm-isolated-sweep-and-rehash` and `--require-single-runner`.

### Sweep v2: bounded transient paging and one bundle verification

[47784267987](https://github.com/daniele21/local-runner-infra/actions/runs/47784267987) stopped at the first 1 GiB cache allocation after admission, at 17.86 s: swap/swapped-out +28,966,912 B in a single sample, pressure warning, available estimate 5,579,325,440 B, cleanup confirmed. This is actual small paging, not an OOM or failed model inference. New sweep-only budget permits up to 256 MiB/5 s on the warning rolling window, 512 MiB cumulative per trial and 1 GiB cumulative across the entire campaign (swap usage growth, pageouts and swapouts each bounded); immediate critical/unknown pressure, 2 GiB floor + pending, per-profile native caps, device headroom and cleanup checks unchanged. Idle preflight still requires stability; posthash may tolerate up to 64 MiB paging before settling. Verified bundle bytes are hashed once per process-local campaign and file stamps (device, inode, size, mtime, ctime, non-symlink) rechecked on every trial before/after use; no persisted trust or bypass for standalone commands. This reduces repeated 35 GB reads; measurements are warm/mixed cache, not cold. Test replays the observed paging burst and refuses larger bursts, cumulative overflow, critical pressure and low headroom. Prior 16 MiB/3 s and 128 MiB limits remain for non-sweep modes. No production policy change.
## M6 32 GiB backend comparison

The comparison uses the verified text GGUF and one sequence. The upstream
build uses v1.1.1 with guard hooks, lazy PLE, mmap and CPU-placed experts.
The streaming build uses the same upstream revision and the experimental
file-only loader, with a 1 GiB cache and either serial reads or two I/O workers.
Both builds use the same strict host and native allocation guards. A guard
refusal describes the attempted configuration and its limits.

Build both from a clean checkout of the exact upstream pin in `verify_inputs.py`.
Use new scratch destinations for each build and evidence directory.

```sh
python3 native/llama-cpp/scripts/build_qwen4_comparison.py "$LLAMA_CHECKOUT" "$SCRATCH/official" official
python3 native/llama-cpp/scripts/build_qwen4_comparison.py "$LLAMA_CHECKOUT" "$SCRATCH/streaming" streaming
python3 comparison.py --first-shard "$QWEN_FIRST_SHARD" \
  --official-artifact "$SCRATCH/official/artifact" \
  --streaming-artifact "$SCRATCH/streaming/artifact" \
  --evidence-dir "$SCRATCH/comparison"
```

The same fixed short prompt and 64-token cap precede the document test, which
uses the model chat template with thinking disabled at context 4,096. It validates
roughly 2,000 input tokens and checks the decoded answer against a specific JSON
object. Use `--streaming-only --document-only` for a follow-up limited to document
trials after the smoke screen. Three interleaved observations per workload are required
for a median, with successful cleanup and zero observed growth in host swap.
TTFT starts when the guarded process is allowed to evaluate the first graph
and ends when the supervisor observes the first token. The full bundle
verification requests Darwin's no-cache read flag to limit file-cache pollution.
Existing cached pages can still affect timings. Results describe text inference
through the diagnostic process.
