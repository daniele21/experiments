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


## Interactive discovery and cross-application review

Use `inspect` for one state; it now includes `visuals` (images, canvas, SVG,
visible sections and possible drag surfaces), unique candidate selectors,
dimensions, interaction hints, and control state/option labels. Hints are not
proof that a drag or click is supported. Input values and image URLs are not
exported by the inventory, but visible content can still be sensitive.

For several known states, use an exploration plan (version 1, distinct from
the V1/V2 storyboard schema). It has a local application origin, browser
viewport, and up to 20 explicit states. Each state navigates to its same-origin
path, executes reviewed actions, checks `rejectVisible`, captures the page and
inventory, and saves up to eight named candidate cameras. It does not randomly
click controls or automatically rank aesthetic quality. Fresh navigation does
not isolate server state or browser storage; use read-only demo applications.

```bash
npm run director -- validate --exploration examples/image-benchmark-exploration.json
npm run director -- explore \
  --exploration examples/image-benchmark-exploration.json \
  --output ./results/image-explore-01
```

With the same highres portrait and Image Benchmark running on port 5174, this
produces six explicitly staged states (full view and two estimated crops for
each generator) with a 50% slider for review. Send the sibling ZIP, containing
the plan, manifest, per-state screenshots, visual inventories and candidate
PNGs. The separate `examples/image-benchmark-editorial-v3.json` is a
configuration-only revision with Qwen's eye detail as the hook; V2 remains
unchanged as the accepted reference.

### Second application: Model Capability Benchmark

From the repository root, start the **existing** MCB dashboard (no inference):

```bash
cd experiments/model-capability-benchmark/dashboard
npm ci
npm run dev -- --host 127.0.0.1 --port 5175 --strictPort
```

It reads the previously projected dashboard files under
`../results/analytics/dashboard/`. If missing, use the MCB runbook's
`uv run model-bench project --rebuild --export-dashboard` from the MCB root
to project existing runs. This does not run models. Review that the dashboard
shows real CURRENT evidence, not fixtures, and that at least two comparable
models exist. Consolidation, hardware and coverage caveats still apply.

In a second terminal:

```bash
cd packages/demo-director
npm run director -- explore \
  --exploration examples/mcb-exploration.json \
  --output ./results/mcb-explore-01
npm run director -- render \
  --storyboard examples/mcb-editorial.json \
  --samples-only --output ./results/mcb-review-01
```

The exploration visits Overview, Compare, its dataset-detail dialog, and Pareto
Frontier. The draft editorial storyboard is 28 seconds / 700 frames, and
captures real panels without adding invented numbers or model winners. The
first overview state rejects the visible "Fixture preview" banner; the
editorial recipe checks it before rendering. This UI guard is not a full
provenance audit. Missing required panels fail rather than silently
substituting invented evidence. Review the discovery ZIP and revise the
storyboard for actual models, data, legibility, and a specific evidence-based
message before using a full `render`.

The separate CI MCB acceptance uses repository **fixtures only**, explicitly
tests that the normal recipe rejects them, then relaxes the guard for a
test-only labeled video. Its outcome is engine compatibility, not a result on
real measured model performance. The generic renderer does not import MCB
or Image Benchmark code.



## Video-friendly MCB presentation mode

On the existing MCB dashboard, open Compare and choose **Presentation**. Six
views share the same CURRENT model summaries and cockpit dataset calculations:
Quality × Latency, Quality × RSS, capabilities, metrics, resources and evidence.
The expanded cockpit scatter dialogs use the same interactive component.

Hover over a model point or use keyboard focus to inspect the actual measured
values in a detail region below the plot. Click to pin, Ctrl/Command/Shift-click
to pin up to three, reset to return to the selected cohort. Selected-model
shortcuts provide an alternative for overlapping points. The underlying score,
latency and RSS are not recomputed. The plot excludes missing measurements
and shows the evidence/coverage caveats. Presentation fixture data is visibly
labeled; the reviewed example refuses to capture it.

The query parameters `modelA`, `modelB`, optional `modelC` and
`presentation=latency|memory|capabilities|metrics|resources|evidence` identify
the reproducible view. The presentation capture target is
`{ "testId": "mcb-presentation" }`. Chart hit targets expose stable
`scatter-point-<model_signature>` test IDs, model keys and A/B/C selected slots.
No application-specific logic is needed in the Director.

