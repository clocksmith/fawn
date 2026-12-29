/* SPDX-License-Identifier: MIT */
#include "mock_native.h"
#include <math.h>
#include <stdio.h>

static doe_dx_texture *texture(doe_dx_context *context,uint32_t usage)
{
    doe_dx_texture *result = NULL;
    const doe_dx_texture_desc desc = {1,1,DOE_DX_R32_UINT,usage|DOE_DX_TEXTURE_COPY_DST};
    assert(doe_dx_texture_create(context,&desc,&result,NULL) == DOE_DX_OK);
    return result;
}
static void disjoint_storage_views(void)
{
    mock_reset(); doe_dx_context *context=NULL;
    assert(doe_dx_context_create(NULL,&context,NULL)==DOE_DX_OK);
    doe_dx_texture_shape shape={.image={4,4,DOE_DX_RGBA8_UNORM,DOE_DX_TEXTURE_SAMPLED|DOE_DX_TEXTURE_STORAGE},
        .dimension=2,.depth_or_layers=2,.mip_levels=2,.samples=1};
    doe_dx_texture *texture=NULL;
    assert(doe_dx_texture_create_shape(context,&shape,&texture,NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_texture_binding_layout images[2]={{.format=DOE_DX_RGBA8_UNORM,.access=DOE_DX_READ_ONLY},
        {.shader_register=1,.format=DOE_DX_RGBA8_UNORM,.access=DOE_DX_READ_WRITE}};
    doe_dx_texture_contract contracts[2]={{.sample_class=DOE_DX_SAMPLE_FLOAT,.dimension=2},
        {.sample_class=DOE_DX_SAMPLE_EXACT,.storage=true,.dimension=2}};
    doe_dx_dynamic_pipeline_desc desc={.resources={.buffers={&code,1,NULL,0},.textures=images,.texture_count=2},
        .texture_contracts=contracts};
    doe_dx_pipeline *pipeline=NULL;
    assert(doe_dx_pipeline_create_dynamic(context,&desc,&pipeline,NULL)==DOE_DX_OK);
    doe_dx_commands *commands=NULL; assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_initialize_texture(commands,texture,NULL)==DOE_DX_OK);
    doe_dx_texture *textures[2]={texture,texture};
    doe_dx_texture_view_desc views[2]={{.format=DOE_DX_RGBA8_UNORM,.dimension=2,.mip_count=1,.layer_count=1},
        {.format=DOE_DX_RGBA8_UNORM,.dimension=2,.mip_count=1,.layer_count=1,.base_layer=1}};
    doe_dx_dynamic_resources values={.resources={.textures=textures,.texture_count=2},.texture_views=views};
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_OK && commands->texture_count==1);
    views[0].swizzle[0]=DOE_DX_SWIZZLE_B;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_OK);
    views[1].swizzle[0]=DOE_DX_SWIZZLE_B;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_INVALID_ARGUMENT);
    views[1].swizzle[0]=DOE_DX_SWIZZLE_IDENTITY;
    views[1].base_layer=0;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_UNSUPPORTED);
    views[1].base_mip=1;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_OK);
    doe_dx_texture_release(texture); doe_dx_pipeline_release(pipeline); doe_dx_commands_release(commands);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK); mock_reset();
}
/* A depth or combined-depth aspect binds to a float-class (texture_2d<f32>) handle,
 * as WebGPU's unfilterable-float layout admits; integer classes and the stencil
 * aspect do not. */
