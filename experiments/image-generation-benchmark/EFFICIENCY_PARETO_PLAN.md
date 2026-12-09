# Local Image Generation Efficiency — implementation plan

**Status:** first implementation under review; live validation pending (PR #147).  
**Owner:** Experiments, image-generation-benchmark.  
**Decision:** optimize perceived quality under latency, memory and (when measurable) energy budgets, rather than maximize resolution alone.  
**Baseline:** main at `12e38bd` (Kandinsky ImageSR integration); Visual Benchmark Studio PR [#143](https://github.com/daniele21/experiments/pull/143) is a UI dependency, not assumed merged. Raw Pixels fix [#142](https://github.com/daniele21/experiments/pull/142) is included in #143.

## 1. Research questions and falsifiable hypotheses

- H1: native 512 → Kandinsky x2 may deliver comparable or higher preference than native 1024 with lower warm end-to-end latency.
- H2: native 256 → Kandinsky x4 may enable lower resource budgets at the cost of prompt fidelity, particularly typography and structured objects.
- H3: Kandinsky may outperform a conventional interpolation of the exact same source; benefits may vary by category and creativity.
- H4: no universal winner is assumed; a hybrid configuration may be dominated by a native or conventional one.
- H5 (follow-up): measured category-dependent preferences may enable a constrained, adaptive on-device pipeline router, evaluated on held-out prompts.

Success is a reproducible, interpretable comparison, including negative results. Do not equate pixel count, sharpness, difference-map intensity, or inferred quality with measured quality. A faster native generator plus SR is not automatically more efficient.

## 2. Scope and experimental matrix

### First release: equal final resolution

Use the existing Korgis FLUX.3 Image Klein GGUF Q5_K_M and Qwen Image 2.1 Turbo GGUF Q4_K_M configurations. Preserve the existing sampler, steps, CFG, quantization and runtime per generator unless a size constraint requires an explicit new configuration. Fix creativity=4 for SR (existing x2/x4 arms use 5, so override explicitly). Record exact model/revision/weights hashes where obtainable.

| Pipeline | Native generation | Treatment | Final target |
|---|---:|---|---:|
| native-1024 | 1024×1024 | none | 1024×1024 |
| native-1024-sr1 | 1024×1024 | Kandinsky x1 | 1024×1024 |
| native-512-sr2 | 512×512 | Kandinsky x2 | 1024×1024 |
| native-256-sr4 | 256×256 | Kandinsky x4 | 1024×1024 |
| native-512-lanczos | 512×512 | Pillow Lanczos x2 | 1024×1024 |
| native-256-lanczos | 256×256 | Pillow Lanczos x4 | 1024×1024 |

Two generators × six pipelines = 12 candidate arms. Native low-resolution files are also stored as inputs but do not enter the equal-resolution quality ranking. Raw Pixels (nearest-neighbor-style display) is a visualization mode, not the conventional baseline; actual Lanczos output is a separately persisted, measured artifact. x1 is a refinement at the same size, not an increase in pixel count.

### Mandatory feasibility gate (before production runs)

1. Probe each generator at 256, 512, 1024 using the installed Korgis runtime; inspect the actual decoded output width/height, response metadata, effective generation settings, memory admission and failures. Request size alone is insufficient; detect silent rounding/upscaling or internal minimum resolution where observable. Record any unknown internal generation size.
2. Check installed Kandinsky GGUF/runtime supports the exact x1/x2/x4 factors and requested creativity. Do not assume the x1-named weights file works for all scales without a real-device test.
3. Validate that original and treatment hashes are distinct where appropriate, that the treatment references the exact source, and that final dimensions are verified from the image. A legitimate identity output need not change its hash.
4. Unsupported sizes are excluded with explicit reasons. Do not silently substitute 512 for 256 or downsample a 1024 generation and label it native 256. Downsampled-source experiments are a separate restoration/SR track and are ineligible for native efficiency claims.
5. Keep Korgis memory admission and safety guard enabled. No bypass to make a run fit.

### Prompt suite and profiles

Add `prompt_suites/resolution_efficiency_v1.yaml` with 24 versioned English prompts (4 in each category). Store concrete expectations, optional reference region, and task-specific negatives. Select a deterministic, versioned subset rather than relying on changing category names.

| Category | Four cases (initial specification) |
|---|---|
| microtextures | extreme iris/eyelashes; parrot feathers; embroidered denim/seam; PCB traces/solder |
| portraits | elderly skin/silver hair; side-lit freckles; curly hair portrait; glasses/eye reflections |
| products | skeleton watch; perfume bottle/glass caustics; stitched sneaker; brushed metal jewelry |
| architecture | Gothic rose window; geometric mosaic; dense city roofs; modern stair/rail geometry |
| landscapes | forest waterfall; alpine pine/snow; rocky coastline; grass/flowers at dusk |
| typography/design | coffee package exact text; minimal event poster; fine infographic labels; repeating geometric vector-style design |

Every prompt must specify the intended scene, constraints, and (where relevant) exact requested text. Avoid adding text to texture-only cases. Include hard cases and failures; no post-hoc cherry-picking. Prompts are synthetic benchmark inputs, not evidence of model capability.

| Profile | Prompts | Seeds per prompt | Native generations | SR | Lanczos | Final arms |
|---|---:|---:|---:|---:|---:|---:|
| efficiency_smoke | 3 | 1 | 18 | 18 | 12 | 36 |
| efficiency_pilot | 12 | 2 | 144 | 144 | 96 | 288 |
| efficiency_robust | 24 | 3 | 432 | 432 | 288 | 864 |

Counts assume both generators support every size and all arms succeed; native source is reused within each generator/size/prompt/sample. Final arms exclude additional low-res input artifacts. Smoke uses three fixed representative prompts (microtexture, portrait/product, typography); pilot selects two per category; robust all four. Fix the profile seed and deterministic prompt selection; persist actual sample seeds and provider-reported effective seeds. Equal seed across resolutions/models is a matching experimental condition, not a guarantee of matching latent content. Keep evaluation and test seeds/prompt sets versioned.

## 3. Backend architecture and reproducible execution

### Reuse existing code

- `models.yaml`, `runtimes.yaml`, `config.py`, `planning.py`: resolved model options, generation overrides and base dependencies.
- `runner.py`: base-first execution, source cache, evidence CSV, artifact persistence and provider adapters.
- `providers/kandinsky_imagesr.py`, `refine.py`: exact source image treatment and local SR.
- `upscale_run.py`, `showcase_imagesr.py`: separate synthetic degradation tracks; do not reuse their downsampling for native efficiency.
- `scripts/mac_resource_probe.py`, `scripts/run_mac_pilot.sh`: existing read-only Mac telemetry and admission safeguards.
- Existing blind review, Vite results API, and Visual Studio branch.

### New modules (proposed paths, adjust only with documented rationale)

| File | Responsibility |
|---|---|
| `pipelines.yaml` | Explicit pipeline specs, target size, treatment, creativity, runtime, immutable arm IDs |
| `src/imagegen_bench/pipelines.py` | Resolve dependency DAG, validate capability/size, produce dry-run and per-case execution plan |
| `src/imagegen_bench/interpolation.py` | Deterministic Pillow Lanczos PNG treatment, real latency and source hash |
| `src/imagegen_bench/efficiency.py` | Orchestrate native generation once per source key, fan out treatment arms, persist checkpoints |
| `src/imagegen_bench/resource_telemetry.py` | Stage markers, process/host measurement adapter, coverage and scope labels |
| `src/imagegen_bench/quality_scoring.py` | Blind schedule, vote ingestion, criterion estimation, confidence/coverage |
| `src/imagegen_bench/pareto.py` | Pure dominance, filtered frontier, constrained selection, exclusions |
| `scripts/run_efficiency.py` | Dry run, capability preflight, execute/resume, progress/ETA |
| `scripts/evaluate_efficiency.py` | Ingest votes, validate lineage, emit executive data with no invented values |

Current runner cache is keyed by model key, prompt and sample; use distinct **resolved native source IDs** for each size/effective configuration. Either extend the runner with explicit resolution-aware arm IDs or use an orchestrator that delegates to the existing providers with isolated IDs. Do not modify the public Korgis model identifier to encode resolution. Preserve old runner and existing manifests. Source cache identity includes generator/runtime/model revision, effective generation config, prompt ID/text hash, sample/seed, and native size; resume only if the matching artifact hash verifies. Treatment cache includes exact source SHA-256, method, version, factor, creativity and effective settings.

### Execution

For each case: generate three native inputs per model (supported sizes only); persist exact PNG/original bytes, then run each dependent treatment on its correct artifact. The scheduler may group by model to manage residency, but real E2E timing must be measured in an independent pipeline execution mode, not inferred from a cached batch.

Use deterministic planning, bounded retries and checkpoints, atomic evidence writes, explicit failure/dependency states, no overwrite of a successful verified artifact. Progress shows current stage, completed/planned/skipped, elapsed and ETA based on observed stages. Repeated generation needed for latency measurement is explicitly separated from quality evaluation. No cloud calls in local profiles. Record execution order and environment fingerprints.

Proposed CLI (to implement; not executable yet):

```bash
cd experiments/image-generation-benchmark
uv run python scripts/run_efficiency.py --profile efficiency_smoke --dry-run
uv run python scripts/run_efficiency.py --profile efficiency_smoke --preflight
uv run python scripts/run_efficiency.py --profile efficiency_smoke --output-dir results
uv run python scripts/run_efficiency.py --resume results/<run_id>
uv run python scripts/evaluate_efficiency.py --run-dir results/<run_id> --votes votes.json
```

Dry-run must show resolved model options, source reuse, final dimensions, estimated counts (not guessed runtime), and any unsupported arms without provider calls.

## 4. Data contracts and lineage

Use the existing run directory/evidence/artifact conventions. Extend versioned metadata rather than rewriting historic files. Keep generated evidence and human preference separate.

| Artifact | Required fields / semantics |
|---|---|
| `manifest.json` | schema version, run ID, profile/suite version and hash, code revision, host/runtime fingerprint, model specs and effective configs, execution policy, requested/unsupported arms |
| `pipeline_evidence.jsonl` | pipeline ID; prompt/category/sample; native source ID, hash, actual size; treatment ID/method, scale, creativity; final artifact ID/hash/path/actual size; validity/status; attempts; stage references |
| `stage_measurements.jsonl` | stage/case/pipeline IDs, timestamp/monotonic duration, retry/load/transfer policy, runtime, timing scope, status, telemetry window reference |
| `resource_samples.jsonl` | monotonic timestamp; stage ID; measured counters/units/scope; sampling interval; missing/error reason; no secrets or private prompt text in telemetry |
| `blind_schedule.json` | schedule version/seed, case/pair IDs, blind A/B orientation, eligible criteria, artifact IDs, schedule hash; answer mapping withheld in UI |
| `votes.jsonl` | schedule hash, pseudonymous reviewer ID, pair/criterion, A/B/tie/skip, timestamp, deduplicated vote ID |
| `executive.json` | aggregation version, eligible cohort, metric estimates and intervals, case/vote coverage, exclusions and reasons, confidence/limitations, frontier by axis; null for absent metrics |

The exact API surface and evidence format should integrate with the existing Vite middleware, preserving legacy Comparison and Blind Review. Artifact paths must be confined to run root. Reconstruct pairings only on the same prompt/sample and exact source for within-source comparisons; verify source hashes, not just model name. Merge cross-run data only after validating identity, suite, seeds, device, timing policy, and comparable runtime versions.

Pipeline ID is stable over the canonical effective configuration (generator, runtime/version, quantization, native size, treatment/model version, factor, creativity and options). Separate case ID and run ID. Avoid storing absolute local paths in exported public evidence.

## 5. Performance telemetry and measurement protocol

Measure warm and cold separately; require explicit, documented residency policies. Warm mode preloads/warms the relevant runtime(s) and excludes warm-up from samples; cold mode starts with models unloaded and includes loading/transition time where applicable. A pipeline requiring model eviction/reload must include that cost in its defined E2E scope. Use fixed hardware, OS/runtime versions, power mode, background load and sampling settings. Alternate or randomize run order in blocks and record thermal state when available. Run sequentially for resource attribution, not parallel GPU workloads.

| Metric | Definition / caveat |
|---|---|
| generation_ms | measured native generation stage, with scope specified |
| treatment_ms | measured Lanczos/SR stage |
| e2e_ms | monotonic wall time from pipeline start through final artifact; distinguish cached stage sum as an estimate |
| p50/p95 latency | per pipeline, comparable successful measurement cohort; display sample size |
| reliability | valid final outputs / attempted eligible cases; failed runs are not silently dropped |
| peak_process_rss_bytes | attributable process or process-tree RSS over a measurement window; not unified GPU memory |
| host memory pressure | available macOS indicators, reclaimable RAM, swap/paging deltas; no claim that these equal model peak memory |
| peak_pipeline_memory | only if a validated, comparable collector exists; never add two stage peaks or relabel process RSS as unified memory |
| energy_j | integrate actual sampled power over a defined time window; label wall/host/process scope, calibration, coverage and idle treatment |
| output_bytes / resolution | measured final artifact bytes and decoded dimensions |

Use existing admission preflight and telemetry. Extend with stage markers and process discovery (Korgis server, native inference and Python SR), record sampler coverage and child-process scope. Where measurement is not available, persist null with reason. No sudo prompt, privileged tool requirement or battery/energy estimate hidden in the default path. Energy collector is optional, opt-in, hardware-dependent; do not claim a per-model energy figure from TDP or elapsed time alone. If measured at host level, report system energy, not isolated accelerator energy. Define coverage/quality gates for every axis before plotting. At minimum use latency for MVP; memory and energy only become selectable after comparable evidence exists.

Separate batched quality-generation timing from independent latency runs. Smoke validates plumbing, not performance conclusions. Pilot target at least 3 timed repeats per selected case/pipeline where feasible; robust target 5, with a predeclared representative subset if cost requires it. Record actual sample sizes. Report medians and dispersion, and bootstrap over cases/blocks where appropriate. No universal claims from one Mac.

## 6. Quality evaluation and statistics

### Blind review

Evaluate only equal-size valid final images for efficiency rankings, with the same display policy and neutral zoom across both sides. Hide pipeline names, latency, factor, resource data and filenames; randomize A/B with a stored seed. Do not use the Raw Pixels demo view as the quality judgment for equal-resolution finals. Show the prompt, criteria guidance, and independent choices A / B / tie / skip. Use independent reviewers when practical; record anonymized IDs and avoid double counting.

Four primary criteria (higher is better):
- visual quality: realism/aesthetics/coherence;
- prompt adherence: stated content, counts, layout and exact text where relevant;
- detail quality: plausible, coherent textures and fine details (not simply sharpness);
- artifact control: absence of glitches, duplicated or invented structures, malformed text.

Weights 40/30/20/10 are a proposed optional secondary composite, not ground truth. Report individual criterion results and make weights explicit. Add fidelity-to-source separately for paired SR/restoration when the exact input is available; native generation across sizes has no aligned ground truth. Use OCR/text checks for exact requested text as separate evidence, not automatically a human preference score.

### Pair schedule

12 arms imply 66 unordered pairs per case; do not force all comparisons. Construct a deterministic, connected, approximately balanced comparison graph:
- mandatory same-source SR vs Lanczos for x2/x4, per generator;
- mandatory hybrid vs same-generator native 1024; native 1024 vs x1;
- cross-generator anchors at comparable target resolution, plus rotated extra edges to balance degree across cases/categories.
- Failed or absent arms are reported, not substituted with a different scale. Connectivity and coverage are validated after filtering. Provide a dry-run pair-count and reviewer workload.
- Target at least 12 distinct prompt/sample cases and two reviewers for exploratory pilot conclusions, with each candidate compared against at least two opponents and a connected graph per reported cohort. These are minimum exploratory gates, not guarantees of statistical precision. For category-specific results with sparse observations, show direct preference counts/intervals and insufficient-coverage status rather than rank confidently.

Fit per-criterion Bradley–Terry with a documented tie strategy (prefer Davidson tie extension; a transparent half-win approximation is acceptable for initial exploratory estimates if labeled). Use a regularized identifiable model, common anchor, convergence/connectedness checks, and case-cluster bootstrap intervals (reviewer clustering if supported). Report relative score as win probability against a fixed declared anchor or a latent-score axis; never call it absolute image quality. Keep score scale and anchor consistent within each cohort. Optional weighted aggregate requires defined normalized per-criterion scores, explicit missing-data policy and weights; do not average incomparable arbitrary scales. Export wins/ties/losses, vote counts and uncertainty. If evidence is insufficient, quality remains null and the arm stays outside quality Pareto charts.

### Uplift and failure analysis

Direct paired SR vs Lanczos on the same artifact: report wins/ties/losses, win rate with ties explicit, preference uplift relative to 50% under a declared tie convention, intervals and case counts. Break down by generator, factor, category and creativity. Use the same input lineage. x1 compares against native same-size source. Surface both positive and negative examples with matched before/after, prompt adherence and fidelity notes. Avoid using unaligned images for pixel-based fidelity metrics.

## 7. Pareto engine

A point A dominates B if A is at least as good in all selected objectives and strictly better in at least one. Maximize quality/reliability; minimize latency, memory and energy. Exact equal points both remain non-dominated. Use unrounded values, deterministic sort, explicit metric direction and units. Do not convert null to zero. Reject non-finite/out-of-domain data.

For MVP: quality versus measured warm p50 E2E latency; additional 2D frontiers quality vs memory / energy only when valid comparable evidence exists. Distinguish a 2D projection frontier from the joint multi-objective frontier. Calculate both from selected eligible points; mark axis, criterion, cohort, coverage, target resolution, timing mode and hardware. Category filters recompute from underlying observations; do not reuse global estimates without labeling. Selection constraints exclude unknown metric values, not optimistically treat them as below budget.

Quality and latency aggregates must refer to a declared common comparable cohort (or explicitly show differing coverage and withhold strong dominance claims). Exclude failed arms below a declared reliability gate (pilot default 90%, configurable and visible). Do not conceal failures from the table. Mark point-estimate frontier as exploratory; add bootstrap frontier membership frequency or uncertainty-aware dominance as follow-up. Overlapping intervals are not proof of equivalence or dominance. Avoid an automated 'winner' if quality evidence is sparse; return all tied alternatives under the chosen constraints.

Required pure functions: `dominates(a,b,objectives)`, `pareto_frontier(points,objectives)`, `select_under_budget(points,constraints,objective)`, and cohort/eligibility validation. CLI and UI consume the same versioned executive payload. If UI recalculates for selected subsets, validate parity with backend fixtures. Include tests for ties, all-dominated except one, trade-offs, missing values, mixed directions, constraints, filters and empty sets.

## 8. Executive UI (image-first)

Add an Executive view to the existing Comparison/Blind Review navigation, built on Visual Studio PR #143. Keep Gallery/Matrix/Impact/Detail Inspector, Raw Pixels default for demonstrations, true Native 1:1, and advanced conventional baseline comparison.

| Component | Primary interaction |
|---|---|
| EfficiencyFrontier.jsx | scatter with selectable latency / memory / energy, quality criterion, models, category, cold/warm; explain missing points; selected-arm details |
| DecisionExplorer.jsx | max latency and optional measured memory/energy budgets, quality criterion, best eligible alternatives and trade-offs |
| KandinskyUplift.jsx | paired preference bars per category/scale/model with interval and case count |
| FailureGallery.jsx | matched negative examples and inspection deep links, including text or fidelity regressions |
| CreativityAnalysis.jsx (follow-up) | creativity vs preference and fidelity, exact source comparison |

Use SVG or existing chart components without a new dependency unless necessary. Differentiate Native / SR / Lanczos by shape and accessible legend as well as color. Frontier line only connects non-dominated observed points; no implication of continuous attainable interpolations. Mark confidence and units. Provide a compact sortable data table, export JSON/CSV, responsive layout and dark theme. Every point links to the actual case images in Visual Studio (run, prompt/sample, pipeline). Executive empty state must explain how to generate evidence and import blind votes; no fake data in production UI. Keep metadata progressively disclosed.

## 9. Milestones, dependencies and definition of done

| ID | Workstream | Depends on | Acceptance gate |
|---|---|---|---|
| W0 | Capability probes and UI baseline | none | Real-device probes for both models and supported resolutions; record exclusions; PR #143 build/browser verification before UI integration |
| W1 | Pipeline specs, prompt suite, profiles, dry-run | W0 for live sizes | deterministic 12-arm plan (or documented subset), expected counts, source identity and size tests |
| W2 | Native execution + Lanczos/SR lineage and resume | W1 | one smoke run; hashes and dimensions verified; no repeated generation per shared source; failures/resume validated |
| W3 | Telemetry and measurement policy | W1; real test after W2 | separate warm/cold timing, stage scope and coverage, missing values explicit; memory admission unchanged |
| W4 | Balanced blind review + quality aggregation | W1/W2 contracts | seeded connected schedule, A/B hidden, vote import/dedup, criterion scores/uncertainty and coverage checks |
| W5 | Pareto and budget engine | W3/W4 contracts | unit tests incl. null/eligibility/cohort, golden fixtures, deterministic JSON export |
| W6 | Executive UI + Visual Studio integration | W5, PR #143 validated | interactive axes/filters/budgets, click-through, empty states, mobile/dark mode, no dummy scores |
| W7 | Smoke E2E then pilot | W2–W6 | successful local workflow from dry-run → generation → votes → executive; inspect artifacts and results, document failures; no automatic pilot until smoke accepted |
| W8 | Creativity, restoration, other SR, routing | W7 | independent protocols below; no scope creep into MVP |

W3/W4/W5 can develop in parallel against agreed schema fixtures while execution is built; W6 can use explicit test-only fixtures. Merge in dependency order, keep main runnable, use focused branches/PRs. Plan updates live in this document with dates, commit links and completed acceptance criteria; avoid claiming completion from a code push alone.

### Test plan and commands

- Python: configuration resolution (including 256 unsupported), deterministic suite selection, DAG/cache keys, exact source lineage, dimension verification, Lanczos artifact integrity, missing/failed arms, resume and atomic writes, no cloud side effects, timing scope and telemetry nulls, vote schedule and ingestion, quality convergence/coverage, Pareto and budgets.
- JS: aggregation fixture parity, filter/selection state, disabled unavailable axes, exact sample/scale pairing, no fabricated scores, deep links, regression of existing comparison and blind-review.
- Browser/manual: responsive/dark layout, keyboard access, actual image zoom, sliders, chart filters and empty/error/loading states on real run.
- Existing tests must pass:

```bash
cd experiments/image-generation-benchmark
uv sync --extra dev
uv run pytest
uv run ruff check src tests
cd ui
npm ci
npm test
npm run build
```

Use a fake provider / deterministic small PNG fixtures in CI; no expensive local inference or cloud credentials in default CI. Add optional real-device smoke commands. Publish a manifest, exact benchmark code revision, test outcomes and known limitations with each analysis. Never publish private paths, credentials, or personal images.

## 10. Follow-up tracks (after MVP)

### Creativity sensitivity

Use eight fixed prompt/sample inputs per generator (16 total), a single chosen factor, and creativity 0/2/4/6/8 = 80 SR invocations. Same source/hash for all levels; fixed seed if supported, otherwise record uncontrolled randomness and repeat where needed. Compare against Lanczos/identity and across levels. Measure human preference, source fidelity, artifact rates and latency. Treat category-level findings as exploratory. Follow with factor × creativity grid only if justified.

### Restoration / ground-truth SR

Start with a fixed, license-verified subset (e.g. DIV2K, Urban100, Set14, RealSR, Manga109 where permitted). Verify access, licenses/redistribution and ground-truth pairing before selecting or downloading. Manifest source URL/version, image IDs, checksums and preprocessing. Keep data separate from generated-prompt benchmark. Test synthetic x2/x4 degradation, JPEG compression, blur and real low-res where paired reference exists. Compare nearest neighbor (rendering/demo), bicubic, Lanczos and an independently integrated Real-ESRGAN baseline. Compute PSNR/SSIM with documented color/crop/alignment protocol, optional LPIPS/DISTS with pinned weights; report perceptual/fidelity trade-off. Never assert recovered historical or facial details are authentic. No medical or identity claims.

### High-resolution and adaptive routing

After hardware gate, compare native 2K/4K where supported with 1K→2K/4K pipelines. Use equal target size, measured stage resources and same quality protocol. Explore a category-specific routing policy trained on pilot/robust evidence, then evaluate on a held-out prompt suite and compare to a fixed best baseline; include router overhead and feasibility. No claims of generalization without held-out results.

## 11. Risks, explicit decisions, current state

- 256 native support and x2/x4 GGUF behavior are unverified on the target Mac; W0 can narrow scope.
- Current macOS collector provides run-level RSS/swap diagnostics, not true per-pipeline unified memory or energy. Energy and validated peak memory are conditional features, not blockers to latency-first MVP.
- Equal seed does not align independent outputs; ground-truth restoration is a different task.
- Quality review is expensive and subjective. Predefine criteria/coverage and keep uncertainty visible; do not optimize the suite using the test outcomes.
- The previous Visual Studio branch has logical tests but no confirmed Vite/browser validation; merge only after verification.
- Chosen first-release defaults: local two-generator matrix, 1K target, creativity 4, explicit Lanczos controls, six categories, separate prompt/sample cases, latency-first frontier. These are design choices, not measured optimal configurations.
- No new generation, telemetry measurement or code implementation is performed by adding this plan.

**Next execution:** W0 + W1; prepare capability probes, versioned prompts and dry-run pipeline specs. W2–W6 follow on agreed contracts, with smoke as the release gate.


## 12. Implementation checkpoint — PR #147 (2026-11-30)

- W0/W1: 24 prompts, three profiles, resolution-aware arms and capability-gated CLI implemented. Live probe pending.
- W2: cached quality generation and Lanczos/size/hash verification implemented. Resume/checkpoint and quality-generation ETA remain pending.
- W3: independent randomized per-pipeline wall-time trials with progress/ETA and optional macOS sampled RSS/swap/host diagnostics. Uncontrolled residency; cold/warm protocol, unified-memory and energy measurement pending.
- W4: private schedule, portable blind bundle, reviewer-bound vote imports, regularized Bradley–Terry (half-win ties), case bootstrap and common-cohort gates implemented. Reviewer uncertainty and category-specific inference pending.
- W5: criterion-specific quality/latency frontier, reliability and budget eligibility, explicit missing evidence and descriptive paired uplift implemented. Memory and energy axes remain unavailable.
- W6: Executive tab plus Visual Studio from #143, separate Lanczos control and all-final-pipelines view. Category-filtered frontier, failure gallery, and deeper visual navigation pending. Browser/build unverified.
- W7/W8: not executed. No measured model quality or latency claims yet.

Verification in this checkpoint: three local pytest cases for the exact published Bradley–Terry and resource telemetry modules (source blobs matched); six studio-model assertions executed in JavaScript with a minimal test harness. Full Python suite, lint, npm/Vite build, CI and real Mac smoke are not verified. GitHub connector read/write available; container cannot resolve github.com to clone. All work remains on the review branch.


## 13. Hardening checkpoint — 2026-11-30

- W2: checkpoint-enabled runner, atomic CSV replacement, exclusive lock, plan fingerprint,
  hash/size/lineage restore, progress/ETA and explicit resume of already committed rows.
  Provider initialization failures are recorded in checkpoint mode.
- W5/W6: category-specific quality and timing cohorts (same coverage gate), actual paired
  negative preference examples and invalid-output gallery. Old report schema remains readable.
- W8: isolated fixed-source creativity sweep at one factor, balanced common case selection,
  explicit dry-run/execute, preserved source/output checksums. Sensitivity scoring/UI pending.
- W3: independent runner wall time remains uncontrolled residency; no new energy or
  unified-memory measurements. A controlled lifecycle protocol requires Korgis-side capability
  verification and a real Mac. Timing resume is still pending.
- Tests added for checkpoint corruption, failure preservation, scoped failure gallery.
  Full Python suite, lint, npm/Vite build and real-device smoke remain unverified in this turn.


## 14. Stabilization checkpoint — 2026-11-30

- CI run 46465807735 on commit 5c06ff9 passed Ruff, 73 Python tests (including a network-free PNG/Lanczos end-to-end checkpoint test), 62 JS tests and Vite production build.
- Added atomic independent timing resume and opt-in Korgis model switching using the existing loopback admin contract; the timing scope remains uncontrolled residency with switch cost included when opted in. Real Mac validation, controlled cold/warm, actual peak unified memory and energy remain open.
- Pillow is now required; regenerate the tracked uv.lock before frozen installs. No model downloads or real inference were executed in this checkpoint.


## 15. Local readiness and reproducibility

- CI run 46466604456 on commit 3061186 passed 79 Python tests, 62 JavaScript tests, Ruff and Vite.
- Added `--check-local` to inspect resident generators, installed registry entries (managed mode), idle status, Python dependencies, configured GGUF paths and free disk space without inference or runtime mutations.
- Corrected generator allowlist when preflight excludes one generator; local model switching remains opt-in on a dedicated instance.
- Updated `uv.lock` from the actual uv-generated CI diff (verified resulting Git blob `b9ed657131715ad36461a260a00279b42325093b`); CI now uses locked sync.
- Actual 256/512/1024 generation and SR factor support, complete pipeline cold/warm, unified-memory and energy measurements remain real-device validation gates. No local inference performed here.
