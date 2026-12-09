# RedactGuard Benchmark Lab

Local React/Vite workspace for presenting benchmark results and exploring their evidence.

The UI does not copy or transform benchmark output. A small Vite middleware reads the
experiment's `../results` directory directly, so completed runs become available without
rebuilding a static dashboard.

It discovers:

- direct runs in `results/<run-id>/`;
- incomplete/interrupted direct runs that only contain per-model JSONL evidence;
- managed suites in both `results/suite/<suite-id>/` and
  `results/suites/<suite-id>/`;
- paired `quality/` and `latency/` outputs when both are present.

Incomplete runs are labelled `partial`. Their provisional metrics are recomputed from
the completed scored JSONL rows, so evidence is still inspectable even when the Python
process stopped before writing `manifest.json` and `metrics.json`.

## Run

Install dependencies once:

```bash
npm --prefix ui install
```

Then launch from the experiment root:

```bash
uv run redact-bench ui
```

or directly:

```bash
npm --prefix ui run dev
```

Open <http://127.0.0.1:5173>.

The run index refreshes every five seconds. Selecting a run loads its current
`manifest.json`, `metrics.json`, optional `failures.json`, and paired latency metrics.

## UI scope

The dashboard intentionally stays read-only. Benchmark execution remains owned by the
Python CLI; the React app only visualizes evidence already written under `results/`.


## Workspace journey

The entry page (`/client/experiments`) is an experiment library organized by dataset.
SPACCC, ASQ-PHI, E3C, synthetic healthcare, realistic documents, challenge and
ambiguous datasets stay separate. Unknown and partial runs remain accessible.
The library does not load document payloads or silently select a benchmark.

1. Choose a dataset, then an execution identified by date, case count and models.
2. **Risultati** presents a same-execution summary, model measurements and gold scope.
   **Stampa report** prints this view without workspace navigation.
3. **Casi & errori** filters and compares documents, then opens the existing masked
   annotation inspector. Missing or unverifiable source text remains unavailable.
4. **Confronto dataset** shows each model's latest eligible measurement per exact
   dataset version. Every cell links to its original execution; scores are never
   averaged across datasets.

Technical diagnostics remain under **Analisi tecnica**. Existing model/document
URLs remain valid, and the selected run is preserved through document navigation.
The workspace supports light/dark/system appearance and responsive layouts.

## Presentation Studio (visual prototype)

Open `http://127.0.0.1:5173/presentation.html` while `npm run dev -- --host 127.0.0.1 --port 5173 --strictPort` is running. The sidebar also links to the studio. Four portrait scenes use one deterministic 775-frame clock, with a scene picker, playback, scrubber and PNG export. Scenes 1–3 are fictional design examples, not inference results. Scene 4 uses a small allowlisted projection of the public Hard Cases snapshot (source blob, run and cohort pinned in `src/presentation/evidence.js`). The studio does not read local private data or invoke inference.

Install the existing shared director dependencies in `../../../packages/demo-director` with `npm install` and `npx playwright install chromium` (Node >=22.18). From this UI directory, with Vite running:

```sh
npm run demo:presentation -- --output ../results/presentation-review-01 --plan-only
npm run demo:presentation -- --output ../results/presentation-video-01
```

Full rendering requires ffmpeg/ffprobe. Both commands produce storyboard, metadata, 12 phase PNGs, a thumbnail and a sibling ZIP. Full render adds verified 1080×1350 H.264 MP4. Use new output paths. The review prototype is not a publish-ready case-level comparison; case selection, true prediction overlays, and a validated source-only adapter are subsequent increments.

### Readable detection research showcase (v7, 30 seconds)

The historical single-cohort mode is `/presentation.html?mode=measured`. Five four-second cases cover healthcare private records, healthcare public knowledge, finance, legal, and general personal information, followed by a five-second domain overview and a five-second decision guide. One document stays in place while recorded detection highlights animate behind readable glyphs. This is a diagnostic view of synthetic test input, not an anonymized output. Detected PII categories come from recorded findings, not the expected gold annotations. Typed-span mismatches are explicitly indicated. All four models are compared; the privacy-first case leader is shown, with explicit ties and plain-language outcomes for the other three variants.

The domain overview counts cases with exact character mask coverage (no exposed sensitive characters and no extra masked characters), over the common verified subset of the full 46-case pinned synthetic dataset, not the five chosen examples. Each row shows its verified/expected coverage; cases with unavailable or invalid evidence for any model are excluded for all models. Green marks tied or unique leaders by this exact-mask criterion, which is not span precision. The last scene uses the published same-run leakage and precision aggregates. No real-world guarantee is claimed.

Only the exact reviewed Hard Cases quality run and pinned public synthetic fixtures are used. Only allowlisted text may reach the video; domain summaries contain counts only. No fictional substitution is allowed.

```sh
npm run demo:presentation -- --measured --output ../results/presentation-detection-07
```

Add `--plan-only` for preview frames, or `--cases id1,id2,id3,id4,id5` in the fixed sector order. 750 frames / 122 distinct captures. Review before sharing. Raw archives remain private.


### Multi-benchmark research showcase (v8, 39 seconds)

The new research mode is `/presentation.html?mode=research`. It reads the local
`results/research-inventory-01.json` generated by the research inventory script.
It selects seven explicitly reviewed candidate cohorts, not an average of
every run: Healthcare, Ambiguous PII, Hard Cases, Realistic Documents, E3C,
ASQ-PHI and the 50-case SPACCC cohort. Within each, the latest accounted
quality record per model is selected, not the best score. Dataset version,
input fingerprint, evaluation contract and inference-setting digest must agree
within each cohort. The selected aggregate metrics are cross-checked against
the original local run manifests and metrics; differing run dates and builds
remain a limitation. Missing source runs or changed metrics stop the render.

Five synthetic examples come from pinned public Healthcare, Ambiguous PII and
Hard Cases fixtures with verified recorded findings from each selected model.
The text remains readable; these are diagnostic detection overlays, not
anonymized output. No clinical-corpus source text or predictions are included
in the film or storyboard. Clinical and realistic-document corpora are
represented by aggregate metrics only. The storyboard records model/run IDs,
cohort keys, fixture blob hashes and selected case IDs.

The film shows the research scope, five use cases, the six-model/seven-workload
system-recall matrix, Qwen 4B vs 9B on realistic documents, and the difference
between injected-identifier and clinical-entity workloads. Unavailable
evaluations display a dash. Quality-run latency is descriptive, not a
controlled runtime comparison. SPACCC 200, Smoke and other repeated or
incomplete runs remain separate in the inventory.

```sh
# If not already present, generate the inventory from the benchmark root:
python3 ../scripts/research_inventory.py --output ../results/research-inventory-01.json
# Start Vite from this UI directory:
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
# In another terminal, from this UI directory:
npm run demo:presentation -- --research --output ../results/presentation-research-08
```

Add `--plan-only` for preview frames. Review the ZIP before publication.
The original `--measured` and illustrative modes remain available.