static void depth_float_class(void)
{
    mock_reset(); doe_dx_context *context=NULL;
    assert(doe_dx_context_create(NULL,&context,NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_texture_binding_layout image={.format=DOE_DX_R32_FLOAT,.access=DOE_DX_READ_ONLY};
    doe_dx_texture_contract contract={.sample_class=DOE_DX_SAMPLE_FLOAT,.dimension=2};
    doe_dx_dynamic_pipeline_desc desc={.resources={.buffers={&code,1,NULL,0},.textures=&image,.texture_count=1},
        .texture_contracts=&contract};
    doe_dx_pipeline *floats=NULL,*uints=NULL;
    assert(doe_dx_pipeline_create_dynamic(context,&desc,&floats,NULL)==DOE_DX_OK);
    contract.sample_class=DOE_DX_SAMPLE_UINT;
    assert(doe_dx_pipeline_create_dynamic(context,&desc,&uints,NULL)==DOE_DX_OK);
    const doe_dx_format formats[2]={DOE_DX_D32_FLOAT,DOE_DX_D24_UNORM_S8_UINT};
    for (size_t i=0;i<2;++i) {
        doe_dx_texture_shape shape={.image={4,4,formats[i],DOE_DX_TEXTURE_SAMPLED|DOE_DX_TEXTURE_DEPTH_ATTACHMENT},
            .dimension=2,.depth_or_layers=1,.mip_levels=1,.samples=1};
        doe_dx_texture *depth=NULL;
        assert(doe_dx_texture_create_shape(context,&shape,&depth,NULL)==DOE_DX_OK);
        doe_dx_commands *commands=NULL; assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
        assert(doe_dx_commands_initialize_texture(commands,depth,NULL)==DOE_DX_OK);
        doe_dx_texture_view_desc view={.format=formats[i],.dimension=2,.mip_count=1,.layer_count=1,.aspect=1};
        doe_dx_dynamic_resources values={.resources={.textures=&depth,.texture_count=1},.texture_views=&view};
        assert(doe_dx_commands_dispatch_dynamic(commands,floats,&values,1,1,1,NULL)==DOE_DX_OK);
        assert(doe_dx_commands_dispatch_dynamic(commands,uints,&values,1,1,1,NULL)==DOE_DX_INVALID_ARGUMENT);
        if (i) {
            view.aspect=2;
            assert(doe_dx_commands_dispatch_dynamic(commands,floats,&values,1,1,1,NULL)==DOE_DX_INVALID_ARGUMENT);
            assert(doe_dx_commands_dispatch_dynamic(commands,uints,&values,1,1,1,NULL)==DOE_DX_OK);
        }
        doe_dx_commands_release(commands); doe_dx_texture_release(depth);
    }
    doe_dx_pipeline_release(floats); doe_dx_pipeline_release(uints);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK); mock_reset();
}
/* A refused operation leaves a shared texture and its command as they were. */
static void untouched(const doe_dx_commands *commands,const doe_dx_texture *texture,size_t buffers)
{
    assert(!commands->texture_count && !commands->buffer_count && !commands->pipeline_count && !commands->fills);
    assert(!texture->owner && !texture->initialized && texture->references==1);
    assert(!mock.zero_fills && mock.buffers==buffers);
}
/* Reading unknown contents is refused, except in a shared texture: its owner may
 * hand them over, so the reading command zeroes them first, once. */
static void shared_unknown_contents(void)
{
    mock_reset(); doe_dx_context *context=NULL;
    assert(doe_dx_context_create(NULL,&context,NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_texture_binding_layout image={.format=DOE_DX_RGBA8_UNORM,.access=DOE_DX_READ_ONLY};
    doe_dx_texture_contract contract={.sample_class=DOE_DX_SAMPLE_FLOAT,.dimension=2};
    doe_dx_dynamic_pipeline_desc desc={.resources={.buffers={&code,1,NULL,0},.textures=&image,.texture_count=1},
        .texture_contracts=&contract};
    doe_dx_pipeline *pipeline=NULL;
    assert(doe_dx_pipeline_create_dynamic(context,&desc,&pipeline,NULL)==DOE_DX_OK);
    const doe_dx_texture_desc shape={4,4,DOE_DX_RGBA8_UNORM,DOE_DX_TEXTURE_SAMPLED};
    doe_dx_texture *texture=NULL;
    assert(doe_dx_texture_create(context,&shape,&texture,NULL)==DOE_DX_OK);
    doe_dx_commands *commands=NULL; assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    doe_dx_dynamic_resources values={.resources={.textures=&texture,.texture_count=1}};
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_UNINITIALIZED);
    untouched(commands,texture,0);
    texture->shared=texture->shared_active=true;
    mock.zero_bytes=64;
    /* Refused while validating, allocating the fill, preparing it, and in the native dispatch. */
    const doe_dx_texture_view_desc missing={.format=DOE_DX_RGBA8_UNORM,.dimension=2,.base_mip=1,.mip_count=1,.layer_count=1};
    values.texture_views=&missing;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)!=DOE_DX_OK);
    untouched(commands,texture,0);
    values.texture_views=NULL;
    mock.failure=MOCK_BUFFER;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_NATIVE_FAILURE);
    untouched(commands,texture,0);
    mock.failure=MOCK_DRAW;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_NATIVE_FAILURE);
    untouched(commands,texture,0);
    mock.failure=MOCK_DISPATCH;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_NATIVE_FAILURE);
    untouched(commands,texture,0);
    mock.failure=MOCK_NONE;
    for (unsigned i=0;i<2;++i)
        assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL)==DOE_DX_OK);
    assert(commands->texture_count==1 && commands->textures[0].initialized && !texture->initialized);
    assert(mock.zero_fills==1 && commands->buffer_count==1 && mock.buffers==1);
    doe_dx_commands_release(commands);
    assert(!texture->initialized && !mock.buffers); /* Never submitted, so still unknown. */
    doe_dx_texture_release(texture); doe_dx_pipeline_release(pipeline);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK); mock_reset();
}
/* Every copy that needs a shared texture's unknown contents, valid or refused late. */
enum { READ, READ_REGION, READ_SUBRESOURCE, WRITE_REGION, WRITE_SUBRESOURCE, COPY, BLIT_FROM, BLIT_TO,
    BLIT_SUBRESOURCE, MOVE, COPIES };
