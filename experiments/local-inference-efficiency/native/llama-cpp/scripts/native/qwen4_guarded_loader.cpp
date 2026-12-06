// Actual file-only loader; explicit bounded greedy diagnostic, never a server.
#include "../ggml/src/korgis-guarded-loader.h"
#include "llama.h"
#include "llama-cpp.h"
#include "llama-model.h"
#include "llama-context.h"
#include "llama-memory.h"
#include "ggml-cpu.h"
#include "ggml-cpp.h"
#include "common.h"
#include <cstring>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <memory>
#include <vector>

namespace guard = korgis::load_guard;

static void fixture() {
    guard::start();
    ggml_backend_buffer_ptr buf(ggml_backend_buft_alloc_buffer(ggml_backend_cpu_buffer_type(), 8*guard::mib));
    guard::require(buf != nullptr, "fixture allocation failed");
    ggml_backend_buffer_clear(buf.get(), 0x5a);
    guard::checkpoint("fixture_ready",8*guard::mib,0,0);
    buf.reset();
    guard::checkpoint("released",0,0,0);
}

// Fixed raw-text prompt, deliberately not a chat-template benchmark.
static void infer(llama_model * model, llama_context * ctx) {
    constexpr int limit = 64;
    const char * prompt = "Explain what local AI is.\nAnswer:";
    const auto * vocab = llama_model_get_vocab(model);
    std::vector<llama_token> tokens(32);
    const int count = llama_tokenize(vocab, prompt, std::strlen(prompt), tokens.data(), tokens.size(), true, false);
    guard::require(count > 0 && count <= 32, "prompt geometry");
    tokens.resize(count);
    std::unique_ptr<llama_batch_ext, decltype(&llama_batch_ext_free)> batch(llama_batch_ext_init(ctx), llama_batch_ext_free);
    std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)> sampler(llama_sampler_init_greedy(), llama_sampler_free);
    guard::require(batch && sampler, "inference resources");
    using clock = std::chrono::steady_clock;
    auto eval = [&](const llama_token * ids, int n, int position) {
        llama_batch_ext_clear(batch.get());
        for (int i=0; i<n; ++i) {
            const auto idx = llama_batch_ext_add_token(batch.get(), 0, ids[i]);
            const llama_pos pos = position+i;
            guard::require(idx >= 0 && llama_batch_ext_set_pos(batch.get(),idx,&pos)
                && llama_batch_ext_set_output_logits(batch.get(),idx,i==n-1), "batch geometry");
        }
        const auto start = clock::now();
        guard::require(llama_process(ctx,LLAMA_PROCESS_TYPE_DECODE,batch.get())==0,"decode failed");
        llama_synchronize(ctx);
        return std::max<int64_t>(1,std::chrono::duration_cast<std::chrono::microseconds>(clock::now()-start).count());
    };
    const auto prefill = eval(tokens.data(),count,0);
    std::cout << "{\"event\":\"prefill\",\"prompt_tokens\":" << count
              << ",\"compute_us\":" << prefill << "}" << std::endl;
    guard::command("continue prefill");
    int generated=0;
    int64_t previous_us=0;
    bool eog=false;
    for (int i=0; i<limit; ++i) {
        const auto * logits=llama_get_logits_ith(ctx,-1);
        guard::require(logits!=nullptr,"missing logits");
        const auto id=llama_sampler_sample(sampler.get(),ctx,-1);
        guard::require(id>=0 && id<llama_vocab_n_tokens(vocab) && std::isfinite(logits[id]),"invalid sampled token");
        if (llama_vocab_is_eog(vocab,id)) {
            eog=true;
            break;
        }
        ++generated;
        std::cout << "{\"event\":\"token\",\"index\":" << generated
                  << ",\"token_id\":" << id << ",\"compute_us\":" << previous_us << "}" << std::endl;
        guard::command("continue token "+std::to_string(generated));
        if (generated<limit) previous_us=eval(&id,1,count+generated-1);
    }
    std::cout << "{\"event\":\"generation_done\",\"generated\":" << generated
              << ",\"stop\":\"" << (eog?"eog":"limit") << "\",\"terminal_compute_us\":"
              << (eog?previous_us:0) << "}" << std::endl;
    guard::command("continue generation_done");
}

