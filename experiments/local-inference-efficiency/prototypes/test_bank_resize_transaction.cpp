#include "bank_resize_transaction.h"
#include <cassert>
#include <memory>
#include <cstring>
#include <stdexcept>
using namespace korgis::ssd;
int main(){
    auto plan=plan_resize(4,2,4,24,{{11,10,0,false},{22,20,1,false},{33,1,2,true},{44,2,3,false}});
    assert(plan.peak_bytes==24&&plan.moves.size()==2&&plan.moves[0].key==33&&plan.moves[1].key==22);
    assert(plan.evicted.size()==2);
    auto active=std::make_unique<std::vector<unsigned char>>(16);
    for(size_t i=0;i<16;++i)(*active)[i]=static_cast<unsigned char>(i);
    auto before=*active; int fences=0,publishes=0; bool fail=false;
    auto alloc=[](size_t n,size_t s){return std::make_unique<std::vector<unsigned char>>(n*s);};
    auto copy=[&](auto &dst,const bank_move&m,size_t stride){
        if(fail&&m.new_slot==1)return false;
        std::memcpy(dst->data()+m.new_slot*stride,active->data()+m.old_slot*stride,stride);return true;};
    auto fence=[&]() noexcept{++fences;};
    auto verify=[&](auto&dst,const resize_plan&p){
        for(auto&m:p.moves)if(std::memcmp(dst->data()+m.new_slot*p.stride,active->data()+m.old_slot*p.stride,p.stride))return false;
        return true;};
    auto publish=[&](auto&&dst,const resize_plan&) noexcept {++publishes;active=std::move(dst);};
    fail=true;assert(!migrate_bank(plan,alloc,copy,fence,verify,publish));
    assert(*active==before&&fences==1&&publishes==0);
    fail=false;assert(migrate_bank(plan,alloc,copy,fence,verify,publish));
    assert(active->size()==8&&(*active)[0]==8&&(*active)[4]==4&&fences==2&&publishes==1);
    auto reject=[](auto fn){try{fn();}catch(const std::invalid_argument&){return true;}return false;};
    assert(reject([]{plan_resize(4,2,4,23,{});}));
    assert(reject([]{plan_resize(4,1,4,20,{{1,1,0,true},{2,2,1,true}});}));
    assert(reject([]{plan_resize(4,2,4,24,{{1,1,0,false},{1,2,1,false}});}));
    assert(reject([]{plan_resize(4,2,4,24,{{1,1,0,false},{2,2,0,false}});}));
}
