# Local inference efficiency

Research lab for native inference engineering, independent of Korgis. First campaign: Qwen4-35B-A3B UD-Q4_K_M on Apple Silicon. Keep the existing two GGUF shards; no automatic download, conversion, cache purge or production policy changes.

## First slice

Python 3.11+ standard library; no installation or Korgis submodule required. From this directory:

```sh
python3 lab.py plan
python3 -m unittest discover -s tests -v
python3 -m http.server 8765 --bind 127.0.0.1 --directory ui
```

Open http://127.0.0.1:8765 and import local JSON reports with the file picker. Planning entries are not observations. Three historical observations with source URLs are included in the UI and kept separate from comparable measurements. The UI never executes commands, starts models, or sends prompts.

An explicit manual smoke may query an **already running** loopback endpoint, if it is your own isolated runtime, no other workload is active, and you have verified headroom:

```sh
python3 lab.py smoke --endpoint http://127.0.0.1:1235 --model qwen4-35b-a3b-ud-q4km --variant korgis-managed --confirm-existing-runtime
```

It queries /v1/models then a single bounded non-streaming chat request, with no retries and a socket timeout. It does not activate, unload or stop an external process. On macOS, capture system swap before/after; unavailable stays null. Endpoint identity and effective configuration are **unverified** in this slice; smoke is not comparable throughput evidence. Reports go to results/raw/; no raw model text, private paths or credentials in reports. Import the generated JSON in the UI. Do not retry a refused or timed-out run until the endpoint is known idle.

## Ownership

Experiments owns hypotheses, candidate patches, build provenance, experimental process supervision, measurements, comparison and visualization. Korgis owns production serving, admission, scheduling, artifact lifecycle and public telemetry. MCB owns task-quality comparisons. The existing root Korgis submodule is unchanged; this folder must work without it. No reverse dependency from Korgis to this experiment.

## Roadmap / gates

1. Native build, patches and synthetic reader tests ported from Korgis #304/#308 with MIT notice; hosted verification pending. See native/llama-cpp/README.md.
2. Build exact native candidates and verify model manifest, runtime configuration and numerical parity. No hardware claims from CI.
3. Implement independent bounded launch/stop supervision, continuous pressure/footprint/I/O sampling; exclusive reviewed central Mac task. Actual load blocked until that is reviewed and validated.
4. Compare E0–E3 on the same local checkpoint, context, seed, prompt tokens, and host; retain refusals. Then E4–E6; E7–E9 deferred. Use MCB for quality if needed.
5. Add measured comparable cohorts, repetitions, Pareto frontier, and drilldown; no rankings based on unverified smoke. Promote only qualified results to Korgis via explicit integration.

Historical source and evidence: https://github.com/daniele21/korgis/pull/308 and https://github.com/daniele21/local-runner-infra/actions/runs/47576302794. Latest actual loader stopped on paging growth; not a native allocation failure or proof of a 4 GiB inference footprint. Korgis security issue #286 remains separate and unresolved.
