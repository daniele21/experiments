# Demo Director Core — first vertical slice

A local, agent-oriented demo runner. The app supplies real UI state; the director
supplies a validated, versioned JSON plan. No model calls, remote browser, MCP
server or generic desktop automation are included in this iteration.

## Install / inspect

Node >=22.18 (native type stripping), Playwright Chromium.

```bash
cd packages/demo-director
npm install
npx playwright install chromium
npm run director -- capabilities
npm run director -- inspect --url http://127.0.0.1:5173 --output ./results/discovery-01
```

The application must already be running. For asynchronously loaded dashboards, use
`--ready-css ".loaded-workspace"` with the actual application-specific visible
selector and optionally `--ready-timeout 30000` (milliseconds). A missing readiness
selector fails explicitly instead of treating a loading screenshot as ready.
Inspect produces a PNG and visible DOM
labels/bounds in JSON. Only loopback URLs are supported. No cookies or input values
are included in the discovery JSON, but screenshots and visible page text may
contain sensitive information; review before sharing. Only run plans you trust:
click/fill/press may change application state. The fresh browser blocks external
HTTP requests and service workers, but is not a security sandbox.

## Preview a configured scene sequence

Use the inspection to write a storyboard like `examples/storyboard.json`.
Replace the origin, targets and titles with the actual application controls.
The schema is described by `src/contract.ts`.

```bash
npm run director -- validate --storyboard examples/storyboard.json
npm run director -- preview --storyboard examples/storyboard.json --output ./results/preview-01 --record
```

Every scene executes actual Playwright actions, then captures a viewport, element,
or normalized region. The output contains the exact plan, PNGs, discovery JSON
for each scene, and optional raw WebM of real interactions. Camera crops apply to
the PNGs, not the WebM. Scene frames specify editorial hold duration; real browser
recordings also include setup and action time. They are **not** frame-accurate
finished editorial videos. Each output directory must be new.

Every successful `inspect` and `preview` also creates a sibling ZIP automatically,
for example `results/discovery-01.zip` or `results/preview-01.zip`. The original
folder stays in place. The archive contains the output files at its root, including
the finished WebM when recorded. Failed captures do not publish a ZIP; existing
archives are never replaced. Requires the system `zip` command (included in macOS;
install `zip` on Linux if missing). Review sensitive contents before sharing.

Modify the storyboard and run another preview; no application code changes needed.
Do not infer model performance from fixture numbers.

## Shared core and first adapter

- `src/contract.ts`: typed actions, targets, camera, storyboard, validation, frame
  allocation, capability discovery.
- `src/browser.ts`: DOM discovery, smooth pointer/click/drag, generic actions,
  viewport/element/region capture.
- `src/runtime.ts`: generic probe/start/close lifecycle with server ownership.
- `src/encoder.mjs`: lossless PNG frame stream to verified H.264 MP4, used by
  Image Benchmark's existing frame-by-frame renderer.

Image Benchmark keeps its V1/V2 editorial plan, artifact lineage, ROI scoring,
and presentation canvas. Its existing `demo:highres` and `demo:render` commands
use the shared browser, lifecycle and encoder. No output format change is intended.
Node >=22.18 is required for these demo scripts. Vite startup configuration is
still provided by the Image Benchmark adapter in its own UI folder.

## Tests

```bash
npm test
npm run test:browser
```

The independent fixture is a tiny metrics dashboard, not MCB itself. It tests
discovery, actual click, element and region framing, raw recording and a changed
JSON plan. Image Benchmark's existing browser and video acceptance tests remain
part of its CI.

## Next increment

A real MCB adapter, richer time-varying camera and overlay components, source-asset
capture for original-resolution evidence, and MCP tools for review/revision.
No automatic ChatGPT connection or native macOS capture yet.


## V2 editorial rendering — from real UI to finished MP4

The 28-second Image Benchmark reference (1080 × 1350, 25 fps, 700 frames) is the
acceptance target for timing, framing and composition, not a claim of pixel
identity. The example uses the previously reviewed portrait `hr-curly-hair` on
port 5174. It requires an already running Image Benchmark UI with that case
and a highres_pilot run selected by default. Change the origin and explicit
selectors when using another run/app. The original source-asset renderer remains
available for rigorous artifact-level comparison.

```bash
npm run director -- validate --storyboard examples/image-benchmark-editorial.json
npm run director -- render --storyboard examples/image-benchmark-editorial.json \
  --output ./results/editorial-review-01 --samples-only
npm run director -- render --storyboard examples/image-benchmark-editorial.json \
  --output ./results/editorial-video-01
```

Review the ZIP and scene previews before the full render. Both commands stage
the actual application and drive the specified actions. `--samples-only` skips
encoding, captures first/mid/last images of each scene, and outputs a thumbnail,
storyboard and metadata. Full render requires ffmpeg/ffprobe (macOS: brew install
ffmpeg); defaults CRF 16 / slow, configurable via `--crf 17 --preset fast`.

### V2 schema

- `video`: even output dimensions and integer fps; `viewport`: independent browser
  dimensions and deviceScaleFactor 1 or 2.
- `setup` and scene `setup_actions`: ordinary validated actions, executed off-camera.
  `uncheck` / `check` are idempotent and `wait-images` decodes all image descendants.
- `recorded_actions`: ordered, non-overlapping frame-indexed drags and clicks.
  A drag has inclusive startFrame/endFrame, normalized target-local coordinates
  from .01 to .99, and linear or smoothstep easing. The browser pointer actually
  moves; no simulated slider painted over a static screenshot. Reject a moving
  or occluded drag target rather than silently capturing an unrelated interaction.
- `camera`: viewport, element or normalized viewport region, captured while
  the action executes. Output fit contains or crops without stretching.
- `layout`: background, content rectangle in output pixels, global text overlays.
  Scene overlays add model/metric/caption text. Optional background, padding and
  radius create reusable label chips. Text overflow fails explicitly.
- `frames`: exact editorial frames; idle holds freeze the last composed frame.
  Wall-clock setup, screenshot, animation and encoding time do not affect output
  length. CSS or autonomous asynchronous animation is not time-controlled;
  recorded clicks show the resulting painted state, not the entire transition.

The example uses a square 960 × 960 capture area (~63% of the output), a 2× browser
device scale, hard cuts, mobile-readable label chips and one reveal direction. Its region coordinates are
editorial estimates, not the original ROI ranking. Inspect samples and adjust
them before publishing. The camera records actual UI pixels, not original PNG
bytes; this may introduce resampling or UI decoration and is not equivalent to
artifact-level evidence. Holds deliberately freeze, and audio is not supported.
Do not infer recovered detail, fidelity, or inference speed from this video.

On success the output includes `video.mp4` (unless sample-only), `thumbnail.png`,
`scene-previews/`, `storyboard.json` and `metadata.json` with verified frame count,
capture dimensions and encoder settings. A sibling ZIP is created automatically.
No arbitrary JavaScript from the plan, no new model inference, no upload.
Use trusted local apps and plans only. V1 preview continues to work unchanged.
