"""Instrument only a disposable pinned Qwen4 candidate build, not the serving build."""
from pathlib import Path
import shutil
import subprocess
import sys

PIN = "1579b02545274244eb159d204218d8dfab37baf0"


def replace_once(text: str, old: str, new: str) -> str:
    if text.count(old) != 1:
        raise ValueError(f"unexpected guarded-loader anchor: {old[:80]}")
    return text.replace(old, new)


def apply(root: Path, *, official_baseline: bool = False) -> None:
    if subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip() != PIN:
        raise ValueError("unexpected upstream")
    src = Path(__file__).parent / "native"
    backend = root / "ggml/src/ggml-backend.cpp"
    model = root / "src/llama-model.cpp"
    text = backend.read_text()
    text = '#include "korgis-guarded-loader.h"\n' + text
    text = replace_once(text, "    return buft->iface.alloc_buffer(buft, size);", """    const auto id = korgis::load_guard::before("buffer", size);
    // The platform memory is unified; this is a second backend-local guard,
    // never additional host capacity.
    if (id) {
        auto dev = ggml_backend_buft_get_device(buft);
        if (dev && (ggml_backend_dev_type(dev) == GGML_BACKEND_DEVICE_TYPE_GPU ||
                    ggml_backend_dev_type(dev) == GGML_BACKEND_DEVICE_TYPE_IGPU)) {
            size_t available = 0, total = 0;
            ggml_backend_dev_memory(dev, &available, &total);
            korgis::load_guard::require(total && available <= total && available >= size + 128*korgis::load_guard::mib,
                                        "device headroom unavailable");
        }
    }
    auto result = buft->iface.alloc_buffer(buft, size);
    if (id && result) {
        try {
            korgis::load_guard::after(id, size, ggml_backend_buffer_get_size(result));
        } catch (...) {
            ggml_backend_buffer_free(result);
            throw;
        }
    }
    return result;""")
    text = replace_once(text, "    if (buft->iface.alloc_buffer_n) {\n        return buft->iface.alloc_buffer_n(buft, tensors, n_tensors);", """    if (buft->iface.alloc_buffer_n) {
        // A custom allocator could bypass the instrumented single-buffer path.
        if (korgis::load_guard::active) {
            throw std::runtime_error("unqualified custom buffer allocator");
        }
        return buft->iface.alloc_buffer_n(buft, tensors, n_tensors);""")
    text = replace_once(text, "    return device->iface.buffer_from_host_ptr(device, ptr, size, max_tensor_size);", """    const auto id = korgis::load_guard::before("mapping", size);
    if (id && (ggml_backend_dev_type(device) == GGML_BACKEND_DEVICE_TYPE_GPU ||
                ggml_backend_dev_type(device) == GGML_BACKEND_DEVICE_TYPE_IGPU)) {
        size_t available = 0, total = 0;
        ggml_backend_dev_memory(device, &available, &total);
        korgis::load_guard::require(total && available <= total && available >= size + 128*korgis::load_guard::mib,
                                    "mapped device headroom unavailable");
    }
    auto result = device->iface.buffer_from_host_ptr(device, ptr, size, max_tensor_size);
    if (id && result) {
        try {
            korgis::load_guard::after(id, size, ggml_backend_buffer_get_size(result));
        } catch (...) {
            ggml_backend_buffer_free(result);
            throw;
        }
    }
    return result;""")
    # Avoid speculative whole-file prefetch before the first grant. Actual mmap
    # registration and graph construction remain the real candidate paths.
    text_model = '#include "../ggml/src/korgis-guarded-loader.h"\n' + model.read_text()
    text_model = replace_once(text_model, "ml.init_mappings(true, use_mlock ? &pimpl->mlock_mmaps : nullptr);",
        "ml.init_mappings(!korgis::load_guard::active, use_mlock ? &pimpl->mlock_mmaps : nullptr);")
    backend.write_text(text)
    model.write_text(text_model)
    shutil.copyfile(src / "qwen4_guarded_loader.h", root / "ggml/src/korgis-guarded-loader.h")
    shutil.copyfile(src / "qwen4_guarded_loader.cpp", root / "src/korgis-qwen4-guarded-loader.cpp")
    if not official_baseline:
        instrument_streaming_graph(root)
    subprocess.run(["git", "-C", str(root), "diff", "--check"], check=True)


