// Bounded synthetic Metal probe: POSIX pread directly into shared MTLBuffer.
// No model, no runtime allocation or zero-copy claim for llama.cpp.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <vector>
#include <fcntl.h>
#include <unistd.h>

static void require(bool ok, const char *why) { if (!ok) throw std::runtime_error(why); }
using clock_type=std::chrono::steady_clock;
static uint64_t us(clock_type::time_point t) {
    return std::chrono::duration_cast<std::chrono::microseconds>(clock_type::now()-t).count();
}
static void read_exact(int fd, void *ptr, size_t bytes) {
    size_t done=0;
    while(done<bytes) {
        const auto n=pread(fd,static_cast<uint8_t*>(ptr)+done,bytes-done,static_cast<off_t>(done));
        if(n<0 && errno==EINTR) continue;
        require(n>0,"pread failed or short");
        done+=static_cast<size_t>(n);
    }
}
struct fixture {
    int fd=-1;
    fixture() {
        char path[]="/tmp/qwen-metal-transfer.XXXXXX";
        fd=mkstemp(path);
        require(fd>=0,"fixture open");
        if(unlink(path)!=0){close(fd);fd=-1;throw std::runtime_error("fixture unlink");}
    }
    ~fixture(){if(fd>=0)close(fd);}
};
int main(int argc,char **argv) {
    @autoreleasepool {
        try {
            require(argc==1 || (argc==2 && !strcmp(argv[1],"--allow-no-metal")),"invalid arguments");
            id<MTLDevice> device=MTLCreateSystemDefaultDevice();
            if(!device || !device.hasUnifiedMemory) {
                if(argc==2){puts("METAL_TRANSFER_UNAVAILABLE: no unified Metal device");return 0;}
                throw std::runtime_error("unified Metal device required");
            }
            NSError *error=nil;
            NSString *source=@"#include <metal_stdlib>\nusing namespace metal;\nkernel void verify_bytes(device const uint *x [[buffer(0)]],device uint *out [[buffer(1)]],uint i [[thread_position_in_grid]]) {out[i]=x[i]^0xa5a5a5a5u;}";
            id<MTLLibrary> library=[device newLibraryWithSource:source options:nil error:&error];
            require(library!=nil,"Metal shader compile");
            id<MTLFunction> fn=[library newFunctionWithName:@"verify_bytes"];
            require(fn!=nil,"Metal function");
            id<MTLComputePipelineState> pipeline=[device newComputePipelineStateWithFunction:fn error:&error];
            require(pipeline!=nil,"Metal pipeline");
            id<MTLCommandQueue> queue=[device newCommandQueue];
            require(queue!=nil,"Metal command queue");
            for(size_t bytes:{size_t(1024*1024),size_t(8*1024*1024)}) {
                fixture file;
                std::vector<uint32_t> expected(bytes/4),staging(bytes/4);
                for(size_t i=0;i<expected.size();++i)expected[i]=uint32_t(i*2654435761u);
                require(pwrite(file.fd,expected.data(),bytes,0)==static_cast<ssize_t>(bytes),"fixture write");
                id<MTLBuffer> input=[device newBufferWithLength:bytes options:MTLResourceStorageModeShared];
                id<MTLBuffer> output=[device newBufferWithLength:bytes options:MTLResourceStorageModeShared];
                require(input && output && input.storageMode==MTLStorageModeShared && output.storageMode==MTLStorageModeShared && input.contents && output.contents,"shared buffer allocation");
                for(unsigned rep=0;rep<4;++rep) {
                    for(unsigned order=0;order<2;++order) {
                        const bool direct=(rep+order)%2==0;
                        // Previous GPU work has completed before CPU touches input.
                        auto start=clock_type::now();
                        read_exact(file.fd,direct?input.contents:staging.data(),bytes);
                        const auto read_us=us(start);
                        start=clock_type::now();
                        if(!direct)memcpy(input.contents,staging.data(),bytes);
                        const auto copy_us=direct?0:us(start);
                        start=clock_type::now();
                        id<MTLCommandBuffer> command=[queue commandBuffer];
                        id<MTLComputeCommandEncoder> encoder=[command computeCommandEncoder];
                        require(command && encoder,"Metal command allocation");
                        [encoder setComputePipelineState:pipeline];
                        [encoder setBuffer:input offset:0 atIndex:0];
                        [encoder setBuffer:output offset:0 atIndex:1];
                        const NSUInteger width=std::min<NSUInteger>(pipeline.maxTotalThreadsPerThreadgroup,256);
                        [encoder dispatchThreads:MTLSizeMake(expected.size(),1,1) threadsPerThreadgroup:MTLSizeMake(width,1,1)];
                        [encoder endEncoding];
                        [command commit];
                        [command waitUntilCompleted];
                        const auto gpu_us=us(start);
                        require(command.status==MTLCommandBufferStatusCompleted,"GPU command failed");
                        auto *actual=static_cast<const uint32_t *>(output.contents);
                        for(size_t i=0;i<expected.size();++i)require(actual[i]==(expected[i]^0xa5a5a5a5u),"GPU data mismatch");
                        printf("{\"bytes\":%zu,\"rep\":%u,\"mode\":\"%s\",\"read_us\":%llu,\"explicit_copy_us\":%llu,\"gpu_wall_us\":%llu,\"exact_gpu_output\":true}\n",bytes,rep,direct?"direct":"staged",(unsigned long long)read_us,(unsigned long long)copy_us,(unsigned long long)gpu_us);
                    }
                }
            }
            puts("METAL_TRANSFER_PROBE_PASS");
            return 0;
        }catch(const std::exception &e){fprintf(stderr,"METAL_TRANSFER_PROBE_FAIL: %s\n",e.what());return 1;}
    }
}
