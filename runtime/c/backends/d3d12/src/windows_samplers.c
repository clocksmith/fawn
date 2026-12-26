/* SPDX-License-Identifier: MIT */
#include "windows_internal.h"
#ifdef _WIN32

static D3D12_FILTER_TYPE filter(doe_dx_filter value)
{
    return value == DOE_DX_LINEAR ? D3D12_FILTER_TYPE_LINEAR : D3D12_FILTER_TYPE_POINT;
}
static D3D12_TEXTURE_ADDRESS_MODE address(doe_dx_address value)
{
    switch (value) {
    case DOE_DX_CLAMP: return D3D12_TEXTURE_ADDRESS_MODE_CLAMP;
    case DOE_DX_REPEAT: return D3D12_TEXTURE_ADDRESS_MODE_WRAP;
    case DOE_DX_MIRROR: return D3D12_TEXTURE_ADDRESS_MODE_MIRROR;
    }
    abort();
}
static D3D12_COMPARISON_FUNC compare(doe_dx_sampler_compare value)
{
    switch (value) {
    case DOE_DX_SAMPLER_NO_COMPARE: return D3D12_COMPARISON_FUNC_ALWAYS;
    case DOE_DX_SAMPLER_NEVER: return D3D12_COMPARISON_FUNC_NEVER;
    case DOE_DX_SAMPLER_LESS: return D3D12_COMPARISON_FUNC_LESS;
    case DOE_DX_SAMPLER_EQUAL: return D3D12_COMPARISON_FUNC_EQUAL;
    case DOE_DX_SAMPLER_LESS_EQUAL: return D3D12_COMPARISON_FUNC_LESS_EQUAL;
    case DOE_DX_SAMPLER_GREATER: return D3D12_COMPARISON_FUNC_GREATER;
    case DOE_DX_SAMPLER_NOT_EQUAL: return D3D12_COMPARISON_FUNC_NOT_EQUAL;
    case DOE_DX_SAMPLER_GREATER_EQUAL: return D3D12_COMPARISON_FUNC_GREATER_EQUAL;
    case DOE_DX_SAMPLER_ALWAYS: return D3D12_COMPARISON_FUNC_ALWAYS;
    }
    abort();
}
void doe_dx_sampler_native(const doe_dx_sampler_desc *sampler,D3D12_SAMPLER_DESC *out)
{
    D3D12_FILTER_REDUCTION_TYPE reduction = sampler->compare == DOE_DX_SAMPLER_NO_COMPARE ?
        D3D12_FILTER_REDUCTION_TYPE_STANDARD : D3D12_FILTER_REDUCTION_TYPE_COMPARISON;
    *out = (D3D12_SAMPLER_DESC){0};
    out->Filter = sampler->max_anisotropy > 1 ? D3D12_ENCODE_ANISOTROPIC_FILTER(reduction) :
        D3D12_ENCODE_BASIC_FILTER(filter(sampler->min_filter),filter(sampler->mag_filter),filter(sampler->mip_filter),reduction);
    out->AddressU = address(sampler->address_u);
    out->AddressV = address(sampler->address_v);
    out->AddressW = address(sampler->address_w);
    out->MinLOD = sampler->min_lod;
    out->MaxLOD = sampler->max_lod;
    out->MaxAnisotropy = sampler->max_anisotropy;
    out->ComparisonFunc = compare(sampler->compare);
}