def instrument_streaming_graph(root: Path) -> None:
    # Diagnostic build only: distinguish all strict cache graph refusal sites.
    # Preserve the original guards and fallback behavior.
    cache = root / "src/llama-moe-cache.cpp"
    cache_text = cache.read_text()
    cache_text = replace_once(cache_text,
        "        if (n_tokens == 0 || n_tokens > max_batch || std::min(n_tokens*n_expert_used, l.slot_map->ne[1]) > groups[l.ig].n_slots) {\n            return nullptr;",
        """        if (n_tokens == 0 || n_tokens > max_batch || std::min(n_tokens*n_expert_used, l.slot_map->ne[1]) > groups[l.ig].n_slots) {
            if (pread_qwen) {
                LLAMA_LOG_ERROR("LAB_MOE_SLOT_REJECT layer=%d tokens=%lld routed=%lld experts=%lld slots=%lld reason=%s\\n",
                    il, (long long)n_tokens, (long long)n_expert_used, (long long)l.slot_map->ne[1],
                    (long long)groups[l.ig].n_slots,
                    n_tokens == 0 ? "zero_tokens" : n_tokens > max_batch ? "batch_limit" : "slot_capacity");
            }
            return nullptr;""")
    cache_text = replace_once(cache_text, "auto reject_fallback = [&]() -> llama_moe_cache_lookup {",
        "auto reject_fallback = [&](const char * reason) -> llama_moe_cache_lookup {")
    cache_text = replace_once(cache_text,
        '            throw std::runtime_error("Qwen cache pread: unsupported graph or insufficient slots for ubatch");',
        '''            LLAMA_LOG_ERROR("LAB_MOE_LOOKUP_REJECT layer=%d tokens=%lld routed=%lld reason=%s\\n",
                il, (long long)selected_experts->ne[1], (long long)selected_experts->ne[0], reason);
            throw std::runtime_error("Qwen cache pread: unsupported graph or insufficient slots for ubatch");''')
    for anchor, reason in (
        ("if (pimpl->pread_qwen && !g.loras->empty()) {", "lora"),
        ("if (slot_map == nullptr) {", "slot_map"),
        ("if (experts == nullptr) {", "expert_binding"),
        ("if (!ggml_backend_supports_op(pimpl->backend(il), ggml_mul_mat_id_ext(ctx0, experts, b, selected_experts, w_s, x_s))) {", "matmul_support"),
        ("if (!ggml_backend_supports_op(pimpl->backend(il), slots)) {", "row_lookup_support"),
    ):
        import re
        pattern = re.escape(anchor) + r"\n( +)return reject_fallback\(\);"
        cache_text, count = re.subn(pattern, lambda m: anchor + "\n" + m[1] + 'return reject_fallback("' + reason + '");', cache_text)
        if count != 1:
            raise ValueError("unexpected MoE diagnostic anchor: " + reason)
    cache.write_text(cache_text)
    # Experimental graph-owner correction: a zero-output causal file-only
    # microbatch still has to advance every layer's state. Do not construct
    # a zero-row gather or zero-token MoE. Keep the entire last-layer FFN
    # for the first conservative candidate; omit only the unused final head.
    # No change to embedding, nextn, backend sampling, or other model paths.
    qwen = root / "src/models/qwen4exp.cpp"
    qwen_text = replace_once(qwen.read_text(),
        """    ggml_tensor * inp_pos     = build_inp_pos();
    ggml_tensor * inp_out_ids = build_inp_out_ids();

    // the wide residual starts as hc identical copies of the embedding""",
        """    const bool state_only = model.has_file_only_experts() && n_outputs == 0 &&
        cparams.causal_attn && !cparams.embeddings && !cparams.embeddings_nextn &&
        samplers.empty();
    ggml_tensor * inp_pos     = build_inp_pos();
    ggml_tensor * inp_out_ids = state_only ? nullptr : build_inp_out_ids();

    // the wide residual starts as hc identical copies of the embedding""")
    qwen_text = replace_once(qwen_text,
        """    if (crop_after_nextn(inp_out_ids)) {
        res_hc = ggml_reshape_2d(ctx0, res_hc, n_embd*hc, res_hc->ne[2]);""",
        """    // All state updates and the complete final FFN have already been
    // expanded. No logits or embeddings are requested for this microbatch.
    if (state_only) {
        return;
    }
    if (crop_after_nextn(inp_out_ids)) {
        res_hc = ggml_reshape_2d(ctx0, res_hc, n_embd*hc, res_hc->ne[2]);""")
    qwen.write_text(qwen_text)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(2)
    apply(Path(sys.argv[1]))
