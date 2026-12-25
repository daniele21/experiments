"""Fail-closed Docker boundary for untrusted generated Python. No host code execution."""

from __future__ import annotations

import json
import subprocess
import threading
import uuid
from pathlib import Path
from typing import Any

WORKER = Path(__file__).with_name("sandbox_worker.py")
MAX_STREAM = 4 * 1024 * 1024


class SandboxUnavailable(RuntimeError):
    """Infrastructure failure: never count this as an incorrect model answer."""


def preflight(image: str) -> dict[str, Any]:
    if not image.startswith("python@sha256:") or len(image.split(":")[-1]) != 64:
        raise SandboxUnavailable("Coding requires the reviewed immutable Python image")
    try:
        image_data = json.loads(
            subprocess.check_output(
                ["docker", "image", "inspect", image], stderr=subprocess.DEVNULL, timeout=10
            )
        )[0]
        aliases = {image, "docker.io/library/" + image, "library/" + image}
        if not aliases.intersection(image_data.get("RepoDigests", [])):
            raise SandboxUnavailable("Docker image does not have the requested digest")
        return {
            "image": image,
            "image_id": image_data["Id"],
            "architecture": image_data["Architecture"],
        }
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError) as exc:
        raise SandboxUnavailable(
            f"Start Docker and pull the fixed image: docker pull {image}"
        ) from exc


def docker_command(image: str, name: str) -> list[str]:
    return [
        "docker",
        "run",
        "--rm",
        "--pull=never",
        "--name",
        name,
        "-i",
        "--network=none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--pids-limit=32",
        "--memory=512m",
        "--memory-swap=512m",
        "--cpus=1",
        "--ulimit",
        "nofile=64:64",
        "--ulimit",
        "core=0:0",
        "--log-driver=none",
        "--user",
        "65534:65534",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777",
        "--workdir",
        "/tmp",
        "--env",
        "PYTHONHASHSEED=0",
        image,
        "python",
        "-I",
        "-B",
        "-c",
        WORKER.read_text(),
    ]


def execute(payload: dict, *, image: str, timeout: int) -> dict:
    name = "mcb-coding-" + uuid.uuid4().hex
    try:
        proc = subprocess.Popen(
            docker_command(image, name),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
    except OSError as exc:
        raise SandboxUnavailable("Docker executable unavailable") from exc
    stdout = bytearray()
    stderr = bytearray()
    overflow = threading.Event()

    def drain(pipe, target):
        try:
            while chunk := pipe.read(65536):
                if len(target) + len(chunk) > MAX_STREAM:
                    overflow.set()
                    proc.kill()
                    return
                target.extend(chunk)
        except (OSError, ValueError):
            return

    def send():
        try:
            proc.stdin.write(json.dumps(payload, allow_nan=False).encode())
            proc.stdin.close()
        except (BrokenPipeError, OSError):
            pass

    threads = [
        threading.Thread(target=drain, args=(proc.stdout, stdout), daemon=True),
        threading.Thread(target=drain, args=(proc.stderr, stderr), daemon=True),
        threading.Thread(target=send, daemon=True),
    ]
    for thread in threads:
        thread.start()
    try:
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
            raise SandboxUnavailable("Docker command exceeded the sandbox infrastructure deadline")
        for thread in threads:
            thread.join(timeout=3)
        if overflow.is_set():
            return {"status": "output_limit"}
        if proc.returncode in (125, 126, 127):
            raise SandboxUnavailable("Docker could not start the coding container")
        if proc.returncode != 0:
            # The worker deliberately returns zero for candidate errors. A container crash
            # or OOM cannot reliably be distinguished from an infrastructure fault.
            raise SandboxUnavailable("Coding sandbox worker or container failed")
        try:
            value = json.loads(stdout)
            if not isinstance(value, dict) or value.get("status") not in {
                "ok",
                "timeout",
                "runtime_error",
                "output_limit",
            }:
                raise ValueError("Unexpected sandbox result")
            return value
        except (ValueError, TypeError) as exc:
            raise SandboxUnavailable("Malformed sandbox worker result") from exc
    finally:
        if proc.poll() is None:
            proc.kill()
        try:
            subprocess.run(
                ["docker", "rm", "-f", name],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            pass
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            if stream is not None and not stream.closed:
                stream.close()
