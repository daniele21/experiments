// Actual guarded loader and bounded greedy diagnostic.
#include "../ggml/src/korgis-guarded-loader.h"
#include "llama.h"
#include "llama-cpp.h"
#include "llama-model.h"
#include "llama-context.h"
#include "llama-memory.h"
#include "ggml-cpu.h"
#include "ggml-cpp.h"
#include "common.h"
#include "chat.h"
#include "../vendor/nlohmann/json.hpp"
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
static void stage(const char * name) {
    std::cout << "{\"event\":\"native_stage\",\"name\":\"" << name << "\"}" << std::endl;
    guard::command(std::string("continue stage ")+name);
}

static std::vector<llama_token> document_tokens(llama_model * model) {
    const auto * vocab = llama_model_get_vocab(model);
    auto templates = common_chat_templates_init(model, "");
    guard::require(templates && common_chat_templates_was_explicit(templates.get()), "missing model chat template");
    // Choose the length after rendering. Tokenization of the numbered filler
    // and role delimiters can add more tokens than a word count predicts.
    int lo = 40, hi = 128;
    while (lo <= hi) {
        const int lines = (lo + hi) / 2;
        std::string source;
        for (int section = 1; section <= lines; ++section) {
            source += "Log entry " + std::to_string(section) +
                ": The maintenance team inspected the ventilation system and recorded the results in the shared register.\n";
        }
        source += "\nThe final inspection found that the east wing reopened on Tuesday.\n"
            "Which day did the east wing reopen? Reply with a JSON object with just the key day.";
        common_chat_templates_inputs input;
        input.enable_thinking = false;
        common_chat_msg message;
        message.role = "user";
        message.content = std::move(source);
        input.messages.push_back(std::move(message));
        const auto rendered = common_chat_templates_apply(templates.get(), input).prompt.str();
        std::vector<llama_token> tokens(8192);
        const int count = llama_tokenize(vocab, rendered.data(), rendered.size(), tokens.data(), tokens.size(), false, true);
        guard::require(count != 0, "document tokenization");
        if (count < 0 || count > 2112) {
            hi = lines - 1;
        } else if (count < 1984) {
            lo = lines + 1;
        } else {
            tokens.resize(count);
            return tokens;
        }
    }
    throw std::runtime_error("document prompt geometry");
}

