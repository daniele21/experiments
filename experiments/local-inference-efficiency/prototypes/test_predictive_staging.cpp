#include "predictive_staging.h"
#include <array>
#include <cassert>
#include <cstring>
using namespace korgis::ssd;
int main(){
    predictive_staging s(16);
    auto read=[](stage_key k,void*dst,size_t n){memset(dst,int(k.expert),n);return true;};
    s.submit(1,{{{1,2},4},{{2,3},8}},read);
    std::array<unsigned char,8> out{};
    assert(!s.consume(1,{1,2},out.data(),4));assert(s.join());
    assert(!s.consume(2,{1,2},out.data(),4));assert(!s.consume(1,{9,2},out.data(),4));
    assert(!s.consume(1,{1,2},out.data(),8));assert(s.consume(1,{1,2},out.data(),4));assert(out[0]==2);
    assert(!s.consume(1,{1,2},out.data(),4));s.discard();
    assert(s.issued()==12&&s.used()==4&&s.wasted()==8);
    s.submit(2,{{{1,8},4}},[](stage_key,void*,size_t){return false;});
    assert(!s.join());assert(!s.consume(2,{1,8},out.data(),4));
    assert(s.issued()==16&&s.used()==4&&s.wasted()==12);
    try{s.submit(3,{{{1,2},17}},read);assert(false);}catch(const std::invalid_argument&){}
    s.submit(3,{{{2,4},8}},read);s.discard();assert(s.issued()==24&&s.wasted()==20);
}
