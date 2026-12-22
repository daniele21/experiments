# Loyal 6GB — MCB pilot (Mac Apple Silicon)

Loyal's original GGUF uses TQ1_0 decoder tensors, Q3_K output and Q2_K embeddings.
It is derived from Qwen3.8-27B and stores rotated weights with the `explicit-post`
Hadamard sign mode. Stock llama.cpp cannot be treated as compatible even if
it supports the Qwen architecture and TQ1_0 Metal matmul.
Sources: [model card](https://huggingface.co/LoyalAI/loyal-6gb),
[Metal TQ1_0 PR #35093](https://github.com/ggml-org/llama.cpp/pull/35093).

The MCB registry contains two aliases for the same exact artifact and a
model-specific Korgis overlay. The pinned Korgis revision already resolves
`llama_server_bin_env` and forwards `enable_thinking` using
`chat_template_kwargs`. No Korgis core or submodule change is needed for
this pilot. Korgis integration is not yet a runtime validation.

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

## 2. Build an isolated runtime

First attempt the merged Metal commit (the PR reports tests with Loyal and
the publisher patch). The patch is from an older base; whether it applies
cleanly to the merged commit must be verified. Do not ignore a failed patch.
Do not replace Homebrew llama.cpp or the existing PrismML / Korgis runtime.

```bash
MODEL_DIR="$HOME/.lmstudio/models/LoyalAI/loyal-6gb"
mkdir -p "$HOME/Personal/runtime"
cd "$HOME/Personal/runtime"
git clone https://github.com/ggml-org/llama.cpp.git llama.cpp-loyal-metal
cd llama.cpp-loyal-metal
git checkout --detach 8f504eec6c21bf13002fb32ffde8996deb14744f
git apply --check "$MODEL_DIR/runtime/llama-cpp-explicit-post.patch" &&
git apply "$MODEL_DIR/runtime/llama-cpp-explicit-post.patch" &&
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DGGML_METAL=ON -DGGML_CUDA=OFF &&
cmake --build build --parallel 8 --target llama-server llama-cli
```

If the patch does not apply or build fails, stop and retain the output:
port/review the patch before attempting a Metal claim. For a separate CPU-only
correctness control, use a **different** clone, check out the exact
publisher base commit in `runtime/llama-cpp-base-commit.txt`, apply the same
patch, build with Metal disabled and run with GPU layers 0. Do not publish
that control as Metal efficiency evidence.

```bash
export LOYAL_LLAMA_SERVER_BIN="$HOME/Personal/runtime/llama.cpp-loyal-metal/build/bin/llama-server"
"$LOYAL_LLAMA_SERVER_BIN" --version
"$HOME/Personal/runtime/llama.cpp-loyal-metal/build/bin/llama-cli" \
  -m "$MODEL_DIR/loyal-6gb.gguf" -c 8192 -ngl 99 -n 32 \
  -p "Return the capital of Italy in one word."
```

Korgis uses the `llama_server_gpu_layers` setting, not legacy `n_gpu_layers`, for its managed subprocess. The overlay requests `all` and disables automatic fitting so context and placement are not silently changed. The pinned Korgis also checks a parseable version/build and requires build 10621 or later by default; `--version` must be accepted. If newer CLI flags or chat-template parsing cannot pass the smoke, investigate the adapter rather than permitting an unvalidated runtime.

Inspect the startup log for Metal device, TQ1_0 offload and CPU fallbacks.
A process that starts, or GPU layers reported offloaded, does not establish
that all ternary matmuls use Metal or that the Hadamard transform is correct.
Check predictable independent prompts and compare CPU/Metal results when
possible. Record the runtime source revision, patch hash and binary version.

## 3. Serve via Korgis

Stop other inference servers before running the pilot (no parallel models).
In a new Mac terminal:

```bash
cd "$HOME/Personal/experiments/korgis"
export LOCAL_LLM_REGISTRY_PATHS="$HOME/Personal/experiments/experiments/model-capability-benchmark/korgis-loyal.yaml"
export LOYAL_LLAMA_SERVER_BIN="$HOME/Personal/runtime/llama.cpp-loyal-metal/build/bin/llama-server"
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

Confirm nonempty final answer and no thinking leakage. If this fails, inspect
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
