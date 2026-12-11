// Synthetic real-backend migration oracle. No model or live context mutation.
#pragma once
#include "ggml.h"
#include "ggml-backend.h"
#include "ggml-alloc.h"
#include "ggml-cpp.h"
#include "korgis-bank-resize-transaction.h"
#include <array>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <vector>

namespace korgis::migration_smoke {
static void check(bool ok,const char *why){if(!ok)throw std::runtime_error(why);}
constexpr int width=32;
constexpr size_t limit=1024*1024;
struct bank {
    ggml_context_ptr ctx;
    ggml_backend_buffer_ptr buffer;
    std::array<ggml_tensor*,3> tensors{};
    std::vector<uint64_t> keys;
    bank(ggml_backend_t backend,size_t slots):ctx(ggml_init({ggml_tensor_overhead()*8,nullptr,true})),keys(slots,0){
        check(bool(ctx),"migration metadata");
        tensors[0]=ggml_new_tensor_2d(ctx.get(),GGML_TYPE_F32,width,slots);
        tensors[1]=ggml_new_tensor_2d(ctx.get(),GGML_TYPE_F32,1,slots);
        tensors[2]=ggml_new_tensor_2d(ctx.get(),GGML_TYPE_Q4_0,width,slots);
        auto buft=ggml_backend_get_default_buffer_type(backend);
        auto bytes=ggml_backend_alloc_ctx_tensors_from_buft_size(ctx.get(),buft);
        check(bytes>0 && bytes<=limit/4,"migration allocation bound");
        buffer.reset(ggml_backend_alloc_ctx_tensors(ctx.get(),backend));
        check(bool(buffer) && ggml_backend_buffer_get_size(buffer.get())<=limit/4,"migration allocation");
    }
    size_t stride()const{return tensors[0]->nb[1]+tensors[1]->nb[1]+tensors[2]->nb[1];}
};
static std::vector<unsigned char> row(ggml_tensor *t,size_t slot){
    std::vector<unsigned char> out(t->nb[1]);
    ggml_backend_tensor_get(t,out.data(),slot*out.size(),out.size());
    return out;
}
static void fill(bank &b,size_t slot,uint64_t key){
    b.keys[slot]=key;
    std::array<float,width> data{};
    for(int x=0;x<width;++x)data[x]=float(int(key*3+x)-16)/32;
    const float scale=float(key)/8;
    ggml_backend_tensor_set(b.tensors[0],data.data(),slot*b.tensors[0]->nb[1],b.tensors[0]->nb[1]);
    ggml_backend_tensor_set(b.tensors[1],&scale,slot*b.tensors[1]->nb[1],sizeof(scale));
    std::vector<unsigned char> quant(b.tensors[2]->nb[1]);
    check(ggml_quantize_chunk(GGML_TYPE_Q4_0,data.data(),quant.data(),0,1,width,nullptr)==quant.size(),"Q4 row encoding");
    ggml_backend_tensor_set(b.tensors[2],quant.data(),slot*quant.size(),quant.size());
}
static std::vector<float> compute(ggml_backend_t backend,bank &b,const std::vector<uint64_t>&keys){
    ggml_context_ptr ctx(ggml_init({ggml_tensor_overhead()*24+ggml_graph_overhead(),nullptr,true}));
    check(bool(ctx),"migration graph context");
    std::vector<int32_t> ids;
    for(auto key:keys){
        auto it=std::find(b.keys.begin(),b.keys.end(),key);
        check(it!=b.keys.end(),"missing graph key");ids.push_back(static_cast<int32_t>(it-b.keys.begin()));
    }
    auto *idx=ggml_new_tensor_1d(ctx.get(),GGML_TYPE_I32,ids.size());
    auto *f=ggml_get_rows(ctx.get(),b.tensors[0],idx);
    auto *s=ggml_get_rows(ctx.get(),b.tensors[1],idx);
    auto *result=ggml_mul(ctx.get(),f,ggml_repeat(ctx.get(),s,f));
    auto *graph=ggml_new_graph(ctx.get());
    ggml_build_forward_expand(graph,result);
    ggml_backend_buffer_ptr buf(ggml_backend_alloc_ctx_tensors(ctx.get(),backend));
    check(bool(buf),"migration graph allocation");
    ggml_backend_tensor_set(idx,ids.data(),0,ids.size()*sizeof(int32_t));
    check(ggml_backend_graph_compute(backend,graph)==GGML_STATUS_SUCCESS,"migration graph compute");
    ggml_backend_synchronize(backend);
    std::vector<float> out(ggml_nelements(result));
    ggml_backend_tensor_get(result,out.data(),0,ggml_nbytes(result));
    return out;
}
static void run(ggml_backend_t backend){
    using namespace korgis::ssd;
    auto active=std::make_unique<bank>(backend,4);
    for(size_t i=0;i<4;++i)fill(*active,i,i+1);
    ggml_backend_synchronize(backend);
    const std::vector<uint64_t> selected{3,2,3};
    auto baseline=compute(backend,*active,selected);
    check(baseline.size()==selected.size()*width,"migration graph extent");
    for(size_t i=0;i<baseline.size();++i){
        auto key=selected[i/width];
        float expected=(float(int(key*3+i%width)-16)/32)*(float(key)/8);
        check(std::isfinite(baseline[i]) && std::abs(baseline[i]-expected)<1e-6f,"baseline graph output");
    }
    auto migrate=[&](size_t target,bool fail){
        std::vector<bank_entry> entries;
        for(size_t i=0;i<active->keys.size();++i)if(active->keys[i])
            entries.push_back({active->keys[i],active->keys[i]==2?100u:active->keys[i],i,active->keys[i]==3});
        auto plan=plan_resize(active->keys.size(),target,active->stride(),limit,entries);
        size_t copied=0;
        auto allocate=[&](size_t n,size_t){
            auto shadow=std::make_unique<bank>(backend,n);
            check(ggml_backend_buffer_get_size(active->buffer.get())+ggml_backend_buffer_get_size(shadow->buffer.get())<=limit/2,"actual shadow peak");
            return shadow;
        };
        auto transfer=[&](auto &dst,const bank_move&m,size_t){
            if(fail&&copied++)return false;
            for(size_t i=0;i<active->tensors.size();++i){
                auto data=row(active->tensors[i],m.old_slot);
                ggml_backend_tensor_set(dst->tensors[i],data.data(),m.new_slot*data.size(),data.size());
            }
            dst->keys[m.new_slot]=m.key;
            return true;
        };
        auto fence=[&]() noexcept {ggml_backend_synchronize(backend);};
        auto verify=[&](auto &dst,const resize_plan&p){
            for(const auto&m:p.moves){
                if(dst->keys[m.new_slot]!=m.key)return false;
                for(size_t i=0;i<active->tensors.size();++i)
                    if(row(dst->tensors[i],m.new_slot)!=row(active->tensors[i],m.old_slot))return false;
            }
            return compute(backend,*dst,selected)==baseline;
        };
        auto publish=[&](auto&&dst,const resize_plan&) noexcept {active=std::move(dst);};
        auto *old=active.get();
        bool result=migrate_bank(plan,allocate,transfer,fence,verify,publish);
        check(result!=fail,"migration result");
        if(fail)check(active.get()==old&&active->keys.size()==4,"migration rollback");
        else check(active->keys.size()==target,"migration publication");
        check(compute(backend,*active,selected)==baseline,"rebound graph parity");
    };
    migrate(2,true);
    migrate(2,false);
    migrate(6,false);
    std::printf("GGML_BANK_MIGRATION_PASS backend=%s F32_scale_Q4_0_bytes=exact graph_rebind=exact rollback=verified\n",ggml_backend_name(backend));
}
static void test(){
    ggml_backend_load_all();
    ggml_backend_ptr cpu(ggml_backend_init_by_type(GGML_BACKEND_DEVICE_TYPE_CPU,nullptr));
    check(bool(cpu),"migration CPU backend");
    run(cpu.get());
    auto dev=ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_IGPU);
    if(!dev)dev=ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU);
    if(dev){
        ggml_backend_ptr gpu(ggml_backend_dev_init(dev,nullptr));
        check(bool(gpu),"migration GPU backend");
        run(gpu.get());
    }else std::puts("GGML_BANK_MIGRATION_GPU_SKIP no_device");
}
}
