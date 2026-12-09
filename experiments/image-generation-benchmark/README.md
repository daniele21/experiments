# Image Generation Benchmark

Reproducible visual comparison harness for image-generation and image-editing models.

## Current status

Foundation implemented:

- versioned 20-prompt core suite;
- 5 text-rendering prompts;
- 5 compositional prompt-adherence prompts;
- 5 photorealism prompts;
- 5 design/illustration prompts;
- machine-readable expectations and negative constraints;
- deterministic blind A/B assignment;
- OCR-result text metrics;
- smoke/pilot/budget/robust profiles;
- dedicated unit CI.

The first real-model vertical slice compares GPT image and Gemini image on text rendering and
compositionality. Two Qwen-Image-2.1 local arms are available through Korgis: MFlux Q8 and
stable-diffusion.cpp GGUF Q4_K_M. Image editing remains a separate follow-up slice.

## Development

```bash
cd experiments/image-generation-benchmark
uv sync --extra dev
uv run pytest
uv run ruff check src tests
```

Provider adapters must preserve the exact prompt, persist generated images through
`benchmark-core` artifact primitives and keep automatic evidence separate from blind human
preference. Provider/runtime metadata is persisted in `evidence.csv`. The React dashboard reads
the run filesystem dynamically, surfaces runtime/backend/quantization provenance in the identified
comparison and hides identity in blind review.

See `IMPLEMENTATION_PLAN.md` for the full workstream.

For the proposed native-resolution vs hybrid pipeline experiment, quality/latency Pareto
frontier, resource telemetry, blind evaluation and executive dashboard, see
[`EFFICIENCY_PARETO_PLAN.md`](EFFICIENCY_PARETO_PLAN.md). This is a roadmap, not a
completed experiment.

## Dry-run the first comparison

Resolve the exact model/prompt matrix without making provider calls:

```bash
uv run python scripts/run_benchmark.py \
  --models openai-sunburst,gemini-pro-image \
  --profile smoke \
  --output-dir results \
  --dry-run
```

Remove `--dry-run` only after `OPENAI_API_KEY` and `GEMINI_API_KEY` are configured.
The runner writes one run directory containing the manifest, incremental evidence CSV and
content-addressed generated artifacts.

## Explore runs in the React dashboard

The UI is a dynamic React/Vite application. It does not generate per-run HTML files.

```bash
cd ui
npm install
npm run dev
```

By default it reads `../results` and opens on `http://127.0.0.1:5173`.

To point it at another result root:

```bash
IMAGEGEN_RESULTS_ROOT=/absolute/path/to/results npm run dev
```

The dashboard:
- discovers new run directories automatically and refreshes every few seconds;
- compares every selected model side by side per prompt;
- filters by category and model;
- shows latency, validity and provider/runtime/backend/quantization provenance;
- exposes a blind-review tab with every unique model pair for each prompt;
- stores in-progress blind votes locally in the browser and exports them as JSON.

The browser never needs a regenerated `report.html` or `blind_review.html`.


## Add the local Qwen Image 2.1 arm through Korgis

Korgis owns local model download, residency and inference. Start the
`qwen-image-2.1-mflux-q8` runtime in Korgis, then point the benchmark at its local API:

```bash
export KORGIS_BASE_URL="http://127.0.0.1:1235"

uv run python scripts/run_benchmark.py \
  --models openai-sunburst,gemini-pro-image,qwen-image-2.1-local \
  --profile smoke \
  --output-dir results \
  --dry-run
```

Remove `--dry-run` only after Korgis is resident and the API-provider credentials needed for
the other selected arms are configured. The Qwen arm is recorded as `provider_id=korgis-image`;
it is not mislabeled as an OpenAI provider. The local arm resolves to the MFlux Q8 checkpoint and records `runtime=mflux` plus
`quantization=Q8` in its benchmark mapping. This is a quantized Apple/MLX-oriented profile,
but benchmark reports must not infer real-device memory fit or performance until those values
are measured on representative hardware.


### Add the GGUF Q4_K_M local arm

Keep the MFlux Q8 arm as a separate comparison. The GGUF arm resolves through Korgis to
`qwen-image-2.1-gguf-q4km` and stable-diffusion.cpp:

```bash
export KORGIS_BASE_URL="http://127.0.0.1:1235"

uv run python scripts/run_benchmark.py \
  --models qwen-image-2.1-local,qwen-image-2.1-local-gguf-q4km \
  --profile smoke \
  --output-dir results \
  --dry-run
```

For the full four-arm comparison:

```bash
uv run python scripts/run_benchmark.py \
  --models openai-sunburst,gemini-pro-image,qwen-image-2.1-local,qwen-image-2.1-local-gguf-q4km \
  --profile smoke \
  --output-dir results
```

The GGUF arm keeps 1024×1024, 20 steps, CFG 6.0 and Euler as its quality-oriented model
configuration, but the `smoke` profile overrides only this arm to **512×512** to reduce peak
memory during local hardware validation. The `budget` profile remains at 1024×1024. The MFlux
arm keeps its own 40-step Q8 configuration.

Profile overrides are persisted as the effective generation configuration in the run manifest and
evidence, so a 512×512 smoke result cannot be mistaken for a 1K quality comparison. The React UI
shows `stable_diffusion_cpp_image`, `Q4_K_M`, and Korgis runtime provenance.


## Qwen Image 2.1 Turbo via Korgis (integration candidate)

