# Loyal 6GB — MCB pilot (Mac Apple Silicon)

Loyal's original GGUF uses TQ1_0 decoder tensors, Q3_K output and Q2_K embeddings.
It is derived from Qwen3.8-27B and stores rotated weights with the `explicit-post`
Hadamard sign mode. Stock llama.cpp cannot be treated as compatible even if
it supports the Qwen architecture and TQ1_0 Metal matmul.
Sources: [model card](https://huggingface.co/LoyalAI/loyal-6gb),
[Metal TQ1_0 PR #35093](https://github.com/ggml-org/llama.cpp/pull/35093).

Korgis owns the model profiles and the opt-in `loyal-metal-v1` runtime recipe.
The MCB registry contains two aliases for the same exact artifact, routed through
the pinned Korgis submodule. No external runtime environment variable or model
registry overlay is needed. Native preparation is not proof of correct inference.

## 1. Check the original artifact (on Mac)

```bash
MODEL_DIR="$HOME/.lmstudio/models/LoyalAI/loyal-6gb"
cd "$MODEL_DIR"
ls -lh loyal-6gb.gguf runtime/llama-cpp-{base-commit.txt,explicit-post.patch}
shasum -a 256 loyal-6gb.gguf
# Expected: fd6c4ab8bad7bd626b70c14fe139818b2501c54ced96130672afc01aed8ec079
cat runtime/llama-cpp-base-commit.txt
```

If absent, download the official repository with `hf download LoyalAI/loyal-6gb --local-dir "$MODEL_DIR"`.
Do not silently substitute a different checkpoint or repacked artifact.

## 2. Prepare the dedicated runtime through Korgis

From the experiments checkout, initialize the exact pinned Korgis revision:

```bash
cd "$HOME/Personal/experiments"
git switch experiment/loyal-6gb-mcb
git pull --ff-only
git submodule update --init korgis
cd korgis
uv run --frozen local-llm runtime prepare loyal-6gb
uv run --frozen local-llm runtime status loyal-6gb
```

Preparation is explicit and idempotent. Korgis verifies the publisher patch's
pinned SHA-256, checks out the pinned upstream Metal commit, disables CUDA and
excludes only the publisher CUDA hunks that no longer apply to upstream.
All remaining hunks must apply exactly. The dedicated verified executable
is published in `~/.local-llm/runtimes/`; stock llama.cpp and the PrismML
runtime are not changed. The thinking profile shares this cache.
If preparation fails, stop and inspect the output. Do not start a benchmark
using the stock binary, or treat a successful build as evidence of Metal correctness.

## 3. Serve via Korgis

Stop other inference servers before running the pilot (no parallel models).
In a new Mac terminal:

```bash
cd "$HOME/Personal/experiments/korgis"
uv run --frozen local-llm runtime status loyal-6gb
uv run --frozen local-llm serve --model loyal-6gb \
  --enable-admin-api --no-download --port 1235
```

From another terminal, confirm Korgis health and the output of a trivial
structured request:

```bash
curl -fsS http://127.0.0.1:1235/health
curl -fsS http://127.0.0.1:1235/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"loyal-6gb","messages":[{"role":"user","content":"Return JSON with answer equal to 42."}],"temperature":0,"max_tokens":128,"enable_thinking":false,"response_format":{"type":"json_object"}}'
```

Confirm nonempty final answer and no thinking leakage. Inspect actual Metal offload, CPU fallbacks and the path-free runtime identity; a build or startup alone is not performance evidence. If this fails, inspect
the Korgis and llama-server logs; do not start a benchmark of failed requests.

## 4. MCB smoke (12 structured-output cases)

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
export KORGIS_BASE_URL=http://127.0.0.1:1235/v1
export BENCHMARK_TIMEOUT_SECONDS=240
export MCB_RESOURCE_TELEMETRY=1
uv run --frozen model-bench validate-config --models loyal-6gb,loyal-6gb-thinking
uv run --frozen model-bench run --models loyal-6gb --capabilities structured-output \
  --profile smoke --run-group loyal-6gb-pilot --output-dir results/scratch/loyal-6gb-pilot --progress
```

Review failure rate, quality, latency, reasoning leakage, and actual runtime
identity before running the full core suite. The suite's standard deterministic
sampling is unchanged. Thinking ON is a separate model key; record any
truncation or missing reasoning counts rather than assuming mode equivalence.

After the smoke is accepted:

```bash
uv run --frozen model-bench run --models loyal-6gb --capabilities all \
  --profile core --run-group loyal-6gb-core --progress
```

Run the thinking alias separately only after off mode is reviewed; matched
budgets and configuration are required for comparison. Record the effective
hardware/backend and keep CPU/Metal evidence separate. Dashboard publication
follows review of successful canonical runs, not smoke or failed attempts.

## 5. Advanced v1 with publisher sampling and reasoning-budget qualification

From the current Experiments main with its integrated Korgis submodule, stop
other inference servers before starting Loyal. The dedicated recipe remains
mandatory; never swap in stock llama.cpp.

```bash
cd "$HOME/Personal/experiments"
git switch main
git pull --ff-only origin main
git submodule update --init korgis
cd korgis
uv run --frozen local-llm runtime status loyal-6gb-thinking
uv run --frozen local-llm serve --model loyal-6gb-thinking \
  --enable-admin-api --no-download --inference-cache-max-entries 0 --port 1235
```

The reviewed model-card profile applies temperature 1.0, top-p 0.95,
top-k 20, min-p 0 and presence penalty 1.5 (publisher server defaults,
recommended for tool-call conversations). The card permits lowering presence
penalty for exact repetitions; treat that as a separate experiment, not an
unlogged per-case repair. Repeat penalty is unspecified by the card.
The Advanced v1 context and completion limits remain unchanged for comparison.

A switchable thinking template is not proof of an enforced token budget.
First probe the exact native runtime. This does not enable any registry control.

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
export KORGIS_BASE_URL=http://127.0.0.1:1235/v1
python3 scripts/qualify_loyal_reasoning_budget.py --via native \
  --budgets 64,128,256 \
  --output results/scratch/loyal-advanced-qualification-v1/native.json && \
python3 scripts/qualify_loyal_reasoning_budget.py --via native \
  --prompt-profile recurrence --budgets 512 \
  --output results/scratch/loyal-advanced-qualification-v1/native-512-stress.json
```

The standard native calibration demonstrated behavioral sensitivity at 64,
128 and 256. At 512 the uncapped control stopped early (410 total completion
tokens); a harder recurrence prompt stressed the larger cap and passed the
native behavioral qualification. These are not exact reasoning-token counts.
The pinned Korgis thinking alias now advertises the budget control with its
managed runtime and build compatibility guard unchanged.

Before a controlled sweep, independently qualify the API on the exact resident
Loyal model. Separate prompts avoid falsely labeling a short uncapped control
as evidence against a larger cap. Use a fresh evidence directory each time:

```bash
CAMPAIGN=loyal-reasoning-budget-v1
QUAL="results/scratch/$CAMPAIGN"
python3 scripts/qualify_loyal_reasoning_budget.py --via korgis \
  --budgets 64,128,256 --output "$QUAL/korgis-standard.json" && \
python3 scripts/qualify_loyal_reasoning_budget.py --via korgis \
  --prompt-profile recurrence --budgets 512 --output "$QUAL/korgis-512-stress.json" && \
uv run --frozen model-bench --suite advanced sweep \
  --sampling-policy model-card --model loyal-6gb-thinking \
  --reasoning-budgets 64,128,256,512 --profile advanced \
  --run-group "$CAMPAIGN" --max-consecutive-failures 3 --progress
```

This runs 1,200 benchmark cases only if both API qualifications pass. Never
bypass these requirements or interpret max output tokens as a reasoning budget.
Monitor the sweep in a separate terminal (the dashboard waits until the
qualification has completed and the first benchmark run emits evidence):

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
uv run --frozen model-bench --suite advanced watch \
  --campaign loyal-reasoning-budget-v1 --profile advanced
```

For an uncapped-thinking baseline (still limited to the suite's total output
budget), the full Advanced run is available without a reasoning budget:

```bash
uv run --frozen model-bench --suite advanced run \
  --sampling-policy model-card --models loyal-6gb-thinking \
  --profile advanced --capabilities all \
  --run-group loyal-model-card-advanced-v1 --max-consecutive-failures 3 --progress
```

This is 300 cases, not a smoke run. Monitor in a separate terminal:

```bash
cd "$HOME/Personal/experiments/experiments/model-capability-benchmark"
uv run --frozen model-bench --suite advanced watch \
  --campaign loyal-model-card-advanced-v1 --profile advanced
```

Do not publish incomplete or technically failed runs as comparable scores.
