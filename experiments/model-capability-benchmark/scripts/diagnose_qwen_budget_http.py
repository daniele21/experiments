#!/usr/bin/env python3
"""One-case HTTP isolation probe, not a benchmark or reasoning-budget qualification.

Uses the real MCB task/provider serializer and Korgis handlers in offline mocks
before sequentially calling the local live endpoints. No dataset scores or raw
request/output are persisted. Only the local console shows native error text.
"""
from __future__ import annotations

import argparse
import contextlib
import copy
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import time
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
MODEL = "qwen3.8-27b-ud-q4km-compare-on"
ALIAS = "qwen3.8-27b-ud-q4km-thinking"
CASE = "adv-struct-57"
CAPABILITY = "advanced-structured-output"
MAX_ERROR_BYTES = 4096
ABSENT = object()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


# The probe is restricted to fixed loopback endpoints, regardless of proxy env.
OPENER = build_opener(ProxyHandler({}), NoRedirect())


class LocalConnectionError(RuntimeError):
    """Stop the diagnostic and identify the exact local endpoint that failed."""


def http(port, path, payload=None, *, timeout=10):
    request = Request(f"http://127.0.0.1:{port}{path}",
                      data=json.dumps(payload).encode() if payload is not None else None,
                      headers={"Content-Type": "application/json"})
    started = time.monotonic()
    try:
        with OPENER.open(request, timeout=timeout) as response:
            body = json.load(response)
            status = response.status
    except HTTPError as exc:
        try:
            raw = exc.read(MAX_ERROR_BYTES + 1)
            body = {"error_body": raw[:MAX_ERROR_BYTES].decode(errors="replace"),
                    "truncated": len(raw) > MAX_ERROR_BYTES}
            status = exc.code
        finally:
            exc.close()
    except (URLError, TimeoutError, OSError) as exc:
        # Fixed loopback endpoint only; never log the payload or headers.
        reason = exc.reason if isinstance(exc, URLError) else exc
        method = "POST" if payload is not None else "GET"
        raise LocalConnectionError(
            f"{method} http://127.0.0.1:{port}{path}: {type(reason).__name__}: {reason}"
        ) from None
    return status, body, round(time.monotonic() - started, 3)


def must_http(port, path, payload=None, *, timeout=10):
    status, body, _ = http(port, path, payload, timeout=timeout)
    if status != 200 or not isinstance(body, dict):
        raise RuntimeError(f"{path} returned HTTP {status}; check the local Korgis terminal")
    return body