A V2 recorded hover has `type: "hover", target, startFrame`. For an eased
frame-by-frame cursor path also specify `from` (a target) and `endFrame`.
The actual mouse moves over the page; the optional layout `showCursor: true`
draws a cursor at the recorded hover position in the composed capture.
At the end of a hover path the target is actionability-checked by Playwright.
Holds freeze the captured focus state. Cursor drawing currently covers
recorded hover, not arbitrary setup/click/drag paths. Use stable targets
in the same visible chart; overlapping targets can require the focus shortcuts.

With MCB on port 5175 and the reviewed Qwen/Inkling models present:

```bash
npm run director -- render --storyboard examples/mcb-presentation-hover.json \
  --output ./results/mcb-hover-review-01 --samples-only
npm run director -- render --storyboard examples/mcb-presentation-hover.json \
  --output ./results/mcb-hover-video-01
```

This 13-second experiment contains the live scatter and two hover states;
no model values are baked into the storyboard. Review the rendered result
for point overlap, mobile readability and evidence before publication.


### Presentation Clean (MCB scatterplots)

The clean variant is available via **Clean 4:5** in all six Compare
Presentation views, or `&clean=1` on their shareable URLs. It uses the same
plot points and underlying measured values as the interactive variant.
The capture target remains `mcb-presentation`, now with
`data-clean="true"` for the fixed 4:5 panel. Its chart and details stage
retain the same geometry when the focused model changes. Controls are
outside the capture; pointer leave keeps the last focus, and focusing
another point replaces it. Escape from the plot resets focus, or reload
the clean URL to show the selected cohort. A/B/C letters map to the
selected models; the two reviewed models have explicit short display
names and retain their full keys in the DOM.

Quality point differences and relative/absolute latency differences use
the actual observed values (the reference model is the denominator).
Missing or invalid observations remain unavailable. RSS in the clean
view is labeled GiB (bytes / 2^30). The caveat on unequal coverage and
case counts remains visible; these are not hardware-normalized or
matched-case claims. Metric content updates immediately rather than
using wall-clock CSS animations. The same fixed-aspect shell is also used for task, metric, resource and evidence panels.

```bash
npm run director -- render --storyboard examples/mcb-presentation-clean.json \
  --output ./results/mcb-clean-review-01 --samples-only
npm run director -- render --storyboard examples/mcb-presentation-clean.json \
  --output ./results/mcb-clean-video-01
```

The revised 12-second/300-frame storyboard uses a real hover on Qwen,
an eased move to Inkling, and a final side-by-side comparison. Its
same-origin navigation back to the clean view resets the focus off-camera.
Both model keys must exist and have measured quality/latency; fixture
data is rejected. The output fills the 1080 × 1350 video with the clean
panel. Browser acceptance checks the panel, plot and detail geometry
before/after hover, persistence when leaving the chart, 360 px width,
and capture dimensions/scale on actual encoded preview frames.


### Multi-panel Clean suite

The clean redesign extends to all six Compare views, plus the separate local
Pareto Frontier. Compare uses the current decision snapshot; Frontier uses
the existing frontier payload and filtered cohort (not necessarily the same
population or benchmark result policy). No model rankings are inferred from
incomplete evidence. A/B deltas consistently use A as the reference when both
selected models are the relevant pair. Short scatter labels are placed only
when a non-overlapping slot is available; full model identifiers are retained
in the DOM and hover details. The operator headline is configurable, bounded
to 56 characters, and outside the capture. Review long headlines for clipping.

Capabilities shows at most four datasets per page on a common 0–100 bar
scale. Hover or keyboard focus keeps the selected task's scores and case
counts visible. The page selector is outside the capture. The URL supports
zero-based `page`, optional `task` (the capability::dataset key on that page),
and `headline`. Resources labels RSS in GiB and retains provenance and scope
warnings. Metrics and Evidence show observed values and incomplete coverage
rather than inventing a winner.

Frontier: `/frontier?clean=1&metric=latency_p50_ms` (also supports
`parameters_b`, `artifact_size_bytes`, `peak_rss_bytes`). Use the existing
family and model filters to choose a cohort. The capture target is
`mcb-frontier-presentation`; hit circles expose
`frontier-clean-point-<model_signature>`. The same Pareto computation
recalculates the flags for the valid measured points in the filtered cohort;
hover persists and Escape resets focus. All local models remain visible
unless filtered by the operator.

With MCB on port 5175:

