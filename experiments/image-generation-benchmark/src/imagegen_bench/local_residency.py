"""Opt-in generator residency on a dedicated local Korgis instance."""
from __future__ import annotations

from collections.abc import Callable
from typing import Any
from urllib.parse import quote, urlsplit

import httpx

Request = Callable[[str, str, dict | None], dict]


def local_origin(value: str) -> str:
    parsed = urlsplit(value)
    if (parsed.scheme not in ("http", "https")
            or parsed.hostname not in ("localhost", "127.0.0.1", "::1")
            or parsed.username or parsed.password or parsed.path not in ("", "/")
            or parsed.query or parsed.fragment):
        raise ValueError("Korgis admin API requires a loopback origin")
    return f"{parsed.scheme}://{parsed.netloc}"


def http_request(origin: str, api_key: str | None = None, *, timeout: float = 600) -> Request:
    origin = local_origin(origin)

    def request(method: str, path: str, payload: dict | None = None) -> dict:
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        with httpx.Client(trust_env=False, follow_redirects=False, timeout=timeout) as client:
            response = client.request(method, origin + path, json=payload, headers=headers)
            response.raise_for_status()
            if response.status_code == 204:
                return {}
            body = response.json()
            if not isinstance(body, dict):
                raise TypeError("invalid Korgis admin response")
            return body

    return request


class ResidencyManager:
    """Only switch installed benchmark generators, never unrelated/active models."""

    def __init__(self, request: Request, allowed: set[str]) -> None:
        self.request = request
        self.allowed = allowed

    def _resident(self) -> set[str]:
        rows = self.request("GET", "/v1/models", None)["data"]
        keys = {row["key"] for row in rows}
        if len(keys) != len(rows) or not keys <= self.allowed:
            raise RuntimeError("dedicated Korgis instance has unrelated or ambiguous residents")
        return keys

    def _registry(self) -> dict[str, Any]:
        rows = self.request("GET", "/api/v1/models/registry", None)["models"]
        return {row["key"]: row for row in rows}

    def _idle(self, keys: set[str]) -> None:
        if not keys:
            return
        status = self.request("GET", "/status", None)["models"]
        for key in keys:
            count = status.get(key, {}).get("active_requests")
            if not isinstance(count, int) or isinstance(count, bool) or count != 0:
                raise RuntimeError(f"model {key} is busy or request count is unknown")

    def release_generators(self) -> None:
        """Free the dedicated instance before a memory-intensive SR phase."""
        resident = self._resident()
        self._idle(resident)
        if not resident:
            return
        registry = self._registry()
        if any(registry.get(key, {}).get("backend") != "stable_diffusion_cpp_image"
               for key in resident):
            raise RuntimeError("refusing to unload unrelated backend")
        for key in sorted(resident):
            self.request("DELETE", "/api/v1/models/" + quote(key, safe=""), None)
        if self._resident():
            raise RuntimeError("Korgis did not confirm generator release")

    def ensure(self, target: str) -> None:
        if target not in self.allowed:
            raise ValueError("model not in benchmark allowlist")
        registry = self._registry()
        entry = registry.get(target, {})
        if (entry.get("backend") != "stable_diffusion_cpp_image"
                or not (entry.get("downloaded") is True or entry.get("resident") is True)):
            raise RuntimeError(f"model {target} is not registered and installed")
        resident = self._resident()
        self._idle(resident)
        if target in resident:
            return
        if len(resident) > 1:
            raise RuntimeError("refusing ambiguous model replacement")
        previous = next(iter(resident), None)
        if previous:
            prior = registry.get(previous, {})
            if prior.get("backend") != "stable_diffusion_cpp_image":
                raise RuntimeError("refusing to unload unrelated backend")
            self.request("DELETE", "/api/v1/models/" + quote(previous, safe=""), None)
        try:
            self.request("POST", "/api/v1/models/activate", {"model": target, "no_download": True})
            if target not in self._resident():
                raise RuntimeError("Korgis did not confirm target residency")
        except (httpx.HTTPError, ValueError, KeyError, TypeError, RuntimeError) as exc:
            if previous:
                try:
                    current = self._resident()
                    if not current:
                        self.request("POST", "/api/v1/models/activate",
                                     {"model": previous, "no_download": True})
                except (httpx.HTTPError, ValueError, KeyError, TypeError, RuntimeError):
                    raise RuntimeError("model switch and restoration failed") from exc
            raise