enum { KEPT_SAMPLER_TABLES = 64 }; /* A chosen bound. */
struct doe_dx_sampler_table {
    struct doe_dx_sampler_table *next;
    ID3D12DescriptorHeap *heap;
    size_t count;
    doe_dx_sampler_desc samplers[DOE_DX_RENDER_SAMPLERS];
};
static bool same_samplers(const struct doe_dx_sampler_table *table,const doe_dx_resource_set *sets,size_t count,
    size_t sampler_count)
{
    if (table->count!=sampler_count) return false;
    const doe_dx_sampler_desc *row=table->samplers;
    for (size_t i=0;i<count;++i) {
        const doe_dx_native_resources *values=sets[i].resources;
        if (values->sampler_count && memcmp(row,values->samplers,values->sampler_count*sizeof(*row))) return false;
        row+=values->sampler_count;
    }
    return true;
}
static void drop_table(struct doe_dx_sampler_table *table)
{
    ID3D12DescriptorHeap_Release(table->heap);
    free(table);
}
doe_dx_status doe_dx_sampler_table(doe_dx_native_context *context,const doe_dx_resource_set *sets,size_t count,
    size_t sampler_count,ID3D12DescriptorHeap **out,doe_dx_error *error)
{
    if (sampler_count>DOE_DX_RENDER_SAMPLERS) return doe_dx_fail(DOE_DX_RANGE,0,"descriptors.samplers",error);
    size_t kept=0;
    struct doe_dx_sampler_table **link=&context->sampler_tables;
    for (;*link;link=&(*link)->next) {
        if (same_samplers(*link,sets,count,sampler_count)) {
            *out=(*link)->heap;
            ID3D12DescriptorHeap_AddRef(*out);
            return DOE_DX_OK;
        }
        if (++kept==KEPT_SAMPLER_TABLES) break;
    }
    struct doe_dx_sampler_table *table=calloc(1,sizeof(*table));
    if (!table) return doe_dx_fail(DOE_DX_OUT_OF_MEMORY,0,"descriptors.samplers",error);
    D3D12_DESCRIPTOR_HEAP_DESC description={0};
    description.Type=D3D12_DESCRIPTOR_HEAP_TYPE_SAMPLER;
    description.Flags=D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE;
    description.NumDescriptors=(UINT)sampler_count;
    HRESULT result=ID3D12Device_CreateDescriptorHeap(context->device,&description,
        &IID_ID3D12DescriptorHeap,(void **)&table->heap);
    if (FAILED(result)) {
        free(table);
        return doe_dx_hresult(result,"ID3D12Device.CreateDescriptorHeap.samplers",error);
    }
    if (*link) { drop_table(*link); *link=NULL; } /* The oldest; a use in flight has its own reference. */
    D3D12_CPU_DESCRIPTOR_HANDLE handle;
    table->heap->lpVtbl->GetCPUDescriptorHandleForHeapStart(table->heap,&handle);
    const UINT stride=ID3D12Device_GetDescriptorHandleIncrementSize(context->device,D3D12_DESCRIPTOR_HEAP_TYPE_SAMPLER);
    for (size_t i=0;i<count;++i) for (size_t j=0;j<sets[i].resources->sampler_count;++j,handle.ptr+=stride) {
        D3D12_SAMPLER_DESC sampler;
        table->samplers[table->count]=sets[i].resources->samplers[j];
        doe_dx_sampler_native(&table->samplers[table->count++],&sampler);
        ID3D12Device_CreateSampler(context->device,&sampler,handle);
    }
    table->next=context->sampler_tables;
    context->sampler_tables=table;
    *out=table->heap;
    ID3D12DescriptorHeap_AddRef(*out);
    return DOE_DX_OK;
}
void doe_dx_sampler_tables_close(doe_dx_native_context *context)
{
    for (struct doe_dx_sampler_table *table=context->sampler_tables,*next;table;table=next) {
        next=table->next;
        drop_table(table);
    }
    context->sampler_tables=NULL;
}

void doe_dx_release_descriptors(doe_dx_descriptor_use *use)
{
    if (!use) return;
    if (use->ring) doe_dx_descriptor_ring_free(use);
    else if (use->heap) ID3D12DescriptorHeap_Release(use->heap);
    if (use->sampler_heap) ID3D12DescriptorHeap_Release(use->sampler_heap);
    free(use);
}

void doe_dx_bind_descriptors(doe_dx_native_commands *commands,doe_dx_native_pipeline *pipeline,
    doe_dx_descriptor_use *use,bool graphics)
{
    ID3D12DescriptorHeap *heaps[2];
    UINT count = 0;
    if (use->heap) heaps[count++] = use->heap;
    if (use->sampler_heap) heaps[count++] = use->sampler_heap;
    doe_dx_bind_heaps(commands,heaps,count);
    if (use->heap) {
        D3D12_GPU_DESCRIPTOR_HANDLE handle;
        doe_dx_descriptor_gpu_start(use,&handle);
        if (graphics) ID3D12GraphicsCommandList_SetGraphicsRootDescriptorTable(commands->list,pipeline->resource_table,handle);
        else ID3D12GraphicsCommandList_SetComputeRootDescriptorTable(commands->list,pipeline->resource_table,handle);
    }
    if (use->sampler_heap) {
        D3D12_GPU_DESCRIPTOR_HANDLE handle;
        use->sampler_heap->lpVtbl->GetGPUDescriptorHandleForHeapStart(use->sampler_heap,&handle);
        if (graphics) ID3D12GraphicsCommandList_SetGraphicsRootDescriptorTable(commands->list,pipeline->sampler_table,handle);
        else ID3D12GraphicsCommandList_SetComputeRootDescriptorTable(commands->list,pipeline->sampler_table,handle);
    }
}
#endif
