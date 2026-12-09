// Native bounded speculative staging; one outstanding generation.
// Speculation never publishes cache slots. Exact generation/key match only.
#pragma once
#include <algorithm>
#include <cstdint>
#include <cstddef>
#include <cstring>
#include <future>
#include <stdexcept>
#include <vector>
#include <utility>

namespace korgis::ssd {
struct stage_key {
    uint64_t tensor, expert;
    bool operator==(const stage_key &o)const noexcept{return tensor==o.tensor&&expert==o.expert;}
};
struct stage_request {stage_key key; size_t bytes;};
class predictive_staging {
    struct entry{stage_key key;size_t offset,bytes;bool consumed;};
    std::vector<uint8_t> data_;
    std::vector<entry> entries_;
    std::future<bool> pending_;
    uint64_t generation_=0;
    bool ready_=false;
    size_t issued_=0,used_=0,wasted_=0;
public:
    explicit predictive_staging(size_t capacity):data_(checked(capacity)){}
    predictive_staging(const predictive_staging&)=delete;
    predictive_staging&operator=(const predictive_staging&)=delete;
    ~predictive_staging(){if(pending_.valid())pending_.wait();}
    static size_t checked(size_t n){if(!n||n>64ull*1024*1024)throw std::invalid_argument("staging bound");return n;}
    template<class Read>
    void submit(uint64_t generation,const std::vector<stage_request>&requests,Read read){
        if(pending_.valid()||ready_||!entries_.empty()||generation<=generation_||requests.empty()||requests.size()>64)
            throw std::logic_error("staging generation busy or invalid");
        std::vector<entry> plan;size_t offset=0;
        for(auto &r:requests){
            if(!r.bytes||r.bytes>data_.size()-offset||std::any_of(plan.begin(),plan.end(),[&](auto&e){return e.key==r.key;}))
                throw std::invalid_argument("invalid staging plan");
            plan.push_back({r.key,offset,r.bytes,false});offset+=r.bytes;
        }
        entries_=std::move(plan);generation_=generation;
        try{
            pending_=std::async(std::launch::async,[this,read=std::move(read)]() mutable{
                for(auto&e:entries_)if(!read(e.key,data_.data()+e.offset,e.bytes))return false;
                return true;});
        }catch(...){entries_.clear();throw;}
        issued_+=offset;
    }
    // Must be joined before any consumption; no worker touches cache maps.
    bool join(){
        if(!pending_.valid())return ready_;
        try{ready_=pending_.get();}catch(...){discard();throw;}
        if(!ready_)discard();
        return ready_;
    }
    bool consume(uint64_t generation,stage_key key,void*dst,size_t bytes){
        if(!ready_||generation!=generation_||!dst)return false;
        for(auto &e:entries_)if(e.key==key&&!e.consumed&&e.bytes==bytes){
            std::memcpy(dst,data_.data()+e.offset,bytes);e.consumed=true;used_+=bytes;return true;}
        return false;
    }
    void discard(){
        if(pending_.valid())pending_.wait();
        if(pending_.valid()){try{(void)pending_.get();}catch(...){}}
        for(auto&e:entries_)if(!e.consumed)wasted_+=e.bytes;
        entries_.clear();ready_=false;
    }
    size_t issued()const noexcept{return issued_;}
    size_t used()const noexcept{return used_;}
    size_t wasted()const noexcept{return wasted_;}
};
}
