"""Validate the local native research launch manifest before any MCB inference."""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.request import ProxyHandler, build_opener

from benchmark_core import ResolvedModel

_SHA = re.compile(r"[a-f0-9]{64}")


def validate_native_manifest(payload: Mapping[str, Any], *, expected_alias: str,
                             expected_profile: str, url: str,
                             allow_memory_warnings: bool = False) -> dict[str, Any]:
    if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]+/v1", url):
        raise ValueError("Native research endpoint must be IPv4 loopback")
    if payload.get("status") != "running" or payload.get("profile") != expected_profile:
        raise ValueError("Native launch is not running the requested research profile")
    memory_policy = payload.get("memory_policy")
    if memory_policy not in (None, "strict", "warning_override"):
        raise ValueError("Unknown Native memory policy")
    if memory_policy == "warning_override" and not allow_memory_warnings:
        raise ValueError("Native memory warning override requires MCB_NATIVE_ALLOW_MEMORY_WARNINGS=1")
    if url != f"http://127.0.0.1:{payload.get('port')}/v1":
        raise ValueError("Native manifest port differs from provider URL")
    if payload.get("source_revision") != "bcead18b6733f7a18f88660a659490a7e6e1738c":
        raise ValueError("Unexpected frozen source revision")
    if (payload.get("model_sha256") != "9f4ec1d7a5d00d838ff14ba914076367dd5fa9e58bcb502d0b958de1673ba956"
            or payload.get("model_bytes") != 66253568128):
        raise ValueError("Native model artifact identity differs")
    if expected_alias not in payload.get("aliases", []):
        raise ValueError("Native model alias not advertised in manifest")
    if (payload.get("context") != 8192 or payload.get("mtp") is not False
            or payload.get("session_count") != 1 or payload.get("prefill_chunk") != 128
            or payload.get("cache_target_gib") != 2
            or payload.get("effective_cache", {}).get("cache_experts") != 701
            or payload.get("host_model") != "Mac18,5"
            or payload.get("host_ram_bytes") != 32 * 1024**3):
        raise ValueError("Native comparison requires declared 8K single-session static2 settings")
    if expected_profile == "static2" and payload.get("worker_config") != {
        "DS4_METAL_STREAMING_EXPERT_PREAD_THREADS": "4", "DS4_KN_PREAD_QOS": "utility"
    }:
        raise ValueError("Native worker request differs")
    if not _SHA.fullmatch(str(payload.get("binary_sha256", ""))):
        raise ValueError("Native binary hash missing")
    pid = payload.get("pid")
    if type(pid) is not int or pid <= 1:
        raise ValueError("Native server PID missing")
    # Keep paths, PID, and timestamps out of stable execution lineage.
    keys = ("profile", "source_revision", "launcher_revision", "binary_sha256",
            "source_sha256", "model_sha256", "model_bytes", "context",
            "cache_target_gib", "effective_cache", "worker_config", "mtp",
            "session_count", "prefill_chunk", "host_model", "host_ram_bytes")
    identity = {key: payload.get(key) for key in keys}
    # Keep historical strict identity stable while separating override experiments.
    if memory_policy == "warning_override":
        identity["memory_policy"] = memory_policy
    return identity


def native_execution_metadata(model: ResolvedModel, environ: Mapping[str, str]) -> dict[str, Any]:
    url = environ["KORGIS_NATIVE_BASE_URL"].rstrip("/")
    payload = json.loads(Path(environ["KORGIS_NATIVE_MANIFEST"]).read_text())
    identity = validate_native_manifest(
        payload, expected_alias=model.effective_model_id,
        expected_profile=str(model.model.metadata["native_profile"]), url=url,
        allow_memory_warnings=environ.get("MCB_NATIVE_ALLOW_MEMORY_WARNINGS") == "1",
    )
    os.kill(payload["pid"], 0)
    opener = build_opener(ProxyHandler({}))
    with opener.open(url + "/models", timeout=5) as response:
        aliases = {item["id"] for item in json.load(response)["data"]}
    if model.effective_model_id not in aliases:
        raise RuntimeError("Live native server does not advertise requested alias")
    limitations = ["local launcher evidence; static cache, not phase D",
                   "native RSS is sampled single-process footprint; not total unified memory"]
    if identity.get("memory_policy") == "warning_override":
        limitations.append("research memory warning/swap override; not memory-qualified")
    return {
        "runtime_source": "korgis-native",
        "artifact_size_bytes": identity["model_bytes"],
        "runtime_config": identity,
        "runtime_identity": {"identity": identity},
        "limitations": limitations,
    }


def native_resource_fetcher(
    model: ResolvedModel, environ: Mapping[str, str]
) -> Callable[[], Mapping[str, Any]]:
    """Sample the already-verified local server PID, not the client or whole host."""
    payload = json.loads(Path(environ["KORGIS_NATIVE_MANIFEST"]).read_text())
    pid = payload["pid"]
    if type(pid) is not int or pid <= 1:
        raise ValueError("Invalid native PID")

    def fetch() -> Mapping[str, Any]:
        raw = subprocess.check_output(
            ["ps", "-p", str(pid), "-o", "rss="],
            text=True, timeout=1.0, stderr=subprocess.DEVNULL,
        ).strip()
        rss = int(raw) * 1024  # Darwin ps RSS is KiB.
        if rss <= 0:
            raise ValueError("Missing native RSS")
        return {"observation": {
            "captured_at_utc": datetime.now(UTC).isoformat(),
            "captured_at_monotonic": time.monotonic(),
            "platform": "darwin",
            "system": {"total_memory_bytes": {
                "value": payload["host_ram_bytes"], "source": "native-launch-manifest"}},
            "runtimes": [{
                "runtime_key": model.effective_model_id,
                "model_id": model.model.model_id,
                "backend": "ds4-server-metal",
                "scope": "native-server-process",
                "process_rss_bytes": {"value": rss, "source": "darwin:ps:pid:rss"},
            }],
        }}

    return fetch