def capture_mcb_wire():
    """Use actual smoke selection, task, generation config and OpenAI SDK wire serialization."""
    # The locked OpenAI 3.x SDK uses httpx2, not httpx.
    import httpx2 as httpx
    from openai import OpenAI
    from benchmark_core import TaskExecutionContext, resolve_capability_context
    from model_capability_bench.model_card_sampling import resolve_card_sampling
    from model_capability_bench.providers.openai_json import OpenAICompatibleJsonProvider
    from model_capability_bench.runner.capability_data import load_capability_datasets
    from model_capability_bench.runner.config import load_runner_defaults
    from model_capability_bench.runner.contracts import RunnerConfig
    from model_capability_bench.runner.engine import _configured_generation
    from model_capability_bench.suite import load_capability_suite

    suite = load_capability_suite(ROOT, suite_name="advanced")
    defaults = load_runner_defaults(ROOT)
    capability = next(c for c in suite.resolved_capabilities if c.spec.capability_id == CAPABILITY)
    [model] = suite.models.select(model_keys=(MODEL,))
    card, _ = resolve_card_sampling(ROOT, (MODEL,))
    config = RunnerConfig(run_group="qwen-http-diagnostic", profile="smoke", model_keys=(MODEL,),
                          seed=42, inference_config={"max_output_tokens": 2048, "reasoning_budget": 64, **card})
    generation = _configured_generation(suite.suite.generation, config)
    loaded = load_capability_datasets(suite=suite, capability=capability, profile=suite.profiles["smoke"],
                                     profile_id="smoke", cache_dir=defaults.cache_dir, seed=42, cache={})
    dataset_id, sample = next((did, sample) for did, ds in loaded.items()
                                       for sample in ds.samples if sample.sample_id == CASE)
    task = suite.tasks.get(capability.spec.task_id)
    context = TaskExecutionContext(run_id="qwen-http-diagnostic", dataset_id=dataset_id, profile="smoke",
                                   generation=generation, metadata=resolve_capability_context(capability.spec, loaded))
    request = task.build_request(sample, context)
    captured = []

    def intercept(req):
        if req.url.host != "127.0.0.1" or req.url.path != "/v1/chat/completions":
            raise AssertionError("Unexpected outbound request during offline capture")
        captured.append(json.loads(req.read()))
        return httpx.Response(200, json={"id": "capture-only", "object": "chat.completion", "created": 0,
            "model": ALIAS, "choices": [{"index": 0, "finish_reason": "stop", "message": {
                "role": "assistant", "content": "{}"}}]})

    provider = OpenAICompatibleJsonProvider(model, base_url="http://127.0.0.1:1235/v1",
                                          api_key="capture-only", environ={})
    provider.client.close()
    with httpx.Client(transport=httpx.MockTransport(intercept)) as client:
        provider.client = OpenAI(base_url="http://127.0.0.1:1235/v1", api_key="capture-only",
                                 http_client=client, max_retries=0)
        provider.generate(request)
    if len(captured) != 1:
        raise RuntimeError("MCB did not serialize exactly one request")
    wire = captured[0]
    if wire.get("model") != ALIAS or wire.get("reasoning_budget") != 64:
        raise RuntimeError("Unexpected MCB model or reasoning control")
    return wire, sample.expected


def capture_korgis_child():
    """Run in the Korgis checkout's own uv environment; never connect to a backend."""
    config = json.load(sys.stdin)
    # The real handler and engine run with inert lifecycle/cache objects and
    # an intercepted urlopen boundary. The native payload is never logged.
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from local_llm_server import engine as engine_module, server
        native_engine = engine_module.LlamaServerEngine.__new__(engine_module.LlamaServerEngine)
        native_engine.cfg = config["cfg"]
        native_engine.base_url = "http://127.0.0.1:1"
        native_engine.process = None
        runtime = SimpleNamespace(cfg=config["cfg"], model_id=config["cfg"]["model_id"], key=ALIAS,
                                  engine=native_engine, mark_started=lambda *a: None, mark_idle=lambda: None)
        manager = SimpleNamespace(resolve=lambda *a: runtime,
                                  lease_runtime=lambda *a: contextlib.nullcontext())
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
            runtime_manager=manager, inference_response_cache=SimpleNamespace(enabled=False))))
        captured = {}

        class Captured(BaseException):
            pass

        def intercept(req, **kwargs):
            captured.update(json.loads(req.data))
            raise Captured()

        with patch.object(engine_module, "open_llama_response", intercept):
            try:
                server.chat_completions(request, server.ChatCompletionRequest.model_validate(config["wire"]))
            except Captured:
                pass
        if not captured:
            raise RuntimeError("Korgis did not reach its native HTTP boundary")
    print(json.dumps(captured))


def capture_native_wire(korgis_root, wire, health, force_json=False):
    """Use observed health and explicit request settings; force_json is not public in /health."""
    cfg = {**health, "model_id": health["model"], "force_json": force_json,
           "default_temperature": 0.0, "default_top_p": 1.0, "default_top_k": 40,
           "default_min_p": 0.0, "default_repeat_penalty": 1.0}
    # Every sampling parameter above is explicitly present on the real MCB
    # request. Reject missing values instead of using guessed live defaults.
    required = {"temperature", "top_p", "top_k", "min_p", "repeat_penalty", "presence_penalty"}
    if required - wire.keys():
        raise RuntimeError("MCB wire does not explicitly specify all model-card sampling fields")
    command = ["uv", "run", "--frozen", "python", str(Path(__file__).resolve()), "--capture-korgis-native"]
    proc = subprocess.run(command, cwd=korgis_root, input=json.dumps({"cfg": cfg, "wire": wire}),
                          text=True, capture_output=True, timeout=90)
    if proc.returncode:
        # Don't print child stderr: runtime config may include private paths.
        raise RuntimeError(f"Offline Korgis serialization failed (exit {proc.returncode}); verify its diagnostic branch")
    native = json.loads(proc.stdout)
    if native.get("reasoning_budget_tokens") != wire["reasoning_budget"]:
        raise RuntimeError("Korgis did not forward the requested reasoning budget")
    return native


