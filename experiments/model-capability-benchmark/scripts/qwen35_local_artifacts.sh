#!/usr/bin/env bash
# Resolve the reviewed Qwen3.5 artifact; the caller must verify actual activation.
qwen35_artifact() {
  local size="$1"
  case "$size" in
    2)
      export QWEN35_GGUF="${QWEN35_2B_GGUF:-$HOME/.local-llm/models/Qwen3.5-2B-Q4_K_M.gguf}"
      export QWEN35_SHA256="aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223"
      ;;
    4)
      export QWEN35_GGUF="${QWEN35_4B_GGUF:-$HOME/.local-llm/models/Qwen3.5-4B-Q4_K_M.gguf}"
      export QWEN35_SHA256="00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4"
      ;;
    9)
      export QWEN35_GGUF="${QWEN35_9B_GGUF:-$HOME/.local-llm/models/Qwen3.5-9B-Q4_K_M.gguf}"
      export QWEN35_SHA256="03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8"
      ;;
    0.8)
      export QWEN35_GGUF="${QWEN35_08B_GGUF:?Provide registered local 0.8B artifact}"
      export QWEN35_SHA256="${QWEN35_08B_SHA256:?Provide provenance-verified 0.8B SHA256}"
      ;;
    *) return 2;;
  esac
  test -f "$QWEN35_GGUF" || { echo "LOCAL_ARTIFACT_MISSING: $QWEN35_GGUF" >&2; return 2; }
}