```bash
npm run director -- explore \
  --exploration examples/mcb-clean-suite-exploration.json \
  --output ./results/mcb-clean-suite-review-01
npm run director -- render \
  --storyboard examples/mcb-clean-suite.json \
  --output ./results/mcb-clean-suite-video-01
```

Discovery captures seven clean views. The 28-second draft renders six scenes
(latency, tasks, resources, metrics, frontier, evidence) with real hover on
the selected pair and the first two displayed tasks. It is an integration
test / review draft, not a final editorial claim about which tasks matter
most. It rejects visible fixture banners and requires the expected model
keys in the Compare scenes. The separate frontier uses its measured cohort.
The actual user's data and full visual quality still require local review.
The renderer does not require new code to switch between these panels.


### Contextual frontier — one scatter, one evidence population

The clean Compare latency/RSS panels now have an optional **Model context**
switch and **Reveal frontier** switch outside the capture. The shareable URL
uses `context=1` and optionally `frontier=1`. The latter can be toggled by
a recorded click on `context-frontier-toggle` without navigating, rebuilding
the chart or changing point positions. Reveal resets focus to the selected
comparison; subsequent hovers show the focused configuration and observed
dominance status. Colored A/B/C markers preserve the model identities; rings
identify non-dominated observations. The line connects measured points, not
an interpolated prediction or a model recommendation.

This contextual frontier is calculated exclusively from the CURRENT
decision model summaries, restricted to measured local configurations with
the same reported quality policy and result policy as the selected models.
It does not join the independent analytical Frontier payload. If a selected
model is missing, non-local or has a different policy, the contextual
frontier is disabled. Equal policy does not prove equal case sets, settings
or hardware. A shown dominating configuration is an observed non-dominated
point with no higher resource and no lower quality, at least one strictly
better; it is not a validated deployment recommendation.

```bash
npm run director -- render \
  --storyboard examples/mcb-context-frontier.json \
  --output ./results/mcb-context-frontier-review-01 --samples-only
npm run director -- render \
  --storyboard examples/mcb-context-frontier.json \
  --output ./results/mcb-context-frontier-video-01
```

The revised 28-second edit includes a continuous 14-second context scene:
overview, Qwen hover, Inkling hover, frontier reveal, then Inkling's observed
position relative to the measured cohort. The remaining scenes show task
evidence, resources and coverage. The recipe refuses fixture data and
requires both requested model keys and an eligible contextual cohort. If the
real snapshot is incompatible, do not relax these guards just to make a
video: inspect the evidence first. The independent Frontier view is kept for
analytical exploration of other resource axes and filtered populations.


### Evidence-first context story (V2)

The decision projection groups rows by model key and may choose the latest
available cell when a preferred benchmark lineage is missing. The legacy
`quality_coverage_datasets` counts distinct observed dataset IDs (not scored
capability/dataset pairs); `quality_coverage_complete` concerns numeric
capability scores. The clean Evidence view now uses a shared denominator of
observed capability × dataset pairs for both the intersection and per-model
scored counts, and separately labels observed dataset IDs. It retains
projected rows with a differing model signature but warns rather than treating
them as aligned. A common metric, equal positive counts and aligned model
signatures are still not proof of matched sample IDs or benchmark lineage.
No persisted score or aggregate is recomputed by this change.

Clean Capabilities ranks tasks deterministically: aligned signature, same
reported metric and equal positive sample count first; then absolute score
spread, minimum sample count and stable task key. For two models, if the
strongest evidence tier contains contrasts in both directions, the first two
tasks show the strongest contrast and the strongest opposite-direction
contrast. Weaker evidence remains accessible through the remaining pages.
Different metrics or differing model signatures do not produce a task delta
in the clean detail. This is an editorial heuristic, not a significance test.

In the contextual scatter, use **Reveal efficient points** (URL
`frontier=1&frontierStage=points`), then **Connect frontier**. The first
phase shows non-dominated rings; the second connects them and highlights the
nearest strictly lower-resource non-dominated observation relative to B, if
B is itself non-dominated. A/B names have collision-aware callouts or
leader lines to the permanent legend. The adjacent observation is not a
recommendation: hover displays its actual metrics and observed difference
relative to B when it is a separate configuration. **Zoom selected region**
(`zoom=1`) changes only the display domain, includes the selected points
and the actual lower-resource neighbor, and clips the line at the region
boundary. The full cohort remains the basis of Pareto membership.

