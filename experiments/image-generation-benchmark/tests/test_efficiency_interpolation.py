import hashlib
from pathlib import Path
from types import SimpleNamespace

import pytest

from imagegen_bench.interpolation import VerifiedProvider

Image = pytest.importorskip("PIL.Image")


def test_decoded_output_size_is_checked_before_caching(tmp_path: Path):
    path = tmp_path / "source.png"
    Image.new("RGB", (512, 512)).save(path)
    artifact = SimpleNamespace(
        path=str(path), sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
    )
    result = SimpleNamespace(valid=True, output_artifacts=[artifact])
    provider = SimpleNamespace(generate=lambda request: result)
    model = SimpleNamespace(
        base_model_key=None, provider_key="fake", model_id="fake",
        benchmark_mapping={"target_size": 256},
    )
    assert not VerifiedProvider(model, provider).generate(None).valid
    model.benchmark_mapping["target_size"] = 512
    assert VerifiedProvider(model, provider).generate(None) is result
    artifact.sha256 = "wrong"
    assert not VerifiedProvider(model, provider).generate(None).valid
