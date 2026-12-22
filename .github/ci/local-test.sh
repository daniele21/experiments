#!/usr/bin/env bash
# Bounded static guards; individual benchmark workflows still own all substantive suites.
set -euo pipefail

bash -n experiments/redactguard-local-anonymization/scripts/run_realistic_local.sh
python3 -m compileall -q \
  packages/benchmark-core/src/benchmark_core/persistence \
  packages/benchmark-core/src/benchmark_core/runner \
  experiments/model-capability-benchmark/src/model_capability_bench/runner

# New independent inference lab: no model, no network, no Korgis import.
(
  cd experiments/local-inference-efficiency
  python3 -m unittest discover -s tests -v
  python3 native/llama-cpp/scripts/native/run_expert_reader_smoke.py
)

# One-shot pilot, never the default Mac CI. No publication or tracked-result changes.
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || exit 2
if pgrep -x llama-server >/dev/null 2>&1; then
  echo "An inference server is already active; refusing contention"; exit 2
fi
git submodule update --init --depth 1 korgis
[[ "$(git -C korgis rev-parse HEAD)" == "$(git ls-tree HEAD korgis | awk '{print $3}')" ]] || exit 2
root="$PWD"
scratch="$(mktemp -d "${RUNNER_TEMP:-/tmp}/loyal-mcb-pilot.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
export UV_PYTHON_INSTALL_DIR="$scratch/python"
export UV_CACHE_DIR="$scratch/uv-cache"
(
  cd korgis
  uv export --quiet --frozen --no-dev --no-emit-project --no-emit-package llama-cpp-python \
    --format requirements-txt --output-file "$scratch/korgis-requirements.txt"
  uv venv --python 3.12 "$scratch/korgis-venv"
  uv pip sync --no-build --python "$scratch/korgis-venv/bin/python" "$scratch/korgis-requirements.txt"
)
export UV_PROJECT_ENVIRONMENT="$scratch/mcb-venv"
(
  cd experiments/model-capability-benchmark
  uv sync --frozen --python 3.12 --extra dev
  uv run --frozen --no-sync pytest -q tests/test_loyal_registry.py
)
if pgrep -x llama-server >/dev/null 2>&1; then
  echo "Another inference server started while preparing dependencies"; exit 2
fi
unset LOCAL_LLM_REGISTRY_PATHS
export KORGIS_BASE_URL=http://127.0.0.1:17835/v1
export BENCHMARK_TIMEOUT_SECONDS=240
export MCB_RESOURCE_TELEMETRY=1
export LOYAL_MCB_ROOT="$root/experiments/model-capability-benchmark"
export LOYAL_MCB_BIN="$scratch/mcb-venv/bin/model-bench"
export LOYAL_MCB_OUTPUT="$HOME/.local-llm/benchmarks/loyal-6gb-pilot-${GITHUB_RUN_ID}"
PYTHONPATH="$root/korgis/src" "$scratch/korgis-venv/bin/python" - <<'PY'
import os, json, logging, pathlib, socket, subprocess, time, urllib.request, signal
from local_llm_server import serve
from local_llm_server.runtime_provisioning import resolve_runtime_binary, LOYAL_RECIPE, _digest
logging.basicConfig(level=logging.INFO,format="%(levelname)s %(name)s: %(message)s")
binary=resolve_runtime_binary("loyal-6gb", LOYAL_RECIPE)
artifact=pathlib.Path.home()/".lmstudio/models/LoyalAI/loyal-6gb/loyal-6gb.gguf"
assert _digest(artifact)=="fd6c4ab8bad7bd626b70c14fe139818b2501c54ced96130672afc01aed8ec079"
for port in (17835,17891):
    with socket.socket() as sock: sock.bind(("127.0.0.1",port))
output=pathlib.Path(os.environ["LOYAL_MCB_OUTPUT"])
output.mkdir(parents=True,exist_ok=False)
print("LOYAL_MCB_OUTPUT", str(output),flush=True)
handle=None
try:
    handle=serve(model="loyal-6gb",host="127.0.0.1",port=17835,background=True,
                 no_download=True,enable_admin_api=True,llama_server_port=17891,
                 startup_timeout=240)
    deadline=time.monotonic()+15
    while True:
        try:
            with urllib.request.urlopen("http://127.0.0.1:17835/health",timeout=2): break
        except OSError:
            if time.monotonic()>deadline: raise
            time.sleep(.5)
    with urllib.request.urlopen("http://127.0.0.1:17835/v1/runtime/identity",timeout=10) as response:
        identity=json.load(response)
    assert LOYAL_RECIPE in json.dumps(identity) and _digest(binary) in json.dumps(identity)
    env=dict(os.environ)
    env.pop("PYTHONPATH",None)
    exe=env["LOYAL_MCB_BIN"]
    cwd=env["LOYAL_MCB_ROOT"]
    subprocess.run([exe,"validate-config","--models","loyal-6gb,loyal-6gb-thinking"],cwd=cwd,env=env,check=True,timeout=60)
    command=[exe,"run","--models","loyal-6gb","--capabilities","structured-output",
             "--profile","smoke","--run-group","loyal-6gb-pilot-ci-"+env["GITHUB_RUN_ID"],
             "--output-dir",str(output),"--progress"]
    p=subprocess.Popen(command,cwd=cwd,env=env,start_new_session=True)
    try:
        if p.wait(timeout=900)!=0: raise RuntimeError("MCB pilot returned nonzero")
    except BaseException:
        if p.poll() is None:
            os.killpg(p.pid,signal.SIGTERM)
            try:p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(p.pid,signal.SIGKILL);p.wait()
        raise
    print("LOYAL_MCB_PILOT_COMPLETE",flush=True)
    for result in sorted(output.rglob("*")):
        if result.is_file():
            print("LOYAL_MCB_RESULT",result.relative_to(output),result.stat().st_size,flush=True)
finally:
    if handle is not None:
        handle.shutdown()
        print("LOYAL_MCB_KORGIS_SHUTDOWN",flush=True)
PY
