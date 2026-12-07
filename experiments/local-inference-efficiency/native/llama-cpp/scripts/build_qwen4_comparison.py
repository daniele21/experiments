"""Build separate, instrumented upstream and SSD loaders in new scratch."""
import json
from pathlib import Path
import shutil
import subprocess
import sys

from prepare_qwen4_guarded_loader import PIN, apply

LAB = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(LAB))
import verify_inputs as vi


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()


def build(upstream, dest, kind):
    if git(upstream, "rev-parse", "HEAD") != PIN or git(upstream, "status", "--porcelain"):
        raise ValueError("clean, pinned upstream checkout required")
    if git(LAB, "status", "--porcelain", "--", "native"):
        raise ValueError("commit the native comparison sources first")
    dest.mkdir()
    source = dest / "upstream"
    subprocess.run(["git", "clone", "--shared", "--no-checkout", str(upstream), str(source)], check=True)
    git(source, "switch", "--detach", PIN)
    official = kind == "official"
    if not official:
        subprocess.run(["bash", str(Path(__file__).with_name("apply_qwen4_cache_pread_candidate.sh")), str(source)], check=True)
    apply(source, official_baseline=official)
    with (source / "src/CMakeLists.txt").open("a") as out:
        out.write(
            "\nadd_executable(korgis-qwen4-guarded-loader korgis-qwen4-guarded-loader.cpp)\n"
            "target_link_libraries(korgis-qwen4-guarded-loader PRIVATE llama-common llama)\n"
            "target_compile_features(korgis-qwen4-guarded-loader PRIVATE cxx_std_17)\n"
        )
        if official:
            out.write("target_compile_definitions(korgis-qwen4-guarded-loader PRIVATE LAB_QWEN_OFFICIAL_BASELINE=1)\n")
    build_dir = dest / "build"
    subprocess.run(["cmake", "-S", str(source), "-B", str(build_dir), "-DCMAKE_BUILD_TYPE=Release",
                    "-DLLAMA_BUILD_TESTS=OFF", "-DLLAMA_BUILD_SERVER=OFF", "-DLLAMA_BUILD_IS_DEV=OFF",
                    "-DLLAMA_BUILD_UI=OFF", "-DLLAMA_USE_PREBUILT_UI=OFF", "-DBUILD_SHARED_LIBS=OFF",
                    "-DGGML_NATIVE=OFF", "-DGGML_METAL=ON", "-DGGML_METAL_EMBED_LIBRARY=ON"], check=True)
    subprocess.run(["cmake", "--build", str(build_dir), "--target", "korgis-qwen4-guarded-loader",
                    "--parallel", "2"], check=True)
    artifact = dest / "artifact"
    artifact.mkdir()
    binary = artifact / "korgis-qwen4-guarded-loader"
    shutil.copy2(build_dir / "bin" / binary.name, binary)
    commands = "begin\nadmit 1\ncontinue 1\ncontinue fixture_ready\ncontinue released\n"
    result = subprocess.run([str(binary), "--fixture"], input=commands, capture_output=True,
                            text=True, timeout=30, check=True)
    events = [json.loads(line) for line in result.stdout.splitlines()]
    if [event.get("event") for event in events] != ["request", "allocated", "fixture_ready", "released"]:
        raise ValueError("guarded allocator fixture failed")
    native_tree = git(LAB, "rev-parse", "HEAD:./native")
    receipt = {"schema": "experiments-qwen4-comparison-artifact/v1", "kind": kind,
               "native_tree": native_tree, "upstream_commit": PIN, "binary_sha256": vi.digest_file(binary)[0]}
    (artifact / "identity.json").write_text(json.dumps(receipt, indent=2) + "\n")


if __name__ == "__main__":
    if len(sys.argv) != 4 or sys.argv[3] not in ("official", "streaming"):
        raise SystemExit("usage: build_qwen4_comparison.py CLEAN_LLAMA_CHECKOUT NEW_BUILD_DIR official|streaming")
    build(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), sys.argv[3])