def change_key(payload, key, value=ABSENT):
    candidate = copy.deepcopy(payload)
    if value is ABSENT:
        candidate.pop(key, None)
    else:
        candidate[key] = value
    return candidate


def historical_control(native):
    """The known direct-native success settings, not the publisher baseline."""
    result = copy.deepcopy(native)
    result.update(temperature=0.0, top_p=0.8, min_p=0.05, repeat_penalty=1.1)
    for key in ("presence_penalty", "frequency_penalty", "response_format"):
        result.pop(key, None)
    return result


def differences(left, right):
    return sorted(key for key in left.keys() | right.keys() if left.get(key, ABSENT) != right.get(key, ABSENT))


def safe_settings(payload):
    # No prompts, private artifact paths or raw model output in displayed settings.
    keys = ("temperature", "top_p", "top_k", "min_p", "repeat_penalty", "presence_penalty",
            "frequency_penalty", "max_tokens", "seed", "reasoning_budget", "reasoning_budget_tokens",
            "chat_template_kwargs", "enable_thinking", "show_thinking", "response_format", "stream")
    return {key: payload[key] for key in keys if key in payload}


def fingerprint(payload):
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def summary(status, body, elapsed, expected):
    out = {"http_status": status, "seconds": elapsed}
    if status != 200:
        out.update(body)
        return out
    choices = body.get("choices") or []
    message = choices[0].get("message", {}) if choices else {}
    out.update(finish_reason=choices[0].get("finish_reason") if choices else None,
               completion_tokens=(body.get("usage") or {}).get("completion_tokens"),
               reasoning_present=bool(message.get("reasoning_content") or body.get("thinking")))
    try:
        out["expected_json_match"] = json.loads(message.get("content") or "") == expected
    except (ValueError, TypeError):
        out["expected_json_match"] = False
    return out


