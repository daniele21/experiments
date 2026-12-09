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

### Minimal Research sector showcase (v5, 25 seconds)

The preferred mode is `/presentation.html?mode=measured`. Five four-second cases cover healthcare private records, healthcare public knowledge, finance, legal, and general personal information, followed by a five-second same-run verdict. All four model masks are evaluated per case. Display only the privacy-first case leader's full-size output (fewest exposed characters, then fewest extra masked characters), with the other three variants in a compact evidence table. Joint leaders are explicit. Final hero counts appear only after the actual mask has been revealed. This is a selected example, not a sector-wide ranking.

Only the exact reviewed Hard Cases quality run and a pinned allowlist of public synthetic fixtures can enter the video. Original text hashes, gold and actual offsets, and all four aggregate rows must match. If a sector lacks verified evidence, restore the original local run `20261013T082146Z-suite-6c00207c-quality`; no fictional substitution.

```sh
npm run demo:presentation -- --measured --output ../results/presentation-minimal-05
```

Add `--plan-only` for preview frames, or `--cases id1,id2,id3,id4,id5` in the fixed sector order using the Studio. The browser URL reflects the chosen case IDs. Minimal editorial design: only the input and output use document surfaces, connected by a short downward arrow. Two large error counts and three unboxed competitor rows support the leading result. The last scene presents two risk-based choices with large typography, benefits and residual risks, without a repeated benchmark table. The full aggregate evidence remains in the workspace and storyboard. Uses the existing locally available Arial fallback without network-loaded fonts. No global winner or real-world guarantee is claimed. Identical held frames are reused during encoding (121 distinct visual frames for 625 output frames). Review the ZIP before publication; raw archives remain private.
