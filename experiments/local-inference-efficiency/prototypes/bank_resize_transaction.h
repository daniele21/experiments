// Native transactional bank migration contract, isolated from GGML.
// A plan never mutates the active bank. Publication is a no-throw swap
// after all transfers/fences and verification, or active data stays intact.
#pragma once
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <type_traits>
#include <utility>
#include <vector>

namespace korgis::ssd {
struct bank_entry { uint64_t key, last_use; size_t slot; bool pinned; };
struct bank_move { uint64_t key; size_t old_slot, new_slot; };
struct resize_plan {
    size_t old_slots, new_slots, stride, peak_bytes;
    std::vector<bank_move> moves;
    std::vector<uint64_t> evicted;
};

inline resize_plan plan_resize(size_t old_slots,size_t new_slots,size_t stride,size_t peak_cap,
                               std::vector<bank_entry> entries) {
    constexpr size_t max_slots=65536;
    if(!old_slots||!new_slots||old_slots>max_slots||new_slots>max_slots||!stride||entries.size()>old_slots ||
        old_slots+new_slots>peak_cap/stride)throw std::invalid_argument("resize peak capacity");
    std::vector<uint64_t> keys; std::vector<bool> used(old_slots);
    for(const auto &e:entries){
        if(e.slot>=old_slots||used[e.slot])throw std::invalid_argument("duplicate/invalid slot");
        used[e.slot]=true;keys.push_back(e.key);
    }
    std::sort(keys.begin(),keys.end());
    if(std::adjacent_find(keys.begin(),keys.end())!=keys.end())throw std::invalid_argument("duplicate key");
    auto pinned=std::count_if(entries.begin(),entries.end(),[](auto &e){return e.pinned;});
    if(static_cast<size_t>(pinned)>new_slots)throw std::invalid_argument("pinned entries exceed target");
    std::sort(entries.begin(),entries.end(),[](const auto &a,const auto &b){
        if(a.pinned!=b.pinned)return a.pinned;
        if(a.last_use!=b.last_use)return a.last_use>b.last_use;
        return a.key<b.key;
    });
    resize_plan plan{old_slots,new_slots,stride,(old_slots+new_slots)*stride,{},{}};
    for(size_t i=0;i<entries.size();++i){
        if(i<new_slots)plan.moves.push_back({entries[i].key,entries[i].slot,i});
        else plan.evicted.push_back(entries[i].key);
    }
    return plan;
}

// Caller must hold a real exclusive quiescent context token before using
// this contract. The callbacks own graph invalidation/rebinding, metadata,
// scales, and actual allocator admission; this prototype does none of those.
template<class Allocate,class Transfer,class Fence,class Verify,class Publish>
bool migrate_bank(const resize_plan &plan,Allocate alloc,Transfer transfer,Fence fence,Verify verify,Publish publish){
    static_assert(std::is_nothrow_invocable_v<Fence &>,"fence must not throw");
    using Shadow=decltype(alloc(plan.new_slots,plan.stride));
    static_assert(std::is_nothrow_invocable_v<Publish &,Shadow &&,const resize_plan &>,"publication must not throw");
    auto shadow=alloc(plan.new_slots,plan.stride);
    if(!shadow)return false;
    bool started=false;
    try{
        for(auto &m:plan.moves){
            started=true;
            if(!transfer(shadow,m,plan.stride)){fence();return false;}
        }
        if(started)fence();
        started=false;
        if(!verify(shadow,plan))return false;
        publish(std::move(shadow),plan);
        return true;
    }catch(...){if(started)fence();throw;}
}
}
