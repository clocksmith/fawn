/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "windows_internal.h"
#ifdef _WIN32
struct doe_dx_shared_wait {
    ID3D12Fence *fence;
    ID3D12Device *device;
    uint64_t value;
    struct doe_dx_shared_wait *next;
};
static struct doe_dx_shared_wait **tail(struct doe_dx_shared_wait **list)
{
    while (*list) list=&(*list)->next;
    return list;
}
doe_dx_status doe_dx_shared_waits_add(doe_dx_native_context *context,struct doe_dx_shared_access *access,
    const doe_dx_shared_point *points,size_t count,doe_dx_error *error)
{
    if (!count) return DOE_DX_OK;
    if (!points) return doe_dx_fail(DOE_DX_INVALID_ARGUMENT,0,"shared.queue_wait.arguments",error);
    if (context->shared_waits || context->access) return doe_dx_fail(DOE_DX_BUSY,0,"shared.queue_wait.pending",error);
    struct doe_dx_shared_wait *list=NULL;
    doe_dx_status status=DOE_DX_OK;
    for (size_t i=0;status==DOE_DX_OK && i<count;++i) {
        if (!points[i].fence || points[i].value==UINT64_MAX) {
            status=doe_dx_fail(DOE_DX_INVALID_ARGUMENT,0,"shared.queue_wait.arguments",error); break;
        }
        struct doe_dx_shared_wait *wait=calloc(1,sizeof(*wait));
        if (!wait) { status=doe_dx_fail(DOE_DX_OUT_OF_MEMORY,0,"shared.queue_wait.allocate",error); break; }
        wait->fence=doe_dx_shared_fence_native(points[i].fence);
        HRESULT hr=ID3D12Fence_GetDevice(wait->fence,&IID_ID3D12Device,(void **)&wait->device);
        if (FAILED(hr)) { free(wait); status=doe_dx_hresult(hr,"shared.queue_wait.device",error); break; }
        ID3D12Fence_AddRef(wait->fence); wait->value=points[i].value;
        *tail(&list)=wait;
    }
    if (status!=DOE_DX_OK) { doe_dx_shared_waits_close(&list); return status; }
    *access=(struct doe_dx_shared_access){.context=context};
    context->shared_waits=list; context->access=access; return DOE_DX_OK;
}
doe_dx_status doe_dx_shared_waits_execute(doe_dx_native_context *context,doe_dx_native_commands *commands,
    doe_dx_error *error)
{
    if (!context->shared_waits) return DOE_DX_OK;
    for (struct doe_dx_shared_wait *wait=context->shared_waits;wait;wait=wait->next) {
        HRESULT hr=ID3D12CommandQueue_Wait(context->queue,wait->fence,wait->value);
        if (FAILED(hr)) return doe_dx_hresult(hr,"ID3D12CommandQueue.Wait.shared_fence",error);
    }
    *tail(&commands->shared_waits)=context->shared_waits;
    context->shared_waits=NULL; return DOE_DX_OK;
}
void doe_dx_shared_waits_signaled(doe_dx_native_context *context,uint64_t value)
{
    if (!context->access || context->shared_waits) return;
    context->access->fence=value; context->access=NULL;
}
void doe_dx_shared_waits_forget(struct doe_dx_shared_access *access)
{
    if (access->context && access->context->access==access) access->context->access=NULL;
    *access=(struct doe_dx_shared_access){0};
}
void doe_dx_shared_waits_close(struct doe_dx_shared_wait **list)
{
    while (*list) {
        struct doe_dx_shared_wait *wait=*list;
        *list=wait->next;
        ID3D12Fence_Release(wait->fence); ID3D12Device_Release(wait->device); free(wait);
    }
}
#endif
