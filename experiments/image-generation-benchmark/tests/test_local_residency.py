import pytest

from imagegen_bench.local_residency import ResidencyManager, local_origin


class FakeKorgis:
    def __init__(self):
        self.residents = {"flux"}
        self.active = 0
        self.downloaded = True
        self.fail_target = False
        self.mutations = []

    def request(self, method, path, payload):
        if path == "/api/v1/models/registry":
            return {"models": [
                {"key": "flux", "backend": "stable_diffusion_cpp_image", "downloaded": True},
                {"key": "qwen", "backend": "stable_diffusion_cpp_image",
                 "downloaded": self.downloaded},
            ]}
        if path == "/v1/models":
            return {"data": [{"key": k} for k in sorted(self.residents)]}
        if path == "/status":
            return {"models": {k: {"active_requests": self.active} for k in self.residents}}
        self.mutations.append((method, path, payload))
        if method == "DELETE":
            self.residents.remove(path.rsplit("/", 1)[-1])
        elif method == "POST":
            if self.fail_target and payload["model"] == "qwen":
                raise RuntimeError("load refused")
            self.residents.add(payload["model"])
        return {"ok": True}


def test_explicit_switch_no_download():
    fake = FakeKorgis()
    manager = ResidencyManager(fake.request, {"flux", "qwen"})
    manager.ensure("qwen")
    assert fake.residents == {"qwen"}
    assert fake.mutations == [
        ("DELETE", "/api/v1/models/flux", None),
        ("POST", "/api/v1/models/activate", {"model": "qwen", "no_download": True}),
    ]
    manager.ensure("qwen")
    assert len(fake.mutations) == 2


@pytest.mark.parametrize("reason", ["busy", "unrelated", "missing"])
def test_switch_fails_closed(reason):
    fake = FakeKorgis()
    if reason == "busy":
        fake.active = 1
    elif reason == "unrelated":
        fake.residents.add("other")
    else:
        fake.downloaded = False
    with pytest.raises(RuntimeError):
        ResidencyManager(fake.request, {"flux", "qwen"}).ensure("qwen")
    assert not fake.mutations


def test_failed_switch_restores_previous():
    fake = FakeKorgis()
    fake.fail_target = True
    with pytest.raises(RuntimeError, match="load refused"):
        ResidencyManager(fake.request, {"flux", "qwen"}).ensure("qwen")
    assert fake.residents == {"flux"}


def test_loopback_only():
    assert local_origin("http://127.0.0.1:1235/") == "http://127.0.0.1:1235"
    for value in ("https://example.com", "http://user@localhost", "http://localhost/path"):
        with pytest.raises(ValueError):
            local_origin(value)


def test_release_generators_before_highres_sr():
    fake = FakeKorgis()
    manager = ResidencyManager(fake.request, {"flux", "qwen"})
    manager.release_generators()
    assert fake.residents == set()
    assert fake.mutations == [("DELETE", "/api/v1/models/flux", None)]
    manager.release_generators()
    assert len(fake.mutations) == 1
    manager.ensure("qwen")
    assert fake.residents == {"qwen"}


def test_release_refuses_busy_generator():
    fake = FakeKorgis()
    fake.active = 1
    with pytest.raises(RuntimeError, match="busy"):
        ResidencyManager(fake.request, {"flux", "qwen"}).release_generators()
    assert not fake.mutations
