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

A deterministic camera/overlay compositor for generic UI scenes (with explicit
recorded action segments, readiness events and timing), a real MCB adapter,
and an MCP tool surface for inspect, preview, revision and export with review.
No automatic ChatGPT connection or native macOS capture yet.