static void infer(llama_model * model, llama_context * ctx, int probe_tokens, bool chunked,
                  bool boundary_outputs, bool document) {
    stage("tokenize");
    constexpr int limit = 64;
    const char * prompt = "Explain what local AI is.\nAnswer:";
    const char * probe_prompt = "Explain what local AI is, how a model running on a personal computer processes text, and how local inference differs from a remote cloud service. Discuss privacy, hardware resources, memory usage, latency, throughput, energy, model quality and practical limitations. Give concrete examples.\nAnswer:";
    const auto * vocab = llama_model_get_vocab(model);
    std::string extended_prompt;
    if (probe_tokens==64) {
        extended_prompt=std::string(probe_prompt)+" Explain also the role of storage, memory bandwidth, expert routing, batching, caching, quantization and repeated inference requests in an offline system.";
        prompt=extended_prompt.c_str();
    } else if (probe_tokens) prompt=probe_prompt;
    std::vector<llama_token> tokens;
    if (document) {
        tokens = document_tokens(model);
    } else {
        tokens.resize(probe_tokens ? 256 : 32);
        const int count = llama_tokenize(vocab, prompt, std::strlen(prompt), tokens.data(), tokens.size(), true, false);
        guard::require(count > 0 && count <= int(tokens.size()) && (!probe_tokens || count >= probe_tokens), "prompt geometry");
        tokens.resize(probe_tokens ? probe_tokens : count);
    }
    const int count = tokens.size();
    stage("batch_init");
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
                && llama_batch_ext_set_output_logits(batch.get(),idx,i==n-1 || (boundary_outputs && (i+1)%8==0)), "batch geometry");
        }
        const auto start = clock::now();
        guard::require(llama_process(ctx,LLAMA_PROCESS_TYPE_DECODE,batch.get())==0,"decode failed");
        llama_synchronize(ctx);
        return std::max<int64_t>(1,std::chrono::duration_cast<std::chrono::microseconds>(clock::now()-start).count());
    };
    stage("first_graph");
    int64_t prefill=0;
    if (chunked || document) {
        const int chunk_size = document ? 32 : 8;
        for (int offset=0; offset<count; offset+=chunk_size) {
            const int n=std::min(chunk_size,count-offset);
            const int i=offset/chunk_size;
            const auto us=eval(tokens.data()+offset,n,offset);
            prefill+=us;
            std::cout << "{\"event\":\"prefill_chunk\",\"index\":" << i+1
                      << ",\"tokens\":" << n << ",\"compute_us\":" << us << "}" << std::endl;
            guard::command("continue chunk "+std::to_string(i+1));
        }
    } else {
        prefill=eval(tokens.data(),count,0);
    }
    std::cout << "{\"event\":\"prefill\",\"prompt_tokens\":" << count
              << ",\"compute_us\":" << prefill << "}" << std::endl;
    guard::command("continue prefill");
    stage("logits");
    if (probe_tokens) {
        const auto * logits=llama_get_logits_ith(ctx,-1);
        guard::require(logits!=nullptr,"missing logits");
        const auto id=llama_sampler_sample(sampler.get(),ctx,-1);
        guard::require(id>=0 && id<llama_vocab_n_tokens(vocab) && std::isfinite(logits[id]),"invalid sampled token");
        std::cout << "{\"event\":\"prefill_probe_done\",\"token_id\":" << id << "}" << std::endl;
        guard::command("continue prefill_probe_done");
        return;
    }
    int generated=0;
    int64_t previous_us=0;
    bool eog=false;
    std::string answer;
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
        if (document) {
            char piece[512];
            const int bytes = llama_token_to_piece(vocab, id, piece, sizeof(piece), 0, false);
            guard::require(bytes >= 0 && bytes <= int(sizeof(piece)), "output piece geometry");
            answer.append(piece, bytes);
        }
        std::cout << "{\"event\":\"token\",\"index\":" << generated
                  << ",\"token_id\":" << id << ",\"compute_us\":" << previous_us << "}" << std::endl;
        guard::command("continue token "+std::to_string(generated));
        if (generated<limit) previous_us=eval(&id,1,count+generated-1);
    }
    std::cout << "{\"event\":\"generation_done\",\"generated\":" << generated
              << ",\"stop\":\"" << (eog?"eog":"limit") << "\",\"terminal_compute_us\":"
              << (eog?previous_us:0);
    if (document) {
        const auto value = nlohmann::json::parse(answer, nullptr, false);
        const bool passed = value.is_object() && value.size() == 1 && value.contains("day") &&
            (value["day"] == "Tuesday" || value["day"] == "tuesday");
        std::cout << ",\"quality_pass\":" << (passed ? "true" : "false");
    }
    std::cout << "}" << std::endl;
    guard::command("continue generation_done");
}

static void load(const char * path, bool generate, int probe_tokens, bool chunked,
                 bool boundary_outputs, size_t cache_mib, bool adaptive, bool document) {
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
#ifndef LAB_QWEN_OFFICIAL_BASELINE
                   model->has_file_only_experts() &&
#endif
                   llama_model_n_devices(model.get()) == 1,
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
    c.n_ctx = document ? 4096 : 1024;
    c.n_batch = probe_tokens==64 ? 64 : 32;
    c.n_ubatch = adaptive ? (probe_tokens==64 ? 64 : 32) : 8;
    c.n_seq_max = 1;
    c.n_rs_seq = 0;
    c.ctx_type = LLAMA_CONTEXT_TYPE_DEFAULT;
    c.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_ENABLED;
    c.type_k = GGML_TYPE_F16;
    c.type_v = GGML_TYPE_F16;
    c.moe_cache_size = cache_mib*guard::mib;
    c.moe_cache_cpu_share = 0.0f;
    llama_context_ptr ctx(llama_init_from_model(model.get(), c));
    guard::require(ctx && ctx->get_memory() && ctx->n_ctx() == c.n_ctx && ctx->n_ubatch() >= 1 && ctx->n_ubatch() <= c.n_ubatch && (adaptive || ctx->n_ubatch()==8),
                   "unexpected actual context geometry");
    uint64_t model_actual = 0, context = 0, compute = 0;
    for (const auto & [_, row] : ctx->memory_breakdown()) {
        model_actual += row.model;
        context += row.context;
        compute += row.compute;
    }
    guard::require(model_actual && context && compute, "incomplete actual context");
    guard::checkpoint("context_ready", model_actual, context, compute);
    if (generate) infer(model.get(),ctx.get(),probe_tokens,chunked,boundary_outputs,document);
    std::cerr << "LAB_CONTEXT_UBATCH requested=" << c.n_ubatch << " actual=" << ctx->n_ubatch() << std::endl;
    ctx.reset();
    model.reset();
    guard::checkpoint("released",0,0,0);
}