```bash
npm run director -- render \
  --storyboard examples/mcb-context-frontier-v2.json \
  --output ./results/mcb-context-frontier-v2-video-01
```

The revised edit is 32 seconds / 800 frames. Its first scene has a continuous
two-step reveal, explicit region zoom, and a real hover on the measured
adjacent configuration. This particular Qwen/Inkling recipe requires that
the current data contains a distinct lower-resource neighbor for B. It
intentionally fails if that target is absent or not actionable. The previous
`mcb-context-frontier.json` remains usable for a comparison without that
required neighbor. Never substitute fixture data for the real snapshot.


## Editorial Engine V1: strategy → evidence-bound video

The generic compiler now accepts a semantic editorial brief rather than a
hand-written storyboard. The first adapter is MCB; the existing renderer
and manual V1/V2 storyboards remain compatible. The core is deterministic
and does not call an LLM. A human or ChatGPT selects the editorial angle,
models and optional semantic scenes after reviewing the evidence.

### 1. Export an evidence and visual catalog

Use the current projected dashboard (no new inference is needed):

```bash
cd ~/Projects/experiments/packages/demo-director
EVIDENCE=../../experiments/model-capability-benchmark/results/analytics/dashboard/overview.json

npm run director -- catalog --experiment mcb \
  --evidence "$EVIDENCE" --output ./results/mcb-catalog-01
```

If the overview is missing or stale, rebuild it from the MCB directory with
`uv run model-bench project --rebuild --export-dashboard`. The catalog ZIP
contains the model identities, observed aggregate metrics, task scores and
sample counts, selected generation/hardware metadata, visual catalog and
available editorial presets. It does not contain raw prompts or case texts.
Review the exported model/run/hardware metadata before sharing it.

### 2. Choose the editorial angle

A brief is a versioned JSON object. Use exact model keys from the catalog.
A is the reference; B and optional C are the compared models.

```json
{
  "version": 1,
  "experiment": "mcb",
  "models": ["qwen3.8-27b-ud-q4km-thinking", "inkling-2-mini-ud-q4km"],
  "editorial_angle": "deployment_tradeoff",
  "duration_seconds": 28,
  "format": "4:5",
  "audience": "linkedin",
  "style": "clean"
}
```

Presets: `deployment_tradeoff`, `capability_strengths`, `reasoning_cost`,
`architecture_tradeoff`, `reliability`, `memory_efficiency`. They
prioritize different visuals and use only supported observed evidence.
Architecture/reasoning labels describe editorial intent, not causal
conclusions or proof of a model architecture. The reasoning preset
prioritizes an eligible math/reasoning task when present.