Korgis owns the local `qwen-image-2.1-turbo-gguf-q4km` model, three pinned
artifacts, exact eight-step sigma preset, resident `sd-server` and local
`/v1/images/generations` API. Experiments must never launch `sd-server` itself.
This arm requires Korgis [integration PR #259](https://github.com/daniele21/korgis/pull/259)
and a resident compatible native backend. Real device-quality evidence is pending.

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235
uv run python scripts/run_benchmark.py \
  --models qwen-image-2.1-turbo-gguf-q4km \
  --profile smoke \
  --output-dir results \
  --dry-run
```

To run inference, remove `--dry-run` once the model is resident in Korgis.
The Turbo smoke keeps 1024×1024 resolution and does **not** inherit the 512×512
hardware smoke override for standard Qwen GGUF.

The `robust` profile runs all 20 prompts with 3 independent outputs each
(60 local images for a one-model run). Each Korgis request receives an explicit
sample seed (profile seed + zero-based sample index). The evidence CSV records
the requested seed and, if reported by Korgis, the effective seed. API models
that do not expose seed control remain marked as having no requested/effective
seed; seeds across providers are not claimed equivalent. The run manifest is
written before inference and images use unique per-sample IDs. Resume/dedup
across interrupted runs is **not yet implemented**, so each CLI invocation is
a new immutable run; do not portray this as resumable.

## First local Turbo benchmark on Apple Silicon

Use `pilot` for an initial broad coverage check before the `robust` run.
It deterministically samples one existing prompt from each category:
text rendering, compositional adherence, photorealism and design. It makes
**4 images for one model** at 1024×1024, 8 Turbo steps, CFG 1, seed 42.

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235
uv run python scripts/run_benchmark.py \
  --models qwen-image-2.1-turbo-gguf-q4km \
  --profile pilot --output-dir results --dry-run

# Run only after Korgis itself responds to /v1/models:
uv run python scripts/run_benchmark.py \
  --models qwen-image-2.1-turbo-gguf-q4km \
  --profile pilot --output-dir results
```

The Mac benchmark runner itself is source-owned by Experiments at
`scripts/run_mac_pilot.sh`. The central self-hosted Action in
`daniele21/local-runner-infra` only checks out the pinned source and calls
that script. Korgis remains solely the inference/model-serving provider. Do not treat
the earlier native `sd-server` smoke as evidence that Korgis' public endpoint
and Experiments' transport work end to end: that path needs its own test.
`pilot` and `smoke` are **not** statistically solid quality comparisons.
The profile `robust` generates 60 images/model and currently has no cross-run
resume or deduplication; avoid launching it automatically on CI until local
pilot validation and human review are complete. Preserve the full run directory
(`manifest.json`, `evidence.csv`, artifacts) for downstream gallery/scoring.


### On-demand local image-model switching (FLUX.3 / Qwen Turbo)

The **Playground** can now manage local Korgis image-model residency directly.
It distinguishes *offline*, *model files missing*, *installed but cold*, and
*ready* instead of displaying all of them as "Setup needed". Models are not
implicitly loaded by changing the dropdown.

1. Sync Experiments `main` and its pinned `korgis` submodule.
2. Start Korgis on loopback with its admin API enabled. Set the sd-server
   executable **in the Korgis process environment**, so models loaded after
   startup find the same native image runtime:

   ```bash
   cd ~/Projects/experiments/korgis
   unset LOCAL_LLM_BACKEND
   export LOCAL_LLM_SD_SERVER_BIN="$HOME/.local-llm/tools/sdcpp-b43af40461cc64c89cac3b621019f8914f50dd9c/build/bin/sd-server"
   uv run --frozen local-llm serve --model flux-3-image-klein-gguf-q5km \
     --host 127.0.0.1 --port 1235 --enable-admin-api --no-download
   ```

3. Launch the UI with `KORGIS_BASE_URL=http://127.0.0.1:1235 npm run dev -- --host 127.0.0.1`.
4. Select the local model. **Load model** attempts to keep the current one
   resident too; host memory admission can reject it. **Replace current model**
   is an *explicit confirmed* one-for-one action that stops the sole resident
   model and activates the selected one, attempting to restore the original
   model if activation fails. Never replace during an active generation.
5. The UI uses the live `/v1/models` route to enable generation only after
   the selected model is reported resident. Both local models can remain
   resident if the host budget allows; otherwise use explicit replacement.

Only catalogue-listed local image engines are exposed by the Playground
runtime-control proxy; its POST endpoint is restricted to same-origin and
loopback Host requests. Korgis must be started with `--enable-admin-api`,
otherwise controls are not offered. Calls to the Korgis admin API set
`no_download=true` for the requested model. Missing Qwen Turbo auxiliary
artifacts must be installed separately before loading; the UI will not fetch
weights in the background. This workflow changes **runtime residency**,
not installed model weights or the benchmark's cloud provider configuration.


## Local Image-to-Image in the Playground (draft PR #132)

The existing Playground supports both `Text to Image` and a **local-only**
`Image to Image` mode. It requires the [Korgis image-edit PR #260](https://github.com/daniele21/korgis/pull/260)
running with `--image-editing-enabled`, its pinned Qwen3-VL projector present
and checked, and sufficient Mac memory headroom. The feature is deliberately
limited to Qwen Image 2.1 Turbo GGUF; the edit toggle stays disabled for other
models or when the live Korgis `/v1/models` response does not confirm
`image_editing_enabled: true`.

Start Korgis in one terminal (from its edit branch):

```bash
cd ~/Projects/experiments/korgis
git fetch origin
git switch feat/qwen-image-21-turbo-edit-foundation-20261108
git pull --ff-only

uv run --frozen local-llm serve \
  --model qwen-image-2.1-turbo-gguf-q4km \
  --image-editing-enabled \
  --host 127.0.0.1 --port 1235 \
  --sd-server-bin "$HOME/.local-llm/tools/sdcpp-b43af40461cc64c89cac3b621019f8914f50dd9c/build/bin/sd-server" \
  --no-download
```

Then start Experiments from its UI feature branch:

```bash
cd ~/Projects/experiments
git fetch origin
git switch feat/imagegen-playground-image-edit-20261109
git pull --ff-only
cd experiments/image-generation-benchmark/ui
npm ci
KORGIS_BASE_URL=http://127.0.0.1:1235 npm run dev -- --host 127.0.0.1
```

Open `http://127.0.0.1:5173`, choose **Qwen Image 2.1 Turbo**, refresh
engines if you started Korgis later, select **Image to Image**, upload one
PNG, write an edit instruction, choose output size and generate. Results
show original/edited comparison and downloadable PNG. Only the generated
PNG and the source image SHA-256 are persisted by Experiments, in
`playground-results/`; your original upload stays in browser memory
until you leave the page.

First release limits: one original PNG (max 8 MiB, up to 24 megapixels),
one output and 8 Turbo steps. The browser reads source dimensions first and,
when the image is over 1 megapixel or 2048 px on either side, fits it into
1 megapixel without cropping, without upscaling and on a 32px grid. It uses
high-quality canvas interpolation and encodes a new PNG locally. The image
sent to Qwen and used in the Before/After view is this prepared input; the
original file is retained only in the browser for the upload preview.
A versioned `fit-1mp-grid32-canvas-high-v1` resize policy and the
client-reported original dimensions are stored alongside the SHA-256 of the
actual prepared PNG. Dimension selection is deterministic; exact resampled
pixel bytes may vary across browser engines and OS versions. Official
reproducible benchmarks should use a pinned server-side resampler and retain
the prepared input artifact.

Output resolution defaults to **Match source proportions**, using the
prepared image's dimensions rounded to multiples of 32. Users may select
512/768/1024 presets; every output stays within 1MP. Infographics with small
text can lose sharpness when reduced, so the UI displays the before/after
dimensions and the actual model-input preview. No masks,
multi-reference, remote media URL or cloud editing. Only the loopback
Korgis server is contacted by the same-origin Node/Vite proxy.
The host RAM protection remains owned by Korgis; if it refuses startup,
release memory instead of bypassing the admission guard. The 10 GiB
effective editing resident estimate is **provisional** (roughly 15.5 GiB
reclaimable Mac memory required at startup).

To verify UI behavior without loading Qwen:

```bash
cd experiments/image-generation-benchmark/ui
npm test
npm run build
```

**Qwen 2.1 noise replay guard:** both editing and text-to-image now
offer explicit **Random each time** and **Fixed seed** modes in the Playground.
Random is the default: the browser chooses a new cryptographically random
31-bit integer for each request, sends it to Korgis and preserves the seed
in the result metadata. Fixed mode permits exact reproductions (default text
seed 42 and edit seed 43). Reusing the same RNG/seed
and latent shape that generated the input reference can cause unexpectedly
oversharpened, contrasty and noisy Qwen 2.1 edits. This was reproduced in
[stable-diffusion.cpp issue #2131](https://github.com/leejet/stable-diffusion.cpp/issues/2131)
and [ComfyUI issue #16607](https://github.com/Comfy-Org/ComfyUI/issues/16607).
To troubleshoot, repeat the same input and prompt with the Random
mode or a different fixed seed rather than reusing the seed that generated the
reference. The mechanism depends on matching initial noise, not the number
42 specifically, and it is not proof that all visual quality problems share
this cause. Avoid changing CFG or the Turbo eight-step sigma schedule as an
unvalidated sharpening fix.

A successful UI build and mocked proxy test **do not prove image editing
quality or memory safety on the Mac**. Compare before/after manually in a
real native E2E test before merging these draft PRs.

### Add FLUX.3 Image Klein GGUF Q5_K_M as a fourth local comparison arm

The Image Generation catalog includes **FLUX.3 Image Klein Q5_K_M** under
`flux-3-image-klein-gguf-q5km`, backed by the existing Korgis provider and
its separately registered FLUX.3 native model. It is the 16-step **distilled**
checkpoint (Euler/CFG 1), **not** FLUX.2 or the 20-step Klein Base version.

The user's existing transformer is used directly from
`$HOME/.lmstudio/models/unsloth/flux-3-image-klein-GGUF/flux-3-image-klein-Q5_K_M.gguf`;
Korgis #289 intentionally does not duplicate or download it. However,
FLUX.3 also needs a separate **Qwen3-VL-4B** text encoder and **FLUX.2 VAE**.
See [Korgis FLUX.3 setup guide](https://github.com/daniele21/korgis/blob/feat/flux3-klein-q5km-lmstudio-20261119/docs/flux3-image-klein-q5km.md).
Do not assume the user can generate images from the transformer file alone.

To test **FLUX + Gemini + GPT Image** from one prompt, start Korgis with
`--model flux-3-image-klein-gguf-q5km`, point the UI server at
`KORGIS_BASE_URL=http://127.0.0.1:1235`, and configure the paid provider
keys on the server. In **Compare models** select FLUX, Gemini, GPT Image.
Qwen and FLUX are separate local runtimes. To include both in the same
comparison, they must both be resident (or the run must be split into
separate sessions); `serve --model` does not load them both. Korgis can
load multiple runtimes with `--models`, but the host memory policy can
refuse simultaneous loading on 32 GiB machines.

Benchmark CLI examples:

```bash
cd experiments/image-generation-benchmark

# 3-model smoke: FLUX, Gemini, GPT Image = 12 generation attempts.
uv run python scripts/run_benchmark.py \
  --models flux-3-image-klein-gguf-q5km,gemini-pro-image,openai-sunburst \
  --profile smoke --output-dir results --dry-run

# 4-model smoke: Qwen, FLUX, Gemini, GPT Image = 16 attempts.
uv run python scripts/run_benchmark.py \
  --models qwen-image-2.1-turbo-gguf-q4km,flux-3-image-klein-gguf-q5km,gemini-pro-image,openai-sunburst \
  --profile smoke --output-dir results --dry-run
```

The `budget` profile makes **80 generations** for four arms, and the
`robust` profile makes **240**. These are counts, not price estimates.
For fair comparisons, record not only the shared prompt but the actual
sampler, steps, model file quantization, backend, image size, seed
(only where supported), latency, failures and license constraints.
FLUX.3's BFL reference setup uses an optional separate prompt upsampler;
the current Korgis runtime does **not** invoke that additional 9B model.
This is an important methodological difference versus BFL API output.

The FLUX Kommunity License is not equivalent to Qwen's license; verify
commercial terms before deploying. The Korgis native 512px E2E, unified
memory peak and quality have **not** been measured on the user's Mac.

### Compare Qwen, Gemini and GPT Image from one prompt

The Playground now has a **Compare models** workspace alongside **Single image**.

1. Configure a local Korgis image runtime (`KORGIS_BASE_URL`) and the
   server-side `GEMINI_API_KEY` and `OPENAI_API_KEY` if you want to
   include cloud models. These environment variables are never sent to
   the browser.
2. Start the existing Vite Playground, choose **Compare models**. The
   model checklist defaults to configured **Qwen Image 2.1 Turbo GGUF**,
   **Gemini 3 Pro Image**, and **GPT Image Sunburst**. You may choose
   any 2–5 configured engines from the existing model catalog.
3. Enter a **single identical text prompt**, or click **Use prompt from
   Single image** to reuse a prompt already written in the Playground.
   The prefilled example asks for exactly three colored objects with
   left/right spatial relationships, a legible slogan, and photorealistic
   materials.
4. Optionally keep **Blind review** enabled. The images will be displayed
   in a randomized order with model names hidden until **Reveal models**;
   you can rate prompt adherence, visual quality, and text fidelity
   on separate 1–5 scales.
5. Click **Generate comparison**. Arms run sequentially through the
   existing `POST /api/playground/generate`; no new provider client
   is introduced. Each image becomes available as soon as its model
   completes, and one failed provider does not discard previous images.
   The local engine receives its own fresh random seed, and cloud
   providers receive no seed parameter because they do not promise
   equivalent seed semantics.
   Successful outputs also enter the Playground's existing 12-entry temporary
   session history, without duplicating the generated files.
6. **Export JSON evidence** to save the exact prompt, resolved model
   IDs, per-model defaults, generated image identifiers and hashes,
   latency, failures, source seeds (where supported), randomized
   presentation order, and any manual scores. The PNG/JPEG/WebP
   outputs and per-image manifests continue to reside in
   `playground-results/`. The export is a local receipt with references
   to these outputs, not a portable copy of all image bytes.

**Methodological limit:** this is a quick qualitative demo with one
generation per model, not a defensible overall ranking. The model configs
aim for a 1K square output but each engine retains its own native quality,
sampler and step settings. Report the configuration for each arm rather
than equating a local 8-step diffusion with a cloud quality preset. No
automatic visual score or estimated API cost is invented.

For a reproducible *multi-prompt* comparison, use the existing benchmark
runner and its Comparison / Blind review dashboard:

```bash
cd experiments/image-generation-benchmark
uv run python scripts/run_benchmark.py \
  --models qwen-image-2.1-turbo-gguf-q4km,gemini-pro-image,openai-sunburst \
  --profile smoke --output-dir results --dry-run
# Remove --dry-run only after verifying provider credentials and costs.
```

The `smoke` profile uses **4 prompts × 3 models = 12 images** (two
typography and two compositional tasks). The `budget` profile covers
**20 prompts × 3 models = 60 images** across typography, composition,
photorealism and design. The `robust` profile runs **20 prompts ×
3 model samples × 3 models = 180 images**. Report all failures and
generation latency; preserve the fixed prompt suite and artifact
checksums; use blind pairwise human ratings and task-specific OCR/text
and compositional checks. If statistical uncertainty matters, use a
larger independent prompt sample and bootstrap *by prompt*, not by
image (three samples of the same prompt are not independent tasks).

Source methodology references: [T2I-CompBench++](https://github.com/Karine-Huang/T2I-CompBench)
for attributes, counting and relations; [GenEval](https://arxiv.org/abs/2310.11513)
for object/attribute alignment; the existing Experiments `core_v1`
prompt suite for a small operational starting point.

### Session history and per-model Text-to-Image formats

Every completed Playground generation is added to a **12-entry temporary
history gallery**, newest first. Select a thumbnail to inspect its output,
timestamp, model, effective seed, output size/format, latency, and the source
prompt; editing entries also retain the original uploaded image and the
downsampled image actually sent to Qwen for Before/After comparison.

This history is held **only in React memory**, including uploaded reference
image object URLs. Switching between Playground / Comparison / Blind Review
preserves the session because Playground stays mounted. Clearing history or
closing/reloading the page discards the gallery and releases source image
object URLs. No browser storage is used. The existing completed image
artifacts and manifest files remain in the local `playground-results/`
directory: clearing the temporary UI gallery does *not* delete these files.

**Text-to-Image choices:** sizes (square, portrait, landscape) and output
encoding are derived from each model's explicit `models.yaml → playground`
allowlist, not a global or invented format list. Qwen Image 2.1 GGUF models
offer 512×512, 768×768, 1024×1024, 1024×768 and 768×1024, with PNG/JPEG/WebP
encoding supported by their native Korgis engine. For unverified cloud models,
only the configured default encoding/size is displayed; unsupported options
are not forwarded. The UI proxy and Python provider both validate requested
options against the current catalog. Fixed benchmark profiles and their
resolutions remain unchanged.

Random/fixed seed selection applies to local Korgis engines. Every random
seed is generated in-browser and sent as an explicit request argument;
the selected seed and format are preserved in the result manifest for
reproducibility. Cloud providers do not expose a seed setting until the
selected provider explicitly supports it.

## Playground — prompt to image (UI)

The **Playground** tab is the default landing screen of the existing Vite
dashboard. It supports a single prompt, selecting any image-generation
engine from `models.yaml`, generating one real image, preview and download.
The engine selector groups local Korgis models separately from paid cloud
APIs. The generation defaults (resolution, steps and guidance) come from
the selected model configuration; an optional seed is forwarded only to
the local provider. While generating, a loading state and elapsed time
are shown. No placeholder image is passed off as a generated result.

1. Start Korgis separately for the specific local model you intend to try,
   or configure the chosen cloud API key as a server-side environment
   variable. The UI never receives credentials.
2. Launch the dashboard, binding the Vite backend only on loopback:

```bash
cd experiments/image-generation-benchmark
export KORGIS_BASE_URL=http://127.0.0.1:1235   # local models only
cd ui
npm install
npm run dev
# Open http://127.0.0.1:5173 and select Playground.
```

3. Select `qwen-image-2.1-turbo-gguf-q4km`, edit the prompt, optionally
   change the seed, then click **Generate image**. A single output is
   generated via the existing Experiments Python provider factory, which
   calls Korgis' `/v1/images/generations` on loopback. The preview displays
   only the resulting image, never a fabricated image.

The Vite server handles `GET /api/playground/models`,
`POST /api/playground/generate`, and
`GET /api/playground/image?id=...` with a local, single-flight Python
process, input validation and a same-origin guard. Each result is stored
under `experiments/image-generation-benchmark/playground-results/<id>/`
with the image and a JSON manifest documenting prompt, engine,
parameters, latency and SHA-256. It is deliberately **not** a benchmark
run; it does not appear in the scored comparison list.

Cloud models appear only when their corresponding server-side
`OPENAI_API_KEY` or `GEMINI_API_KEY` is configured; using them may incur
charges. The UI shows a warning before generation but does not silently
make provider calls. Model availability reflects configuration only, not
an active health check. If Korgis is not running, the generation reports
an error; the browser does not start models or download weights.

**Security/deployment:** use the local Vite dev or preview server only
and do not publish it to the internet. The prototype does not implement
remote authentication, multi-user isolation, cancellation or billing
controls. It is a developer tool to try one prompt at a time.

### Local Mac residency and swap telemetry

The Experiments-owned `scripts/run_mac_pilot.sh` now runs a **read-only
admission preflight** against the actual Korgis host-memory guard before any
local generation. It saves `admission-probe.json` with the resident estimate,
measured reclaimable RAM, swap already in use and the admission decision.
A rejection prevents the pilot from loading the model.

During the bounded pilot, `scripts/mac_resource_probe.py` periodically
samples `sd-server` process RSS, macOS `vm_stat` free/inactive/speculative
pages, `Swapins`/`Swapouts` cumulative pages and `vm.swapusage` used bytes.
The raw `mac_resource_samples.jsonl` and derived
`summary.json → mac_resource_telemetry` capture peak native RSS, minimum
reclaimable RAM, swap-use changes and paging-in/out deltas. Readings that are
missing stay `null`. **Swap already used never increases RAM available**,
and process RSS is not equivalent to total Metal or unified-memory use.

These diagnostics measure the specific Mac run; they must not be treated
as model-agnostic memory requirements. The first native proof alone is not
a statistically valid working-set calibration. Do not turn off Korgis'
default memory guard or blindly decrease resource estimates if admission
fails.

## Compare local models with Kandinsky ImageSR 2.0 (`x1` GGUF Q8_0)

`Kandinsky-ImageSR-2.0-x1-Q8_0.gguf` is a prompt-free image-to-image
super-resolution/refinement model (`kandinsky-imagesr` architecture), not a
text-to-image generator. To compare local text-to-image models before and after
`x1` refinement, install the optional ImageSR runtime in this benchmark's
virtualenv:

```bash
cd experiments/image-generation-benchmark
uv pip install torch diffusers accelerate transformers huggingface-hub gguf pillow
uv pip install --no-deps \
  'https://huggingface.co/kandinskylab/Kandinsky-ImageSR-2.0-GGUF/resolve/main/python/kandinsky_image_sr-1.1.1-py3-none-any.whl'
```

By default, `models.yaml` resolves
`~/.lmstudio/models/kandinskylab/Kandinsky-ImageSR-2.0-GGUF/Kandinsky-ImageSR-2.0-x1-Q8_0.gguf`
(override with `KANDINSKY_IMAGESR_GGUF_PATH`).

### Option 1: Run base + refined arms together

When both the base model and its `*-kandinsky-sr-x1` arm are selected, the
runner executes the base model once per sample and passes the exact generated
image directly into `Kandinsky-ImageSR-2.0-x1-Q8_0.gguf`:

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235
uv run python scripts/run_benchmark.py \
  --models flux-3-image-klein-gguf-q5km,flux-3-image-klein-kandinsky-sr-x1 \
  --profile pilot \
  --output-dir results
```

Available composite refiner arms in `models.yaml`:
- `flux-3-image-klein-kandinsky-sr-x1` (`base_model: flux-3-image-klein-gguf-q5km`)
- `qwen-image-2.1-turbo-kandinsky-sr-x1` (`base_model: qwen-image-2.1-turbo-gguf-q4km`)

### Option 2: Refine an already-completed run

To compare `Kandinsky-ImageSR-2.0-x1-Q8_0.gguf` against images already
generated in `results/<run_id>` without re-running Korgis:

```bash
uv run python scripts/refine_run.py \
  --run-dir results/<run_id> \
  --output-dir results \
  --creativity 4
```

This creates a new self-contained comparison run in `results/` containing the
original arms plus `<model_key>+kandinsky-sr-x1` side by side in the React UI
and blind review.

### Option 3: Visual ImageSR Showcase (`x2`, `x4`, JPEG restore, deblur)

To demonstrate where `Kandinsky-ImageSR-2.0` makes a strong visual difference,
generate the 4-arm showcase matrix (`01-baseline`, `02-kandinsky-sr-c4`,
`03-kandinsky-sr-c7`, `04-reference-1k`) across `sr_x2_from_512`,
`sr_x4_from_256`, `restore_jpeg_q15` and `restore_blur`:

```bash
uv run python scripts/showcase_imagesr.py \
  --run-dir results/<run_id> \
  --prompts photo-004,text-004 \
  --output-dir results
```

Click any image in the React UI's **Comparison** or **Blind review** tab to
open the full-resolution lightbox with a **1:1 Pixels** toggle.


### Impact Studio (Comparison)

The default view is synchronized Before / after when paired refinements exist. Efficiency runs default to Lanczos vs Kandinsky at ×2/×4 (same source, same output resolution); Original vs SR remains available, including pixelated display. At ×1 the comparison is Original vs SR. Missing controls are shown explicitly, never substituted. The shared zoom and X/Y controls inspect normalized regions, and Focus hides the surrounding workspace. The Runs button reopens the collapsed run drawer.

Pipeline comparison shows two generator rows with native 1024, 512 → 1024 and 256 → 1024. Toggle Kandinsky/Lanczos and optionally 1024 + SR ×1. Stage sums and percentage time differences use recorded per-case evidence, not independent pipeline wall time; native pixel fractions are not quality metrics. Click to inspect an artifact at full resolution. All stages and advanced provenance remain available.

#### Other comparison views

- **Matrix**: compare base models horizontally and their selected Kandinsky outputs vertically, with Raw Pixels enabled by default. Matched view uses the same display frame; Native 1:1 displays each artifact at its own pixel dimensions.
- **Kandinsky Impact**: move one split slider to update every matched family; Space switches between before and after (outside focused controls).
- **Detail Inspector**: adjust zoom and normalized X/Y across the base/refined outputs. Regions are geometrically synchronized, not semantically registered across independent generators.
- **Gallery**: browse prompt/sample thumbnails and open an individual case.
- Select an exact upscale factor; unavailable variants are shown as missing rather than substituted. Same-scale variants can be selected individually. Pairing uses prompt, sample, base key, and source artifact ID when present; legacy rows without a source ID pair only when the base is unique.
- Recorded stage latencies and measured image dimensions are displayed separately. Derived inputs are labeled; summed stage timings are not independent end-to-end measurements. Pixel count and difference maps are not quality metrics.
- Advanced inspection retains runtime provenance, all outputs and difference maps. No source images or benchmark results are rewritten.

Efficiency runs additionally expose separate Lanczos control rows and a **Final pipelines** view at equal final resolution. The Executive tab uses independent timings and actual blind-review evidence.

Run `npm test` and `npm run build` inside `ui/` to validate the UI.

## Local efficiency experiment (first implementation)

This branch includes the prompt suite, three profiles, a resolution-aware source/treatment plan,
local Lanczos and decoded-size/SHA-256 verification. Run the existing Korgis service and install
the optional Kandinsky runtime and Pillow (see above). First inspect the plan; this does not
make provider calls:

```bash
cd experiments/image-generation-benchmark
uv run python scripts/run_efficiency.py --profile efficiency_smoke --dry-run
```

Then explicitly run a one-prompt capability experiment (16 planned rows: six native, six SR,
four Lanczos). This makes real local inference calls and can take significant memory/time.
The Korgis endpoint must be loopback. Keep the memory admission guard enabled.

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235
uv run python scripts/run_efficiency.py --profile efficiency_smoke --preflight \
  --output-dir results --capability-report results/efficiency-capabilities.json
```

Inspect the report, including rejected sizes/arms. A partially successful probe exits nonzero
but writes its report; if at least one final arm is verified, execution can explicitly reuse
that report (only matching resolved configuration is accepted):

```bash
uv run python scripts/run_efficiency.py --profile efficiency_smoke --execute \
  --output-dir results --capability-report results/efficiency-capabilities.json
```

Use a new report when changing runtime, hardware, installed weights or model options.
The report verifies decoded dimensions and artifact integrity, not the backend's internal
latent resolution or memory fit across a workload. The current execution uses batched
source caching, and its stage latencies are **not** measured cold/warm E2E latency.
Independent timing, blind evaluation and the Executive dashboard are described below.
Quality generation now uses atomic row checkpoints and an ETA. Do not rank using raw size.


### Independent measurements and executive review

The evaluation branch also supports a real, evidence-bound review and independent wall-time
trials. The run directory must be a completed efficiency quality run (not the preflight).

```bash
RUN=results/<run_id>
uv run python scripts/evaluate_efficiency.py --run-dir "$RUN" --prepare
open "$RUN/efficiency_review/index.html"
```

Share only the `efficiency_review/` directory for blinded review; the private mapping remains
in `blind_schedule.json`. Enter a different pseudonymous reviewer ID per person, evaluate the
four criteria, and export one JSON file per reviewer. Do not mix the legacy Blind Review votes
with these schedule-bound votes.

For independent timing, explicitly opt in to further local inference (not a dry run):

```bash
uv run python scripts/measure_efficiency.py --run-dir "$RUN" --repeats 3 --execute
uv run python scripts/evaluate_efficiency.py --run-dir "$RUN" --evaluate \
  --votes /path/reviewer1.json /path/reviewer2.json
```

The timing script performs independent source generation per pipeline, with randomized execution
order, progress and an ETA. It writes incremental timing records and preserves trial artifacts.
This is **runner wall time with uncontrolled residency**, not cold/warm or isolated GPU time.
The memory and energy fields are explicitly null. Do not use partial timing files for ranking.
The evaluation can be run before timing with empty/missing evidence; unavailable points stay
excluded. The default fixed quality anchor is `eff-flux-native-1024`; use `--anchor` if it is
unsupported, keeping the anchor consistent within a reported cohort.

Open the dashboard's **Executive** tab to see actual artifact previews, criterion-specific
relative preference, confidence intervals, latency frontier, latency budget and same-source
Kandinsky uplift. Minimum coverage: 12 common prompt/sample cases, two reviewers, two opponents
per arm, connected observations and complete timing trials for the same cohort. Smoke is
therefore a plumbing test, not a basis for a quality frontier. A 90% reliability threshold is
applied to quality generation. The bootstrap is case-clustered, not reviewer-clustered.

Still pending: controlled cold/warm residency, attributable memory/energy collection,
controlled cold/warm residency and real-device/browser validation.
The Visual Studio changes from PR #143 are incorporated, with separate Lanczos control rows
and a Final pipelines view. Use --sd-server-port with the actual native listener port for
optional trial-scoped Mac RSS/swap diagnostics; these are not unified-memory or energy estimates.


### Resume quality generation

On new efficiency runs the CLI prints the actual run directory, checkpoint count and an
estimated time remaining. After an interruption resume with the same profile and capability
report. Only new checkpoint-enabled runs are resumable; old runs are not migrated.

```bash
uv run python scripts/run_efficiency.py --profile efficiency_smoke --execute \
  --capability-report results/efficiency-capabilities.json --resume results/<run_id>
```

The runner takes an exclusive advisory lock, verifies the plan fingerprint and every successful
artifact's hash, decoded size and source lineage, and skips already recorded rows (including
failures). It never silently retries completed failures or rewrites their status. A corrupted
checkpoint is rejected; retain it for diagnosis. Atomic CSV replacement protects committed
rows, not uncommitted in-flight inference; a crash before a row is saved can repeat that
inference. Use the same hardware, weights, environment and local service when resuming;
the plan fingerprint does not prove that the loaded weights or hardware are unchanged.
The timing runner requires a complete timing session, but now supports atomic trial checkpoints
and resume for new timing sessions.

### Category analysis and failure gallery

Re-run the evaluator against existing compatible votes and timing files to emit category
cohorts. Each category is fitted independently with the same fixed anchor and coverage gates
as the overall report (at least 12 common cases and two reviewers). Pilot categories have
only four prompt/sample cases, so will normally show descriptive paired preferences rather
than an eligible category frontier. Robust has up to 12 per category.
Failure Gallery shows real matched source pairs where Kandinsky loses more votes than it wins
and separately lists invalid final outputs. This is descriptive evidence, not proof of
statistical significance. The old executive payload remains readable.

### Creativity sweep

Use a completed efficiency run with both generators and valid native sources at the selected
factor. The sweep is isolated from the efficiency frontier; it does not regenerate the bases.
Default: eight common cases selected round-robin by category, factors x2 (configurable x1/x2/x4),
creativity 0/2/4/6/8, 80 SR calls. Smaller runs require an explicit smaller case count.

```bash
uv run python scripts/run_creativity_sweep.py --run-dir "$RUN" --factor 2 --dry-run
uv run python scripts/run_creativity_sweep.py --run-dir "$RUN" --factor 2 --execute
```

Outputs are saved in `creativity-x2/` (or selected factor) with the source hash, level,
latency, validity and output hash. Existing sweep directories are protected from overwrite.
The SR runtime does not promise deterministic seeds. No automatic fidelity score, blind
sensitivity evaluation, sweep resume or dashboard is implemented yet. Do not combine this
data with the main efficiency frontier.


### Stabilized local execution and timing resume

Use the existing imagegen CI on PR #148 to validate Python, JavaScript and Vite. Pillow is
now an explicit base dependency, so integrity tests cannot be silently skipped. Run
`uv sync --locked --extra dev` to install the committed dependency resolution. Install the optional Kandinsky runtime after
sync, and use `uv run --no-sync` for inference if those packages were installed via
`uv pip install`.

Before any generation, check prerequisites without loading models:

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235
uv run --no-sync python scripts/run_efficiency.py --profile efficiency_smoke --check-local
```

Add `--manage-local-models` to the check if using a dedicated admin-enabled instance. The check
reports missing modules/weights, residency, registry and free disk space. It does not establish
GPU memory fit or support for x2/x4.

If both benchmark generators cannot stay loaded, start a **dedicated** loopback Korgis
instance with `--enable-admin-api --no-download`. Use `--manage-local-models` explicitly
with preflight, execute and independent timing. It only switches configured installed
benchmark generators, rejects unrelated or busy residents, and never enables downloads
or bypasses server admission. Do not use the option on a shared server. A refused switch
is a failed attempt; the previous model is restored when possible. This is not validated
on a real Mac yet, and does not guarantee simultaneous Kandinsky fit. In timing runs any
model switch is inside measured wall time, so this is not controlled cold/warm execution.

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235
uv run --no-sync python scripts/run_efficiency.py --profile efficiency_smoke \
  --preflight --capability-report results/efficiency-capabilities.json --manage-local-models
uv run --no-sync python scripts/run_efficiency.py --profile efficiency_smoke \
  --execute --capability-report results/efficiency-capabilities.json --manage-local-models
# use the exact printed run directory
uv run --no-sync python scripts/measure_efficiency.py --run-dir "$RUN" \
  --repeats 1 --execute --manage-local-models
# only after interruption, same arguments:
uv run --no-sync python scripts/measure_efficiency.py --run-dir "$RUN" \
  --repeats 1 --execute --manage-local-models --resume
```

Timing checkpoints verify the evidence hash, repeat count, order, platform and telemetry/
residency policy. Committed successes and failures are retained; in-flight work may repeat
after a crash. Resume only with the same machine and runtime/weights. Older timing files
without the new header are not automatically migrated. Use one repeat only for Smoke plumbing;
not a scientific performance estimate. No quality frontier is expected from three cases.


### Canvas-first Image Workspace (efficiency runs)

Inspired by the interaction patterns in [Squoosh](https://github.com/GoogleChromeLabs/squoosh), [Upscayl](https://github.com/upscayl/upscayl), and [Upscaler Model Comparison](https://github.com/JAfonsoS0pas/upscaler-comparison). No third-party implementation copied. Efficiency runs open one viewport-fitted image pair: Original vs Kandinsky by default, with Standard resize (Lanczos) as the same-resolution control. Select generator, starting size and comparison reference in the contextual inspector. Drag the divider; Space toggles sides, zoom and pan share the same transform. The bottom filmstrip browses exact prompt/sample cases, and Compare pipelines shows the six final images. Technical views remain in Advanced. Browser acceptance uses synthetic artifacts and checks geometry and interactions on desktop and mobile; actual Pilot images stay local.


## High-resolution enhancement (no Lanczos)

The independent `highres_pilot` profile contains 12 fixed detail-focused prompts (two each in
portraits, microtextures, nature, architecture, products and landscapes). Each FLUX/Qwen
generator produces one native 1024² image per prompt, then Kandinsky ×4 at creativity 4
creates a 4096² output from that exact artifact. 24 native + 24 SR outputs, no Lanczos.
The `hr-*` arms and capability report are distinct from the efficiency experiment.

On a dedicated admin-enabled loopback Korgis instance, with the existing Kandinsky Python
runtime installed:

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235
uv run --no-sync python scripts/run_efficiency.py --profile highres_pilot --check-local --manage-local-models
uv run --no-sync python scripts/run_efficiency.py --profile highres_pilot --preflight \
  --manage-local-models --capability-report results/highres-capabilities.json
# Only after all four preflight arms are verified:
uv run --no-sync python scripts/run_efficiency.py --profile highres_pilot --execute \
  --manage-local-models --capability-report results/highres-capabilities.json
```

Live highres runs require managed mode: after native generation, the runner releases
only idle allowlisted Korgis generators before loading Kandinsky to reduce overlapping
memory usage. Korgis may be left without a resident generator after SR; reload through
its existing UI or admin mechanism when needed. This is not a GPU memory admission
guarantee; the 4096² preflight must succeed on the actual device. Resume an interrupted
run with the same arguments and `--resume results/<run-id>`. Keep the prior efficiency
capability report unchanged.

The workspace automatically detects highres runs. The slider compares the same region
of Original 1024 and Kandinsky 4096. Detail 4× magnifies the fitted frame; Output 1:1
sets one output pixel per CSS pixel for the current canvas width (not physical display
pixels). Pan both images together; switch back to Fit at any time. The filmstrip uses
the original images to avoid decoding every 4K output. Without a conventional control,
this is an exploratory visual enhancement experiment, not evidence that AI outperforms
interpolation or recovers ground-truth detail.


### Automated highres showcase

With saved highres results available, install the optional
Playwright demo dependency (does not change the checked-in lockfile):

```bash
cd ui
npm install --no-save --package-lock=false playwright@1.56.1
npx playwright install chromium
npm run demo:highres
```

The script reuses a running benchmark UI or starts a temporary loopback Vite server automatically. The temporary server is closed at the end (also on errors or interruptions); an existing server is left running. No separate terminal is required. If the port is occupied by a different service, use `--url http://127.0.0.1:5174` rather than stopping that service.

The script opens a separate Chromium window, selects the latest complete highres run
and first valid pair, sweeps the original/enhanced slider, selects output 1:1, automatically ranks candidate detail regions for the chosen image pair,
pans to up to two distinct regions and repeats the reveal. It never runs inference or edits results.

```bash
npm run demo:highres -- --model flux --both --case hr-freckles \
  --roi "0.5,0.5;0.35,0.45" --speed 1 --record ../results/demo-videos
```

Use `--run <id>` to pin the smoke or pilot run, `--model qwen` to show Qwen,
`--case <prompt-id>` to select an existing case, `--roi auto` (default) for automatic
region selection, `--regions 1..5` for the maximum number of automatic crops,
and `--roi "x,y;x,y"` to override with
normalized regions (0 = left/top, 1 = right/bottom), and `--speed 0.7` for slower
motion. `--headless` is useful for recorded automation without a visible window.
Optional recordings are WebM at 1440 × 900. The script prints the video path after
closing the browser. The highlighted cursor is rendered in the page for the video,
not an operating-system cursor. Automatic selection reads the original and actual 4× artifact in Chromium and ranks
crop-sized windows by additional subpixel contrast, source texture and coarse color/
structure consistency. This is a deterministic exploratory heuristic, not semantic
saliency, perceptual quality or ground-truth recovery; it can still select artifacts.
The script logs candidate coordinates and diagnostic scores, and uses a labeled center
fallback when no strong candidate is found. Original rendering uses normal display
smoothing by default to avoid exaggerating differences through pixelation; `--raw`
opts into visible original pixels. Neither mode creates an interpolation benchmark arm.
Review the actual crops before publishing any claim about improvements.


### Editorial presentation export (visual-quality)

The mouse demo remains available as `demo:highres`. For a publication-ready comparison,
render the original saved artifacts directly into a 1080 × 1350 (4:5) canvas, without
recording the research UI. Install the optional browser and FFmpeg tools once:

```bash
cd ui
npm install --no-save --package-lock=false playwright@1.56.1
npx playwright install chromium
brew install ffmpeg  # macOS; ffmpeg and ffprobe must be on PATH
npm run demo:render -- --both --duration 28 --auto-roi
```

The director checks complete matching pairs, ranks regions for each model, and chooses
the matching case with the highest mean top-region heuristic. `--run ID` pins a saved
run; `--case hr-freckles` pins a prompt; `--model flux` uses one generator; `--regions 1..5`
limits candidate crops. Defaults: both models, two regions, 28 seconds, 25 fps.
The V2 eight-scene timeline (2/3/4/5/3/5/4/2 seconds) is used when both models have two
ranked regions; otherwise the available scenes are proportionally allocated the requested
duration. The hook starts moving within the first half second, full images are shorter,
all animated scenes reveal Kandinsky from right to left, with scene-specific timing and
slider travel; the final holds the last detail at a centered split.

A new directory under `../results/presentation-videos/` (or `--output NEW_DIRECTORY`)
contains `video.mp4`, `thumbnail.png`, `storyboard.json`, `selected-regions.json` and
`metadata.json`, plus `region-previews/` with named comparison PNGs for editorial review.
MP4 is silent H.264, yuv420p, SDR BT.709, 25 fps, fast start, CRF 16 / slow by default.
Set `--crf 17 --preset fast` to compare against the earlier encoding settings from fresh frames.
The encoder's dimensions, codec, frame count and rate are verified before publishing the
file. Use `--plan-only` to produce the cover and JSON without FFmpeg. Edit the
storyboard scene regions, titles and frame counts, then replay into a new output directory:

```bash
npm run demo:render -- --storyboard ../results/presentation-videos/<id>/storyboard.json
```

Replaying checks run, exact artifact IDs and SHA-256; it does not rerank regions.
Both original and enhanced images use normal display smoothing and identical normalized
crop geometry. The output crop spans 960 output pixels at 1:1 canvas scale. No grading,
sharpening, model calls or inference are added. The ROI ranking is an exploratory detail
heuristic, not a quality or fidelity score; inspect the cover and final crops before
publication. The current preset is visual-quality, not the engineering trade-off or
research-tool presentation. Those presets can be added independently.


#### V2 editorial review and revision

Technical ROI ranking is unchanged; the hook now has an independent mobile-scale edge
difference proxy computed on aligned 240-pixel crops. This is not semantic saliency,
visual appeal or evidence of improved fidelity. Review `region-previews/flux-1.png`,
`qwen-1.png`, etc. for recognizable subjects. `--hook qwen:1` selects a region explicitly;
repeat `--label "qwen:1=Eye and hair"` to provide human-reviewed descriptions. Never
infer a semantic label from the technical ranking alone.

To apply the reviewed portrait feedback to the exact earlier 33-second video, use its
saved storyboard (assuming the original region ordering matches the review):

```bash
npm run demo:render -- --storyboard ../results/presentation-videos/<id>/storyboard.json \
  --revise --duration 28 --hook qwen:1 \
  --label "flux:1=Facial hair and lips" --label "flux:2=Curly hair" \
  --label "qwen:1=Eye and hair" --label "qwen:2=Facial hair"
```

With `--revise`, the original paired artifacts and candidate coordinates are retained
and the V2 scene plan is rebuilt. Without it, saved V1/V2 storyboard timing and crop
edits are replayed as stored. The cover uses the chosen hook at a centered split.
Use `--plan-only` before rendering to review all candidate PNGs and the cover.

#### Reveal-only editorial motion

New visual-quality storyboards use a single narrative direction: the divider moves right
to left in every animated scene, revealing Kandinsky. Hook travel and scene durations
vary; the closing comparison remains static at 50%. The interactive research UI and
mouse demo remain bidirectional. Plain replay of saved V1/V2 plans is unchanged.

To update only the motion of an existing V2 cut, preserving its exact artifacts, crops,
labels, hook, order and frame counts, render into a new output directory:

```bash
npm run demo:render -- --storyboard ../results/presentation-videos/<id>/storyboard.json --reveal-only
```

This explicit conversion does not rerank regions or rebuild the timeline. For V1 use
`--revise` to rebuild a current storyboard.


## Kandinsky detail showcase (editorial, multi-case)

The independent `highres_showcase` profile runs ten detail-oriented prompts (eye,
feathers, watch, fabric, animal fur, Gothic stone, leaf, insect, electronics,
wood), one seed and two existing local generators. Each original 1024² is
paired with Kandinsky creativity 4 at 4096² and a deterministic Pillow
Lanczos 4096² control. Total: 20 original, 20 Kandinsky, 20 controls. The
existing highres_pilot and visual-quality video preset are unchanged.

Run on the dedicated admin-enabled loopback Korgis service with the existing
optional ImageSR runtime:

```bash
export KORGIS_BASE_URL=http://127.0.0.1:1235
uv run --no-sync python scripts/run_efficiency.py --profile highres_showcase --dry-run
uv run --no-sync python scripts/run_efficiency.py --profile highres_showcase --preflight \
  --manage-local-models --capability-report results/showcase-capabilities.json
uv run --no-sync python scripts/run_efficiency.py --profile highres_showcase --execute \
  --manage-local-models --capability-report results/showcase-capabilities.json
```

A fresh report path is required for preflight; all six arms must verify.
Use the run ID printed/created under results, not the preflight run ID.
A checkpointed run can be resumed with the same report and `--resume DIR`.
Review skips incomplete or unmatched triplets instead of substituting images.

From ui (Playwright and FFmpeg prerequisites are the same as demo:render):

```bash
npm run demo:detail -- --run RUN_ID --output ../results/showcase-review-01
open ../results/showcase-review-01/index.html
```

The review contains one contact sheet per verified triplet with up to two
candidate regions at each of 8×, 10× and 12× zoom (normalized crop width 1/zoom).
Older reviewed selections at 4× and 6× remain renderable.
Original, Lanczos and Kandinsky are displayed at the same size and location.
SHA-256 and decoded dimensions are verified from the local artifact API.
The visibility proxy is exploratory; it is not an improvement/fidelity score.
Inspect naturalness, geometry and mobile visibility; exclude artifacts.
Review the sheets and enter 2–5 distinct prompt candidates in selection.json,
strongest first. Example only; choose actual IDs from candidates.json:

```json
{"selections":[{"id":"pair-01:roi2","label":"Eye detail"},{"id":"pair-03:roi4","label":"Feather detail"}]}
```

For five selected candidates, the default 24-second cut contains six
four-second scenes: five zoomed reveals and a centered hold of the hook.
No full image scenes. All reveals move right to left. The review baseline
is not part of the final video. The render verifies candidate artifact
identities against the run; it loads one image pair at a time and rechecks
the original and Kandinsky hashes and dimensions. It uses the shared
lossless frame encoder and the existing presentation canvas.

```bash
npm run demo:detail -- --review ../results/showcase-review-01 \
  --selection ../results/showcase-review-01/selection.json \
  --output ../results/showcase-plan-01 --plan-only
npm run demo:detail -- --review ../results/showcase-review-01 \
  --selection ../results/showcase-review-01/selection.json \
  --output ../results/showcase-video-01
```

Output directories must be new. Plan-only saves every scene preview, storyboard
and metadata without encoding. The full command adds the verified MP4.
This is a selected editorial showcase, not a population-wide quality
benchmark or proof of recovered ground-truth detail.

### Oriented deep-zoom reveal

Pass `--motion push-in --duration 30` to the detail render command for a
context-first video. With five selections, each of the five moving scenes
is five seconds long: show the original full image and target outline, ease
into the exact reviewed crop, hold the original briefly, then reveal
Kandinsky from right to left with the camera fixed. The sixth scene holds
the first crop at a centered static split. The default `reveal-only` mode
is retained for compatibility. No model calls are made. `--plan-only`
also exports original, zoom, arrival, reveal and end snapshots for each
push-in scene so the motion can be inspected before encoding.

### Local AI evidence overlay and results card

The optional `--local-evidence FILE` flag preserves the reviewed crops, scene
timing, slider and model labels, adds the operator-confirmed computer to the
header, and appends a five-second evidence card after the requested scene
duration. The input JSON binds the hardware description to the exact run ID;
do not infer the benchmark machine from the rendering machine.

Example for the measured December 9 showcase run (substitute verified values
for other runs):

```json
{"runId":"bc9ce5f3-9bac-47bc-9953-5e92a6335da8","computer":"Mac mini M6","memoryGiB":32}
```

With a saved selection of five distinct subjects in the desired order:

```bash
npm run demo:detail -- --review ../results/showcase-review-deepzoom-02 \
  --selection ../results/showcase-review-deepzoom-02/selection-evidence.json \
  --local-evidence ../results/showcase-hardware.json \
  --output ../results/showcase-video-evidence-01 \
  --motion push-in --ending last-reveal --duration 25
```

The resulting duration is 30 seconds. The card requires the complete
`highres_showcase` cohort (60 successful rows; 20 matched native/SR/control
triplets), verifies the evidence matches the run and referenced artifact IDs
and hashes, and computes medians from all 20 stage measurements. Combined
time is the median of matched per-image sums, not the sum of stage medians.
Hardware is supplied from the experiment's hardware report; installed memory
is not peak memory. External model switching is excluded; zero paid API calls
does not mean zero electricity/hardware cost. Native 4K generation is not
compared in this card. `results-card.png` and `results-card.json` are exported
alongside the storyboard and MP4, also in plan-only mode. Omitting the flag
preserves the old visual layout and duration.

For the final editorial polish, append `--cold-open` to the render command.
This writes the exact first-scene thumbnail for one second before the
original push-in sequence, preserving all five scene durations and the
five-second evidence card (31 seconds total for `--duration 25`).
The optional opener is recorded in storyboard and metadata and exported
as `cold-open.png`; omitting the flag preserves the 30-second cut.
The evidence card now emphasizes installed hardware, output pixel count,
rounded median matched stage time per image and zero paid API fees. Hardware
and energy costs still apply. The underlying per-stage medians are retained
in `results-card.json` for technical reporting.