def emit(data):
    print(json.dumps(data, ensure_ascii=True), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=1235)
    parser.add_argument("--korgis-root", type=Path, default=ROOT.parent.parent / "korgis")
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--max-probes", type=int, default=10)
    parser.add_argument("--capture-only", action="store_true", help="Validate actual MCB serialization offline; do not contact Korgis")
    parser.add_argument("--force-json", action="store_true", help="Use only if the running Korgis was explicitly launched with LOCAL_LLM_FORCE_JSON=true")
    args = parser.parse_args()
    if not (1 <= args.port <= 65535 and 10 <= args.timeout <= 600 and 2 <= args.max_probes <= 16):
        parser.error("Require valid loopback port, timeout 10–600s and 2–16 sequential probes")
    wire, expected = capture_mcb_wire()
    emit({"stage": "mcb_wire", "case": CASE, "fingerprint": fingerprint(wire), "settings": safe_settings(wire)})
    if args.capture_only:
        return 0
    emit({"stage": "preflight", "endpoint": f"http://127.0.0.1:{args.port}/health"})
    health = must_http(args.port, "/health")
    loaded = health.get("loaded_models") or []
    if any(key != ALIAS for key in loaded):
        raise RuntimeError("Another model is resident. Stop other runs and use a dedicated Qwen diagnostic server.")
    # The benchmark reloads with these explicit settings. Do not unload other models.
    emit({"stage": "preflight", "endpoint": f"http://127.0.0.1:{args.port}/status"})
    status = must_http(args.port, "/status")
    for snapshot in (status.get("models") or {}).values():
        if snapshot.get("phase") not in (None, "idle") or (snapshot.get("active_requests") or 0) > 0:
            raise RuntimeError("A runtime is busy; stop other inference before diagnostics")
    emit({"stage": "activate", "model": ALIAS})
    activation = must_http(args.port, "/api/v1/models/activate", {"model": ALIAS, "ctx_size": 8192,
        "enable_thinking": True, "show_thinking": True, "max_concurrent_requests": 1}, timeout=660)
    if not activation.get("ok") or activation.get("key") != ALIAS:
        raise RuntimeError("Korgis did not activate the exact Qwen alias")
    emit({"stage": "verify_active_runtime", "endpoint": f"http://127.0.0.1:{args.port}/health"})
    health = must_http(args.port, "/health")
    from qualify_qwen_reasoning_budget import validate_health
    verified = validate_health(health)
    native_port = health.get("llama_server_port")
    if type(native_port) is not int or not 1 <= native_port <= 65535 or native_port == args.port:
        raise RuntimeError("Missing independent local llama-server port")
    emit({"stage": "capture_korgis_translation", "native_port": native_port})
    native = capture_native_wire(args.korgis_root, wire, health, force_json=args.force_json)
    emit({"stage": "native_wire_reconstructed", "artifact_sha256": verified,
          "force_json_assumed": args.force_json, "force_json_observed": None,
          "note": "force_json is not exposed by health; tested separately if needed",
          "fingerprint": fingerprint(native), "settings": safe_settings(native)})
    count = 0

    def probe(label, port, payload):
        nonlocal count
        if count >= args.max_probes:
            return None
        count += 1
        emit({"stage": "probe", "number": count, "label": label, "settings": safe_settings(payload)})
        status, body, elapsed = http(port, "/v1/chat/completions", payload, timeout=args.timeout)
        result = summary(status, body, elapsed, expected)
        emit({"stage": "result", "label": label, **result})
        return status

    korgis_status = probe("01-mcb-wire-via-korgis", args.port, wire)
    native_status = probe("02-exact-native-translation", native_port, native)
    if native_status == 200 and korgis_status == 200:
        emit({"stage": "diagnosis", "result": "both_endpoints_accept_request", "note": "original failure not reproduced"})
        return 0
    if native_status == 200:
        variant = (change_key(native, "response_format") if "response_format" in native
                   else change_key(native, "response_format", {"type": "json_object"}))
        probe("03-native-json-constraint-only", native_port, variant)
        probe("04-repeat-korgis", args.port, wire)
        emit({"stage": "diagnosis", "result": "korgis_native_difference", "note": "native base accepted; compare error bodies and live force_json setting"})
        return 0
    # First reproduce historical direct-native success, then restore one field
    # at a time. This can localize interacting settings as well as a lone field.
    control = historical_control(native)
    control_status = probe("03-historical-native-control", native_port, control)
    if control_status == 200:
        passing = control
        for key in differences(control, native):
            candidate = change_key(passing, key, native.get(key, ABSENT))
            outcome = probe("restore-" + key, native_port, candidate)
            if outcome is None:
                break
            if outcome != 200:
                revert = probe("confirm-revert-" + key, native_port, passing)
                emit({"stage": "diagnosis", "result": "one_field_rejection", "field": key,
                      "revert_http_status": revert, "note": "confirmed only if revert returns 200; inspect native error"})
                return 0
            passing = candidate
        emit({"stage": "diagnosis", "result": "control_accepted_no_single_rejection_observed"})
        return 0
    probe("04-native-budget-128-only", native_port, change_key(native, "reasoning_budget_tokens", 128))
    if "response_format" not in native:
        probe("05-native-json-constraint-only", native_port, change_key(native, "response_format", {"type": "json_object"}))
    emit({"stage": "diagnosis", "result": "native_control_also_failed", "note": "compare exact native error bodies before another change"})
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--capture-korgis-native"]:
        capture_korgis_child()
    else:
        try:
            raise SystemExit(main())
        except LocalConnectionError as exc:
            print(f"Stopped diagnostic: {exc}", file=sys.stderr)
            raise SystemExit(2)
        except (TimeoutError, OSError) as exc:
            # Never continue after a network timeout: a native slot may still run.
            print(f"Stopped diagnostic: {type(exc).__name__}; check runtime and terminal", file=sys.stderr)
            raise SystemExit(2)