Optionally specify `focus` as an ordered array of
`quality`, `latency`, `memory`, `capabilities`, `reliability`,
`frontier` (this replaces the preset's default visual order).
For full editorial control, set `editorial_angle: "custom"` and specify
`scenes`, e.g.:

```json
[
  {"view": "capabilities", "tasks": ["mathematical-reasoning::math-reasoning-controlled-v3"]},
  {"view": "frontier", "neighbor": false, "zoom": true, "weight": 4},
  {"view": "resources", "weight": 1}
]
```

These are semantic scene descriptors, not CSS selectors or coordinates.
Valid views are `latency`, `frontier`, `memory`, `capabilities`,
`metrics`, `resources`, `evidence`. Explicit task keys must exist in the
catalog with aligned signatures, the same metric and equal positive case
counts. Equal counts are not proof of matched sample IDs or lineage.
When no tasks are specified, the same evidence-first ordering as the
dashboard selects up to two supported contrasts. Each task gets a focused
scene, including the correct page and persistent task focus. No standalone
coverage scene is included by default. Coverage caveats remain in the UI.
An optional `editorial_note` is saved for review, not rendered as a claim.

The adapter builds the timeline, stable targets, scene guards, headings
derived from observed data and frame allocation. Unavailable preset
visuals are skipped with reasons; the contextual frontier can fall back
to a descriptive scatter. Adjacent configurations are optional by default
and are never invented. A short preset may omit lower-priority tail scenes.
Explicit unsupported scenes or too-short explicit edits fail with a
diagnostic instead of changing the editorial intent.

### 3. Compile, review, render

With the MCB dashboard running on port 5175:

```bash
npm run director -- compile \
  --brief examples/mcb-editorial-brief.json \
  --evidence "$EVIDENCE" --output ./results/mcb-compiled-01

npm run director -- render \
  --compilation ./results/mcb-compiled-01/compilation.json \
  --output ./results/mcb-editorial-review-01 --samples-only

npm run director -- render \
  --compilation ./results/mcb-compiled-01/compilation.json \
  --output ./results/mcb-editorial-video-01
```

Or compile and render in a single command:

```bash
npm run director -- render \
  --brief examples/mcb-reasoning-brief.json \
  --evidence "$EVIDENCE" --output ./results/mcb-reasoning-video-01
```

The example requires both the thinking and non-thinking model keys in the
current projection. Replace the brief's models/angle for a new experiment.
All output directories must be new.

Compilation saves `compilation.json`, `storyboard.json` and
`editorial-decision.json` (evidence, selected/omitted scenes and caveats).
The compilation stores a canonical SHA-256 digest of the decision
snapshot and result view, plus the storyboard digest. Compiled rendering
verifies the live injected MCB data before rendering, at each staged
scene, and before final encoding; stale or fixture data is rejected.
This is a reproducibility check, not a cryptographic signature or a
guarantee that every visual claim is valid. Rendering a manual
`--storyboard` remains possible but does not check the snapshot digest.

The sample-only mode executes all recorded actions while saving three
previews per scene. It is the recommended preflight for new cohorts,
especially overlapping scatter points or long labels. V1 supports
2–3 models, clean 4:5 at 25 fps, 12–120 second edits; 12 seconds may be
insufficient for some selected scenes. MCB is the only implemented
adapter. The server still needs to be running locally. Editorial judgment,
architecture/reasoning attribution, visual review and publication approval
remain human/ChatGPT tasks. The catalog is designed to support that
conversation; the compiler is not an autonomous creative or research agent.


### Editorial Engine: spotlight and automatic pacing

Compiled task scenes default to **Task Spotlight**, a single capability ×
dataset comparison with large scores, readable model labels, sample counts
and an observed delta when the evidence is aligned. Dataset version labels
come from the actual dataset ID (e.g. Math benchmark v3), not from a possibly
different capability suffix. The original model key and task key remain
available in the DOM and decision report. Accuracy percentages and inferred
integer correct counts are shown only for the final-answer accuracy metric
when the normalized score and count support an exact integer numerator.
Other task values remain normalized scores out of 100.

For the full task-list context, explicitly set `"detail": "list"` on a
capabilities scene. The dashboard also exposes a Task spotlight selector
outside the captured surface. The compiler derives the title from the
selected task and aligned observed scores; it does not invent a winner
when evidence is missing or mismatched.

Use `"duration_seconds": "auto"` to derive a recommended duration from
scene content (roughly 4.5 seconds per spotlight or resource view, seven
seconds for a two-model latency/memory view, longer for interactive
frontier scenes). The compiler rounds the aggregate to whole seconds and
allocates frames deterministically. Explicit numeric durations and scene
weights remain supported. The decision report records the selected timing
mode, actual scene durations, and warnings for static scenes longer than
six seconds. Auto pacing is a heuristic, not a learned editorial grader.

The renderer parks the real browser pointer outside the viewport before
staging each scene and around navigation. Explicit setup hovers still
work, and recorded pointer interactions are unchanged. This prevents
an unintended initial focus caused by the preceding scene's mouse
position; it does not reset a deliberately persistent application state.

Clean Compare headlines fit their reserved slot using a bounded responsive
font size. Capture surfaces can opt in to text-layout auditing with
`data-director-fit`. Before each captured frame the renderer checks those
marked elements for text clipped by the camera or clipping ancestors and
fails with an actionable diagnostic if overflow is detected. Metadata
records the number of marked layout checks. This covers marked text,
not arbitrary SVG collisions, semantic correctness or general visual QA.

For the LFM–Gemma example (requires those real model/task keys):

```bash
npm run director -- render \
  --brief examples/mcb-lfm-gemma-spotlight-brief.json \
  --evidence "$EVIDENCE" \
  --output ./results/mcb-lfm-gemma-spotlight-video-01
```

The previous 28-second strategy used four scenes with long static holds.
The new brief uses the same four substantive scenes and an automatic
duration of about 21 seconds: math v3, math v2, latency and resource
evidence. It does not show a standalone coverage or frontier scene.
Review previews before publishing: observed performance is not a causal
architecture comparison. The compiler supports the old brief and old
manual storyboard schemas; recompiling is required to obtain the new
spotlight and auto pacing behavior.


## Narrative control and second experiment adapter

The brief can now choose a scene's editorial role and a typed message.
For example, the MCB resource takeaway:

```json
{
  "view": "resources",
  "role": "takeaway",
  "message": {"claim": "memory_difference", "style": "concise"},
  "emphasis": "memory_difference"
}
```

Roles are recorded in the editorial decision for review (scene order is
still explicit). The adapter derives the headline and the emphasized
measurement from the evidence, rather than accepting a free-text numeric
claim. MCB supports `task_delta` (B−A normalized score points, aligned
task), `latency_ratio` (B/A observed P50), and `memory_difference`
(B relative to A in percent of sampled peak process RSS). An optional
numeric `expected` checks the value within the claim's rounding
tolerance; compilation fails when it disagrees or the view does not
support the claim. Concise RSS similarity uses an explicit 5% threshold,
not a statistical equivalence test. Manual UI headlines remain available,
but compiled messages use typed claims; free-text editorial notes remain
review metadata. Example:

```bash
npm run director -- render \
  --brief examples/mcb-lfm-gemma-narrative-brief.json \
  --evidence ../../experiments/model-capability-benchmark/results/analytics/dashboard/overview.json \
  --output ./results/mcb-lfm-gemma-narrative-video-01
```

### Image Generation Benchmark (imagegen)

The second adapter compiles real high-resolution image pairs
(1024→4096, FLUX and/or Qwen + Kandinsky) into the same V2 storyboard and
uses the same renderer, compositor, frame clock and encoder. It does not
invoke generation or super-resolution. It is not a replacement for the
existing standalone visual presentation pipeline, which remains usable.
The first supported views are `full` (aligned reveal), `detail` (4×
normalized matched crop), and `hold` (static comparison). Quantitative
messages are limited to `pixel_gain` and `stage_time` (recorded stage
sum); pixel gain is not a quality improvement claim.

Start the Image Benchmark dashboard on port 5174:

```bash
cd ~/Projects/experiments/experiments/image-generation-benchmark/ui
npm run dev -- --host 127.0.0.1 --port 5174 --strictPort
```

Then, in another terminal, choose a real run ID:

```bash
cd ~/Projects/experiments/packages/demo-director
curl -fsS http://127.0.0.1:5174/api/runs | python3 -m json.tool
RUN_ID=REPLACE_WITH_RUN_ID
curl -fsS --get --data-urlencode "run=$RUN_ID" \
  http://127.0.0.1:5174/api/run -o /tmp/imagegen-director-evidence.json

npm run director -- catalog --experiment imagegen \
  --evidence /tmp/imagegen-director-evidence.json \
  --output ./results/imagegen-catalog-01
```

Share the catalog ZIP for editorial planning. The raw API export remains
local; the catalog omits prompt text and raw provider metadata. It lists
eligible exact case IDs, model pairs, recorded timings, dimensions, artifact
IDs and hashes. For a first visual review, use full-image scenes. Choose
detail regions only after seeing the actual images (the numeric center
coordinates in the example are illustrative for the previously reviewed
portrait). Set the exact `run_id` and `case_id` from the catalog in a copy
of `examples/imagegen-editorial-brief.json`. This is a template, not a
guarantee that the example case exists in a particular run.

```json
{
  "view": "detail",
  "model": "qwen",
  "region": [0.45, 0.46],
  "role": "hook"
}
```

Region coordinates describe normalized image centers, not UI pixels.
The same crop is applied to both decoded images; edge regions are
clamped to the image boundary. The adapter verifies the run/case/model,
source lineage, recorded dimensions, displayed image URLs, decoded sizes,
crop and SHA-256 of both requested artifacts during scene staging.
The live catalog digest is checked before, during and after rendering.
This is a local reproducibility check, not a signed attestation or
continuous byte verification. A valid pair requires reported dimensions,
hashes and source lineage; older incomplete runs may not be eligible.

```bash
npm run director -- render \
  --brief /path/to/your-imagegen-brief.json \
  --evidence /tmp/imagegen-director-evidence.json \
  --output ./results/imagegen-compiled-review-01 --samples-only
```

Use a new output directory and omit `--samples-only` for the MP4.
The existing UI is navigated through explicit run/case/model/crop URL
state; it never silently falls back to the newest run in Director mode.
Automatic ROI selection from actual image contents and subjective
quality grading are not part of this adapter yet. The earlier image
presentation tooling retains its own ROI discovery functionality.