static void load(const char * path, bool generate) {
    const llama_model_tensor_buft_override overrides[] = {
        llm_ffn_exps_cpu_override(), {nullptr, nullptr},
    };
    auto m = llama_model_default_params();
    m.no_alloc = false;
    m.load_mode = LLAMA_LOAD_MODE_MMAP;
    m.lazy_mode = LLAMA_LAZY_MODE_ON;
    m.n_gpu_layers = -1;
    m.use_extra_bufts = false;
    m.check_tensors = false;
    m.load_mtp = false;
    m.tensor_buft_overrides = overrides;
    guard::start();
    llama_model_ptr model(llama_model_load_from_file(path, m));
    guard::require(model && !model->no_alloc() && model->arch == LLM_ARCH_QWEN4EXP &&
                   model->has_file_only_experts() && llama_model_n_devices(model.get()) == 1,
                   "unexpected actual model placement");
    const auto dev = llama_model_get_device(model.get(), 0);
    guard::require(dev && (ggml_backend_dev_type(dev) == GGML_BACKEND_DEVICE_TYPE_GPU ||
                   ggml_backend_dev_type(dev) == GGML_BACKEND_DEVICE_TYPE_IGPU) &&
                   std::string(ggml_backend_dev_description(dev)).find("Paravirtual") == std::string::npos,
                   "physical Metal required");
    uint64_t model_bytes = 0;
    for (const auto & [_, bytes] : model->memory_breakdown()) model_bytes += bytes;
    guard::checkpoint("model_loaded", model_bytes, 0, 0);
    auto c = llama_context_default_params();
    c.n_ctx = 1024;
    c.n_batch = 32;
    c.n_ubatch = 8;
    c.n_seq_max = 1;
    c.n_rs_seq = 0;
    c.ctx_type = LLAMA_CONTEXT_TYPE_DEFAULT;
    c.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_ENABLED;
    c.type_k = GGML_TYPE_F16;
    c.type_v = GGML_TYPE_F16;
    c.moe_cache_size = 1024*guard::mib;
    c.moe_cache_cpu_share = 0.0f;
    llama_context_ptr ctx(llama_init_from_model(model.get(), c));
    guard::require(ctx && ctx->get_memory() && ctx->n_ctx() == 1024 && ctx->n_ubatch() == 8,
                   "unexpected actual context geometry");
    uint64_t model_actual = 0, context = 0, compute = 0;
    for (const auto & [_, row] : ctx->memory_breakdown()) {
        model_actual += row.model;
        context += row.context;
        compute += row.compute;
    }
    guard::require(model_actual && context && compute, "incomplete actual context");
    guard::checkpoint("context_ready", model_actual, context, compute);
    if (generate) infer(model.get(),ctx.get());
    ctx.reset();
    model.reset();
    guard::checkpoint("released",0,0,0);
}

int main(int argc, char ** argv) {
    const bool generate = argc==3 && !std::strcmp(argv[2],"--infer-64");
    if (argc != 2 && !generate) return 2;
    try {
        if (!generate && !std::strcmp(argv[1],"--cap-fixture")) {
            // Exercise the real protocol limits without allocating GiB buffers.
            guard::start();
            guard::before("mapping",1671168000);
            guard::before("mapping",guard::single_cap);
            guard::before("mapping",guard::single_cap);
            return 2;
        }
        if (!generate && !std::strcmp(argv[1],"--fixture")) {
            fixture();
            return 0;
        }
        if (argv[1][0] != '/') return 2;
        for (const char * name : {"KORGIS_QWEN_FILE_ONLY", "KORGIS_QWEN_PLE_PREAD", "KORGIS_QWEN_PLE_FILE_ONLY",
                "KORGIS_QWEN_COMPACT_PREFILL", "KORGIS_QWEN_WAVE_LOOKAHEAD", "KORGIS_QWEN_ADAPTIVE_PREFILL",
                "KORGIS_QWEN_IO_PIPELINE", "KORGIS_QWEN_IO_WORKERS"}) {
            if (std::getenv(name)) return 2;
        }
        if (setenv("KORGIS_QWEN_FILE_ONLY","1",1) || setenv("KORGIS_QWEN_PLE_PREAD","1",1) ||
            setenv("KORGIS_QWEN_PLE_FILE_ONLY","1",1)) return 2;
        llama_backend_init();
        load(argv[1],generate);
        guard::active = false;
        llama_backend_free();
        return 0;
    } catch (const std::exception &) {
        std::cerr << "guarded native loader stopped\n";
        return 2;
    }
}
