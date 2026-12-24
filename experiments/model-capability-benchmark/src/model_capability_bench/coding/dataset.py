from __future__ import annotations

import json
from collections import Counter

from benchmark_core import Sample

from model_capability_bench.coding.prepare import digest, manifest_identity
from model_capability_bench.datasets.controlled_yaml import ROOT, ControlledYamlDataset


class PreparedCodingDataset(ControlledYamlDataset):
    """Refuse absent, edited or differently prepared data; never fetch at run time."""

    def _path(self):
        try:
            path = super()._path()
        except FileNotFoundError as exc:
            raise FileNotFoundError(
                "Run python -m model_capability_bench.coding.prepare first"
            ) from exc
        manifest = ROOT / self.spec.options["manifest_path"]
        spec = json.loads(manifest.read_text())
        data = json.loads(path.read_text())
        if data.get("manifest_sha256") != manifest_identity(spec):
            raise ValueError("Coding source manifest differs from prepared cohort")
        if data.get("cases") is None or len(data["cases"]) != 60:
            raise ValueError("Expected all 60 frozen cases")
        if Counter(c["metadata"]["difficulty"] for c in data["cases"]) != {
            "medium": 20,
            "hard": 20,
            "challenge": 20,
        }:
            raise ValueError("Incorrect coding difficulty strata")
        if digest(path) != spec.get("materialized_sha256"):
            raise ValueError("Prepared coding dataset checksum differs from frozen v1")
        return path

    @staticmethod
    def _samples(path, spec):
        # JSON parsing preserves numeric and boolean types exactly (YAML need not).
        return tuple(
            Sample(
                sample_id=c["sample_id"],
                input=c["input"],
                expected=c["expected"],
                metadata={
                    **c["metadata"],
                    "dataset_id": spec.dataset_id,
                    "dataset_revision": spec.revision,
                    "source_split": spec.split,
                    "source_index": i,
                },
            )
            for i, c in enumerate(json.loads(path.read_text())["cases"])
        )