static doe_dx_status copy(unsigned kind,doe_dx_commands *commands,doe_dx_texture *shared,doe_dx_texture *other,
    doe_dx_texture *small,doe_dx_buffer *upload,doe_dx_buffer *readback,bool bad)
{
    const doe_dx_texture_layout layout={.offset=bad ? 1u : 0u}; /* Misaligned. */
    const doe_dx_texture_region all={0,0,4,4},part={0,0,2,2},past={3,3,2,2};
    const doe_dx_texture_region_ex from={.rect=part},to={.rect={bad ? 1u : 2u,bad ? 1u : 2u,2,2}};
    switch (kind) {
    case READ: return doe_dx_commands_read_texture(commands,shared,readback,layout,NULL);
    case READ_REGION: return doe_dx_commands_texture_region(commands,readback,layout,shared,all,false,NULL);
    case READ_SUBRESOURCE: return doe_dx_commands_texture_region_ex(commands,readback,layout,shared,
        (doe_dx_texture_region_ex){.rect=all},false,NULL);
    case WRITE_REGION: return doe_dx_commands_texture_region(commands,upload,layout,shared,part,true,NULL);
    case WRITE_SUBRESOURCE: return doe_dx_commands_texture_region_ex(commands,upload,layout,shared,from,true,NULL);
    case COPY: return doe_dx_commands_copy_texture(commands,shared,bad ? small : other,NULL);
    case BLIT_FROM: return doe_dx_commands_blit_texture(commands,shared,bad ? past : part,other,0,0,NULL);
    case BLIT_TO: return doe_dx_commands_blit_texture(commands,other,part,shared,bad ? 3 : 0,0,NULL);
    case BLIT_SUBRESOURCE: return doe_dx_commands_blit_texture_ex(commands,shared,from,other,
        bad ? (doe_dx_texture_region_ex){.rect=past} : to,NULL);
    default: return doe_dx_commands_blit_texture_ex(commands,shared,from,shared,to,NULL); /* Overlaps when bad. */
    }
}
static void shared_unknown_copies(void)
{
    mock_reset(); doe_dx_context *context=NULL;
    assert(doe_dx_context_create(NULL,&context,NULL)==DOE_DX_OK);
    const uint32_t usage=DOE_DX_TEXTURE_COPY_SRC|DOE_DX_TEXTURE_COPY_DST;
    doe_dx_texture *shared=NULL,*other=NULL,*small=NULL;
    assert(doe_dx_texture_create(context,&(doe_dx_texture_desc){4,4,DOE_DX_RGBA8_UNORM,usage},&shared,NULL)==DOE_DX_OK);
    assert(doe_dx_texture_create(context,&(doe_dx_texture_desc){4,4,DOE_DX_RGBA8_UNORM,usage},&other,NULL)==DOE_DX_OK);
    assert(doe_dx_texture_create(context,&(doe_dx_texture_desc){2,2,DOE_DX_RGBA8_UNORM,usage},&small,NULL)==DOE_DX_OK);
    doe_dx_texture_footprint footprint;
    assert(doe_dx_texture_copy_footprint(shared,(doe_dx_texture_layout){0},&footprint)==DOE_DX_OK);
    doe_dx_buffer *upload=NULL,*readback=NULL;
    assert(doe_dx_buffer_create(context,footprint.span,DOE_DX_UPLOAD,&upload,NULL)==DOE_DX_OK);
    assert(doe_dx_buffer_create_readback_zeroed(context,footprint.span,&readback,NULL)==DOE_DX_OK);
    shared->shared=shared->shared_active=true;
    other->initialized=true;
    mock.zero_bytes=64;
    for (unsigned kind=0;kind<COPIES;++kind) {
        doe_dx_commands *commands=NULL; assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
        mock.zero_fills=0;
        assert(copy(kind,commands,shared,other,small,upload,readback,true)!=DOE_DX_OK);
        untouched(commands,shared,2);
        mock.failure=MOCK_DRAW; /* The fill's own preparation. */
        assert(copy(kind,commands,shared,other,small,upload,readback,false)==DOE_DX_NATIVE_FAILURE);
        untouched(commands,shared,2);
        mock.failure=MOCK_NONE;
        for (unsigned i=0;i<2;++i) assert(copy(kind,commands,shared,other,small,upload,readback,false)==DOE_DX_OK);
        assert(mock.zero_fills==1 && doe_dx_texture_ready(commands,shared) && !shared->initialized);
        doe_dx_commands_release(commands);
        assert(!shared->owner && !shared->initialized && mock.buffers==2);
    }
    doe_dx_buffer_release(upload); doe_dx_buffer_release(readback);
    doe_dx_texture_release(shared); doe_dx_texture_release(other); doe_dx_texture_release(small);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK); mock_reset();
}
int main(void)
{
    disjoint_storage_views();
    shared_unknown_contents();
    shared_unknown_copies();
    depth_float_class();
    mock_reset();
    doe_dx_context *context = NULL;
    assert(doe_dx_context_create(NULL,&context,NULL) == DOE_DX_OK);
    doe_dx_texture *source = texture(context,DOE_DX_TEXTURE_SAMPLED|DOE_DX_TEXTURE_STORAGE);
    doe_dx_texture *writable = texture(context,DOE_DX_TEXTURE_STORAGE);
    doe_dx_texture *storage_only = texture(context,DOE_DX_TEXTURE_STORAGE);
    doe_dx_buffer *zero = NULL;
    assert(doe_dx_buffer_create(context,4,DOE_DX_UPLOAD,&zero,NULL) == DOE_DX_OK);
    doe_dx_commands *commands = NULL;
    assert(doe_dx_commands_create(context,&commands,NULL) == DOE_DX_OK);
    const unsigned char bytecode = 1;
    doe_dx_texture_binding_layout textures[3] = {
        {0,0,DOE_DX_RGBA8_UNORM,DOE_DX_READ_ONLY, false},
        {1,0,DOE_DX_R32_UINT,DOE_DX_READ_ONLY, false},
        {2,0,DOE_DX_R32_UINT,DOE_DX_READ_WRITE, false}};
    doe_dx_texture_contract contracts[3] = {{.sample_class=DOE_DX_SAMPLE_UINT},
        {.sample_class=DOE_DX_SAMPLE_EXACT,.storage=true},{.sample_class=DOE_DX_SAMPLE_EXACT,.storage=true}};
    doe_dx_sampler_layout sampler_layout = {7,3,false};
    doe_dx_dynamic_pipeline_desc desc = {.resources={.buffers={&bytecode,1,NULL,0},
        .textures=textures,.texture_count=3},.texture_contracts=contracts,.samplers=&sampler_layout,.sampler_count=1};
    doe_dx_pipeline *pipeline = NULL;
    assert(doe_dx_pipeline_create_dynamic(context,&desc,&pipeline,NULL) == DOE_DX_OK);
    assert(mock.dynamic_sampler_count == 1 && mock.dynamic_layouts[0].shader_register == 7);
    contracts[0].sample_class = DOE_DX_SAMPLE_FLOAT;
    sampler_layout.comparison = true; /* Caller mutation cannot change published declarations. */
    doe_dx_sampler_desc sampler = {.min_filter=DOE_DX_LINEAR,.mag_filter=DOE_DX_NEAREST,
        .mip_filter=DOE_DX_LINEAR,.address_u=DOE_DX_REPEAT,.address_v=DOE_DX_MIRROR,
        .address_w=DOE_DX_CLAMP,.min_lod=0.5f,.max_lod=8,.max_anisotropy=1};
    doe_dx_texture *images[3] = {source,source,writable};
    doe_dx_dynamic_resources values = {.resources={NULL,0,images,3},.samplers=&sampler,.sampler_count=1};
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL) == DOE_DX_UNINITIALIZED);
    assert(!commands->texture_count && !commands->pipeline_count && !mock.dispatches);
    assert(doe_dx_commands_upload_texture(commands,zero,(doe_dx_texture_layout){0},source,NULL) == DOE_DX_OK);
    assert(doe_dx_commands_upload_texture(commands,zero,(doe_dx_texture_layout){0},writable,NULL) == DOE_DX_OK);
    assert(doe_dx_commands_upload_texture(commands,zero,(doe_dx_texture_layout){0},storage_only,NULL) == DOE_DX_OK);
    values.sampler_count = 0;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL) == DOE_DX_INVALID_ARGUMENT);
    values.sampler_count = 1;
    sampler.compare = DOE_DX_SAMPLER_LESS;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL) == DOE_DX_INVALID_ARGUMENT);
    sampler.compare = DOE_DX_SAMPLER_NO_COMPARE;
    sampler.max_anisotropy = 2;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL) == DOE_DX_INVALID_ARGUMENT);
    sampler.max_anisotropy = 1;
    sampler.min_lod = NAN;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL) == DOE_DX_INVALID_ARGUMENT);
    sampler.min_lod = 0.5f;
    images[0] = storage_only;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL) == DOE_DX_UNSUPPORTED);
    images[0] = source;
    images[2] = source;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL) == DOE_DX_UNSUPPORTED);
    images[2] = writable;
    mock.failure = MOCK_DISPATCH;
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL) == DOE_DX_NATIVE_FAILURE);
    mock.failure = MOCK_NONE;
    assert(!commands->pipeline_count && pipeline->references == 1 && !mock.dispatches);
    assert(doe_dx_commands_dispatch_dynamic(commands,pipeline,&values,1,1,1,NULL) == DOE_DX_OK);
    assert(commands->texture_count == 3 && mock.texture_count == 3 && mock.dynamic_sampler_count == 1);
    assert(mock.texture_bindings[0] == mock.texture_bindings[1]);
    assert(mock.dynamic_values[0].min_lod == 0.5f && mock.dynamic_values[0].address_v == DOE_DX_MIRROR);
    sampler.min_lod = 2;
    assert(mock.dynamic_values[0].min_lod == 0.5f); /* Borrowed values were copied at record time. */
    doe_dx_dynamic_pipeline_desc read_desc = {.resources={.buffers={&bytecode,1,NULL,0},
        .textures=&textures[1],.texture_count=1},.texture_contracts=&contracts[1]};
    doe_dx_pipeline *read_pipeline = NULL;
    assert(doe_dx_pipeline_create_dynamic(context,&read_desc,&read_pipeline,NULL) == DOE_DX_OK);
    doe_dx_dynamic_resources read_values = {.resources={NULL,0,&storage_only,1}};
    assert(doe_dx_commands_dispatch_dynamic(commands,read_pipeline,&read_values,1,1,1,NULL) == DOE_DX_OK);
    assert(!(storage_only->desc.usage & DOE_DX_TEXTURE_SAMPLED));
    doe_dx_pipeline *untouched = (doe_dx_pipeline *)(uintptr_t)1;
    contracts[0].storage = true;
    assert(doe_dx_pipeline_create_dynamic(context,&desc,&untouched,NULL) == DOE_DX_INVALID_ARGUMENT);
    assert(untouched == (doe_dx_pipeline *)(uintptr_t)1);
    contracts[0] = (doe_dx_texture_contract){.sample_class=DOE_DX_SAMPLE_UINT};
    desc.sampler_count = DOE_DX_MAX_DYNAMIC_SAMPLERS + 1;
    assert(doe_dx_pipeline_create_dynamic(context,&desc,&untouched,NULL) == DOE_DX_RANGE);
    doe_dx_pipeline_release(pipeline);
    doe_dx_pipeline_release(read_pipeline);
    doe_dx_texture_release(source);
    doe_dx_texture_release(writable);
    doe_dx_texture_release(storage_only);
    doe_dx_buffer_release(zero);
    mock.failure = MOCK_SIGNAL;
    assert(doe_dx_commands_submit(commands,NULL) == DOE_DX_COMPLETION_UNKNOWN);
    doe_dx_commands_release(commands);
    assert(mock.textures == 3 && mock.pipelines == 2 && mock.commands == 1);
    mock.failure = MOCK_NONE;
    assert(doe_dx_context_poll(context,0,NULL) == DOE_DX_PENDING);
    mock.completed = 1;
    assert(doe_dx_context_poll(context,0,NULL) == DOE_DX_OK);
    assert(!mock.textures && !mock.pipelines && !mock.commands && !mock.buffers);
    assert(doe_dx_context_destroy(context) == DOE_DX_OK);
    mock_reset();
    puts("PASS D3D12 sampled/storage SRV aliases and immutable runtime sampler values: actual owner preflight/rollback/unknown leases; no SDK/GPU");
}
