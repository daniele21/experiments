import copy
import unittest

import cross_hardware as cross


def receipt(arm):
    return {"arm": arm, "profile": "canary", "model": "Qwen/Qwen3.5-4B",
            "quantization": "Q4_K_M", "source_commit": "a" * 40,
            "binary_sha256": ("b" if arm == "metal" else "c") * 64,
            "artifact_manifest_sha256": "d" * 64,
            "reviewed_exclusive_run": True, "reviewed_full_offload": True}


def rows(arm):
    config = {"n_batch": 512, "n_ubatch": 128, "n_threads": 8, "type_k": "f16",
              "type_v": "f16", "n_gpu_layers": 99, "flash_attn": 1,
              "no_kv_offload": False, "n_cpu_moe": 0}
    samples = [10, 12, 14] if arm == "metal" else [20, 24, 28]
    return [{**config, "build_commit": "a" * 8,
             "backends": "Metal" if arm == "metal" else "CUDA",
             "gpu_info": "Apple M6" if arm == "metal" else "NVIDIA GB10",
             "model_filename": "/private/model.gguf", "n_prompt": pp, "n_gen": tg,
             "n_depth": 0, "samples_ts": samples, "avg_ts": sum(samples) / len(samples)}
            for pp, tg in [(128, 0), (512, 0), (0, 128)]]


class CrossHardwareTest(unittest.TestCase):
    def test_plan_never_authorizes_load(self):
        plan = cross.plan("canary")
        self.assertFalse(plan["model_load_authorized"])
        self.assertEqual(plan["workload"]["repetitions"], 3)

    def test_matching_native_import(self):
        a = cross.import_native(rows("metal"), receipt("metal"))
        b = cross.import_native(rows("cuda-gb10"), receipt("cuda-gb10"))
        self.assertNotIn("/private/", str(a))
        self.assertFalse(a["identity_verified"])
        self.assertTrue(all(r["ttft_s"] is None for r in a["rows"]))
        compared = cross.compare(b, a)
        self.assertEqual(len(compared["rows"]), 3)
        self.assertTrue(all(r["cuda_over_metal"] == 2 for r in compared["rows"]))

    def test_mismatched_artifact_settings_and_source_refused(self):
        a = cross.import_native(rows("metal"), receipt("metal"))
        b = cross.import_native(rows("cuda-gb10"), receipt("cuda-gb10"))
        for field in ("artifact_manifest_sha256", "source_commit", "quantization"):
            bad = copy.deepcopy(b)
            bad["receipt"][field] = "different"
            with self.assertRaisesRegex(ValueError, "Unmatched"):
                cross.compare(a, bad)
        bad = copy.deepcopy(b)
        bad["rows"][0]["config"]["n_ubatch"] = 256
        with self.assertRaisesRegex(ValueError, "configuration"):
            cross.compare(a, bad)

    def test_wrong_device_missing_repetitions_and_partial_matrix_refused(self):
        data = rows("cuda-gb10")
        data[0]["gpu_info"] = "NVIDIA A100"
        with self.assertRaisesRegex(ValueError, "GB10"):
            cross.import_native(data, receipt("cuda-gb10"))
        data = rows("cuda-gb10")
        data[0]["samples_ts"] = [20]
        with self.assertRaisesRegex(ValueError, "repetition"):
            cross.import_native(data, receipt("cuda-gb10"))
        with self.assertRaisesRegex(ValueError, "matrix"):
            cross.import_native(rows("cuda-gb10")[:1], receipt("cuda-gb10"))
        data = rows("metal")
        data[0]["samples_ts"][0] = float("nan")
        with self.assertRaisesRegex(ValueError, "finite"):
            cross.import_native(data, receipt("metal"))
