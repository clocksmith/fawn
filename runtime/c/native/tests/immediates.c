/* SPDX-License-Identifier: MIT */
#include "consumer.h"
/* Each member read whole, by lane and by column at an offset known to the
 * compiler, then vector lanes and matrix columns at a computed index. */
static void typed_reads(state *s)
{
    WGPUComputePipeline compute=pipeline(s,
        "requires immediate_address_space;"
        "struct P {scale:f32,count:u32,pair:vec2i,color:vec3f,tail:f32,m:mat2x2f} var<immediate> p:P;"
        "@group(0)@binding(0)var<storage,read_write> out:array<u32,24>;"
        "@compute @workgroup_size(2) fn main(@builtin(local_invocation_index) i:u32){"
        "if (i==0u) {out[0]=bitcast<u32>(p.scale);out[1]=p.count;"
        "let pair=bitcast<vec2u>(p.pair);out[2]=pair.x;out[3]=pair.y;"
        "let color=bitcast<vec3u>(p.color);out[4]=color.x;out[5]=color.y;out[6]=color.z;"
        "out[7]=bitcast<u32>(p.tail);"
        "let first=bitcast<vec2u>(p.m[0]);out[8]=first.x;out[9]=first.y;"
        "out[10]=bitcast<u32>(p.m[1].x);out[11]=bitcast<u32>(p.m[1][1]);}"
        "out[12u+i]=bitcast<u32>(p.color[i+1u]);out[14u+i]=u32(p.pair[i]);"
        "let column=bitcast<vec2u>(p.m[i]);out[16u+2u*i]=column.x;out[17u+2u*i]=column.y;"
        "let whole=p.m;out[20u+i]=bitcast<u32>(whole[i][1]);}");
    WGPUBuffer output=buffer(s,96,WGPUBufferUsage_Storage|WGPUBufferUsage_CopySrc);
    WGPUBindGroupEntry entry={.binding=0,.buffer=output,.size=96};
    WGPUBindGroup bindings=group(s,compute,&entry,1);
    WGPUBuffer readback=buffer(s,96,WGPUBufferUsage_CopyDst|WGPUBufferUsage_MapRead);
    WGPUCommandEncoder encoder=wgpuDeviceCreateCommandEncoder(s->device,NULL);
    WGPUComputePassEncoder pass=wgpuCommandEncoderBeginComputePass(encoder,NULL);
    wgpuComputePassEncoderSetPipeline(pass,compute);wgpuComputePassEncoderSetBindGroup(pass,0,bindings,0,NULL);
    /* Positive normal floats, so no step may change their bits. */
    uint32_t words[12];
    for (uint32_t i=0;i<12;++i) words[i]=0x40000001u+i*0x00010203u;
    wgpuComputePassEncoderSetImmediates(pass,0,words,sizeof(words));
    wgpuComputePassEncoderDispatchWorkgroups(pass,1,1,1);
    wgpuComputePassEncoderEnd(pass);wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,output,0,readback,0,96);
    wgpuBindGroupRelease(bindings);wgpuComputePipelineRelease(compute);wgpuBufferRelease(output);
    submit(s,encoder);work_done(s);
    const uint32_t *actual=map(s,readback,96);
    static const uint32_t from[22]={0,1,2,3,4,5,6,7,8,9,10,11, 5,6, 2,3, 8,9,10,11, 9,11};
    for (uint32_t i=0;i<22;++i) {
        if (actual[i]!=words[from[i]]) fprintf(stderr,"out[%u] is %08x, not word %u, %08x\n",i,actual[i],from[i],words[from[i]]);
        assert(actual[i]==words[from[i]]);
    }
    assert(actual[22]==0 && actual[23]==0);
    wgpuBufferUnmap(readback);wgpuBufferRelease(readback);
    printf("PASS immediate typed reads at known and computed offsets %s\n",adapter_class_scope());
}
int main(void)
{
    state s={0}; consumer_init(&s);
    typed_reads(&s);
    WGPUComputePipeline compute=pipeline(&s,
        "requires immediate_address_space; struct P {index:u32,value:u32} var<immediate> p:P;"
        "@group(0)@binding(0)var<storage,read_write> out:array<u32>;"
        "@compute @workgroup_size(1) fn main(){out[p.index]=p.value;}");
    WGPUBuffer output=buffer(&s,16,WGPUBufferUsage_Storage|WGPUBufferUsage_CopySrc);
    WGPUBindGroupEntry entry={.binding=0,.buffer=output,.size=16};
    WGPUBindGroup bindings=group(&s,compute,&entry,1);
    WGPUBuffer readback=buffer(&s,16,WGPUBufferUsage_CopyDst|WGPUBufferUsage_MapRead);
    WGPUCommandEncoder encoder=wgpuDeviceCreateCommandEncoder(s.device,NULL);
    WGPUComputePassEncoder pass=wgpuCommandEncoderBeginComputePass(encoder,NULL);
    wgpuComputePassEncoderSetPipeline(pass,compute);wgpuComputePassEncoderSetBindGroup(pass,0,bindings,0,NULL);
    uint32_t words[2]={0,123};
    wgpuComputePassEncoderSetImmediates(pass,0,words,sizeof(words));
    wgpuComputePassEncoderDispatchWorkgroups(pass,1,1,1);
    words[0]=1;words[1]=456;
    wgpuComputePassEncoderSetImmediates(pass,0,words,sizeof(words));
    wgpuComputePassEncoderDispatchWorkgroups(pass,1,1,1);
    words[0]=99;words[1]=99; /* Recording must not borrow caller bytes. */
    wgpuComputePassEncoderEnd(pass);wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,output,0,readback,0,16);
    wgpuBindGroupRelease(bindings);wgpuComputePipelineRelease(compute);wgpuBufferRelease(output);
    submit(&s,encoder);work_done(&s);
    const uint32_t *actual=map(&s,readback,16);
    assert(actual[0]==123 && actual[1]==456 && actual[2]==0 && actual[3]==0);
    wgpuBufferUnmap(readback);wgpuBufferRelease(readback);consumer_finish(&s);
    printf("PASS immediate compute two immutable snapshots, auto layout, exact GPU readback and early releases %s\n", adapter_class_scope());
}