int main(int argc, char ** argv) {
    int probe_tokens=0;
    bool chunked=false;
    bool boundary_outputs=false;
    if (argc==3) {
        if (!std::strcmp(argv[2],"--prefill-one")) probe_tokens=1;
        if (!std::strcmp(argv[2],"--prefill-4")) probe_tokens=4;
        if (!std::strcmp(argv[2],"--prefill-8")) probe_tokens=8;
        if (!std::strcmp(argv[2],"--prefill-32")) probe_tokens=32;
        if (!std::strcmp(argv[2],"--prefill-64")) probe_tokens=64;
        if (!std::strcmp(argv[2],"--prefill-32-chunked")) { probe_tokens=32; chunked=true; }
        if (!std::strcmp(argv[2],"--prefill-32-boundary-outputs")) { probe_tokens=32; boundary_outputs=true; }
        if (!std::strcmp(argv[2],"--infer-64-chunked")) chunked=true;
    }
    const bool document = argc == 3 && !std::strcmp(argv[2],"--compare-document");
    const bool vocab_fixture = argc == 3 && !std::strcmp(argv[2],"--document-geometry") && argv[1][0]=='/';
    const bool generate = probe_tokens || chunked || document || (argc==3 && !std::strcmp(argv[2],"--infer-64"));
    if (argc != 2 && !generate && !vocab_fixture) return 2;
    try {
        if (vocab_fixture) {
            auto params = llama_model_default_params();
            params.vocab_only = true;
            params.n_gpu_layers = 0;
            params.load_mtp = false;
            llama_backend_init();
            {
                llama_model_ptr model(llama_model_load_from_file(argv[1], params));
                guard::require(model != nullptr && llama_model_has_encoder(model.get()) == false,
                               "document vocabulary unavailable");
                std::cout << "{\"prompt_tokens\":" << document_tokens(model.get()).size() << "}" << std::endl;
            }
            llama_backend_free();
            return 0;
        }
        if (!generate && !std::strcmp(argv[1],"--cap-fixture")) {
            // Exercise the real protocol limits without allocating GiB buffers.
            guard::start();
            guard::before("mapping",1671168000);
            guard::before("mapping",guard::single_cap);
            guard::before("mapping",guard::single_cap);
            return 2;
        }
        if (!generate && !std::strcmp(argv[1],"--large-cap-fixture")) {
            guard::configure(8192);
            guard::start();
            guard::before("mapping",2048*guard::mib);
            guard::before("buffer",8192*guard::mib);
            guard::before("buffer",2048*guard::mib);
            guard::before("buffer",guard::mib);
            return 2;
        }
        if (!generate && !std::strcmp(argv[1],"--large-mapping-fixture")) {
            guard::configure(8192);
            guard::start();
            guard::before("mapping",2049*guard::mib);
            return 2;
        }
        if (!generate && !std::strcmp(argv[1],"--fixture")) {
            fixture();
            return 0;
        }
        if (argv[1][0] != '/') return 2;
        for (const char * name : {"KORGIS_QWEN_FILE_ONLY", "KORGIS_QWEN_PLE_PREAD", "KORGIS_QWEN_PLE_FILE_ONLY",
                "KORGIS_QWEN_COMPACT_PREFILL", "KORGIS_QWEN_WAVE_LOOKAHEAD", "KORGIS_QWEN_ADAPTIVE_PREFILL",
                "KORGIS_QWEN_IO_PIPELINE", "KORGIS_QWEN_IO_WORKERS", "KORGIS_QWEN_BATCHED_UPLOAD", "KORGIS_QWEN_COMPACT_WAVES", "KORGIS_QWEN_PREFILL_LIMIT"}) {
            if (std::getenv(name)) return 2;
        }
        const char * profile = std::getenv("LAB_QWEN_PROFILE");
#ifdef LAB_QWEN_OFFICIAL_BASELINE
        if (!generate || probe_tokens || chunked || !profile || std::strcmp(profile,"official-lazy")) return 2;
        constexpr size_t cache_mib = 0;
        constexpr bool adaptive = false;
#else
        if (setenv("KORGIS_QWEN_FILE_ONLY","1",1) || setenv("KORGIS_QWEN_PLE_PREAD","1",1) ||
            setenv("KORGIS_QWEN_PLE_FILE_ONLY","1",1)) return 2;
        // Only fixed, reviewed profiles are accepted. No arbitrary cache sizes
        // or inherited experimental runtime settings. Native allocation caps
        // and supervisor admission are identical for every profile.
        if (!profile) profile = "serial-1g";
        size_t cache_mib = 1024;
        const char * workers = nullptr;
        bool adaptive=false, compact=false, lookahead=false;
        if (!std::strcmp(profile,"serial-2g")) cache_mib = 2048;
        else if (!std::strcmp(profile,"pipeline-1w")) workers = "1";
        else if (!std::strcmp(profile,"pipeline-2w")) workers = "2";
        else if (!std::strcmp(profile,"pipeline-batched-2w")) {
            workers = "2";
            if (setenv("KORGIS_QWEN_BATCHED_UPLOAD","1",1)) return 2;
        }
        else if (!std::strcmp(profile,"pipeline-4w")) workers = "4";
        else if (!std::strcmp(profile,"pipeline-2w-2g")) { cache_mib = 2048; workers = "2"; }
        else if (!std::strcmp(profile,"pipeline-2w-4g")) { cache_mib = 4096; workers = "2"; }
        else if (!std::strcmp(profile,"pipeline-2w-6g")) { cache_mib = 6144; workers = "2"; }
        else if (!std::strcmp(profile,"pipeline-2w-8g")) { cache_mib = 8192; workers = "2"; }
        else if (!std::strcmp(profile,"prefill-adaptive")) { adaptive=true; workers="2"; }
        else if (!std::strcmp(profile,"prefill-compact")) { adaptive=compact=true; workers="2"; }
        else if (!std::strcmp(profile,"prefill-compact-3w")) {
            adaptive=compact=true; workers="2";
            if (setenv("KORGIS_QWEN_COMPACT_WAVES","3",1)) return 2;
        }
        else if (!std::strcmp(profile,"prefill-baseline-64")) { workers="2"; }
        else if (!std::strcmp(profile,"prefill-compact-3w-64")) {
            adaptive=compact=true; workers="2";
            if (setenv("KORGIS_QWEN_COMPACT_WAVES","3",1) ||
                setenv("KORGIS_QWEN_PREFILL_LIMIT","64",1)) return 2;
        }
        else if (!std::strcmp(profile,"prefill-lookahead")) { adaptive=compact=lookahead=true; workers="2"; }
        else if (std::strcmp(profile,"serial-1g")) return 2;
        if (!generate && std::strcmp(profile,"serial-1g")) return 2;
        if (workers && (setenv("KORGIS_QWEN_IO_PIPELINE","1",1) ||
                        setenv("KORGIS_QWEN_IO_WORKERS",workers,1))) return 2;
        const bool extended = !std::strcmp(profile,"prefill-baseline-64") || !std::strcmp(profile,"prefill-compact-3w-64");
        if (extended != (probe_tokens==64)) return 2;
        if (adaptive && (probe_tokens!=(extended?64:32) || chunked || boundary_outputs)) return 2;
        if ((adaptive && setenv("KORGIS_QWEN_ADAPTIVE_PREFILL","1",1)) ||
            (compact && setenv("KORGIS_QWEN_COMPACT_PREFILL","1",1)) ||
            (lookahead && setenv("KORGIS_QWEN_WAVE_LOOKAHEAD","1",1))) return 2;
        guard::configure(cache_mib);
#endif
        llama_backend_init();
        load(argv[1],generate,probe_tokens,chunked,boundary_outputs,cache_mib,adaptive,document);
        guard::active = false;
        llama_backend_free();
        return 0;
    } catch (const std::exception & exc) {
        const std::string message=exc.what();
        // Fixed public diagnostic categories; no model path or arbitrary exception text.
        const char * code="other_exception";
        for (const char * known : {"prompt geometry","missing model chat template","document prompt geometry","document tokenization",
                "document vocabulary unavailable","inference resources","batch geometry","decode failed",
                "missing logits","invalid sampled token","output piece geometry","unqualified allocation thread",
                "native allocation cap exceeded","unqualified custom buffer allocator",
                "guard refused","device headroom unavailable","mapped device headroom unavailable",
                "Qwen file-only expert escaped the cache graph","Qwen file-only payload escaped the compact graph",
                "Qwen cache pread: unsupported graph or insufficient slots for ubatch",
                "Qwen PLE compact graph exceeds staging capacity","Qwen PLE pread invalid row ID",
                "Qwen cache pread: unsupported source or staging size","Qwen compact prefill: unsupported wave matmul",
                "Qwen compact prefill: unsupported expert graph","Qwen compact prefill: unsupported second lookup",
                "Qwen compact prefill: unsupported routed operation"}) {
            if (message==known) { code=known; break; }
        }
        std::cerr << "LAB_NATIVE_EXCEPTION: " << code << "\n";
        return 2;
    }
}
