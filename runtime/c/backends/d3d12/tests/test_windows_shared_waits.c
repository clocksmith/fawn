/* SPDX-License-Identifier: MIT
 * Official SDK typed call ledger, no adapter/device creation or GPU execution. */
#include "../src/internal.h"
#include "../src/windows_internal.h"
#include <assert.h>
#include <stdio.h>
typedef struct fence_control { ID3D12Fence iface; unsigned references; } fence_control;
typedef struct device_control { ID3D12Device iface; unsigned references; HRESULT get_result; } device_control;
static fence_control source;
static device_control device;
static unsigned waits,executes,fail_wait,signals,opens;
static uint64_t waited[32];
static ULONG STDMETHODCALLTYPE fence_add(ID3D12Fence *self) { (void)self; return ++source.references; }
static ULONG STDMETHODCALLTYPE fence_release(ID3D12Fence *self) { (void)self; assert(source.references); return --source.references; }
static ULONG STDMETHODCALLTYPE device_release(ID3D12Device *self) { (void)self; assert(device.references); return --device.references; }
static HRESULT STDMETHODCALLTYPE fence_device(ID3D12Fence *self,REFIID iid,void **out)
{
    assert(self==&source.iface && IsEqualIID(iid,&IID_ID3D12Device));
    if (FAILED(device.get_result)) return device.get_result;
    ++device.references; *out=&device.iface; return S_OK;
}
static HRESULT STDMETHODCALLTYPE open_shared(ID3D12Device *self,HANDLE handle,REFIID iid,void **out)
{
    assert(self==&device.iface && handle && IsEqualIID(iid,&IID_ID3D12Fence));
    ++opens; ++source.references; *out=&source.iface; return S_OK;
}
static HRESULT STDMETHODCALLTYPE queue_wait(ID3D12CommandQueue *queue,ID3D12Fence *fence,UINT64 value)
{
    (void)queue; assert(fence==&source.iface && waits<32);
    waited[waits++]=value; return waits==fail_wait ? E_FAIL : S_OK;
}
static HRESULT STDMETHODCALLTYPE queue_signal(ID3D12CommandQueue *queue,ID3D12Fence *fence,UINT64 value)
{ (void)queue; (void)fence; (void)value; ++signals; return S_OK; }
static HRESULT STDMETHODCALLTYPE share(ID3D12Device *self,ID3D12DeviceChild *object,const SECURITY_ATTRIBUTES *attributes,
    DWORD access,LPCWSTR name,HANDLE *out)
{ (void)self; (void)object; (void)attributes; (void)access; (void)name; *out=CreateEventW(NULL,TRUE,FALSE,NULL); return S_OK; }
static void STDMETHODCALLTYPE execute(ID3D12CommandQueue *queue,UINT count,ID3D12CommandList *const *lists)
{ (void)queue; (void)count; (void)lists; ++executes; }
/* What the imports see of the system: everything, or one thing that is missing. */
typedef enum { KNOWN, NO_COMPARE, NO_QUERY, FAILED_QUERY, SHORT_QUERY, SYSTEMS } system_kind;
static ACCESS_MASK expected_access;
static NTSTATUS NTAPI failed_query(HANDLE handle,OBJECT_INFORMATION_CLASS kind,PVOID out,ULONG size,PULONG used)
{ (void)handle; (void)kind; memset(out,0,size); *used=size; return (NTSTATUS)0xC0000022L; }
static NTSTATUS NTAPI short_query(HANDLE handle,OBJECT_INFORMATION_CLASS kind,PVOID out,ULONG size,PULONG used)
{ (void)handle; (void)kind; (void)size; ((PUBLIC_OBJECT_BASIC_INFORMATION *)out)->GrantedAccess=expected_access; *used=8; return 0; }
static ACCESS_MASK rights(HANDLE handle)
{
    NTSTATUS (NTAPI *query)(HANDLE,OBJECT_INFORMATION_CLASS,PVOID,ULONG,PULONG)=NULL;
    FARPROC address=GetProcAddress(GetModuleHandleW(L"ntdll.dll"),"NtQueryObject"); memcpy(&query,&address,sizeof(query));
    PUBLIC_OBJECT_BASIC_INFORMATION information={0}; ULONG size=0;
    return query && query(handle,ObjectBasicInformation,&information,sizeof(information),&size)>=0 ? information.GrantedAccess : 0;
}
static bool open_handle(HANDLE handle) { DWORD flags=0; return GetHandleInformation(handle,&flags)!=0; }
/* The exported timeline comes back as the fence that the context has, not opened
 * again. Fewer rights, another object or a system that cannot tell are opened.
 * Every import keeps a handle of its own with exactly the rights that it got. */
static void timeline_returns(doe_dx_context *context,system_kind system)
{
    doe_dx_native_context *native=context->native; const doe_dx_native_context saved=*native;
    const HANDLE self=GetCurrentProcess(),timeline=native->shared_timeline_handle; const unsigned leases=source.references;
    expected_access=native->shared_timeline_access;
    if (system==NO_COMPARE) native->same_object=NULL;
    if (system==NO_QUERY) { native->query_object=NULL; native->shared_timeline_access=0; }
    if (system==FAILED_QUERY) native->query_object=failed_query;
    if (system==SHORT_QUERY) native->query_object=short_query;
    enum { TIMELINE, COPY, REDUCED, FOREIGN, CASES };
    for (int i=0;i<CASES;++i) {
        HANDLE input=NULL,kept[2]; doe_dx_shared_fence *fences[2]={0}; const unsigned before=opens;
        if (i==FOREIGN) input=CreateEventW(NULL,TRUE,FALSE,NULL);
        else assert(DuplicateHandle(self,timeline,self,&input,SYNCHRONIZE,FALSE,i==REDUCED ? 0 : DUPLICATE_SAME_ACCESS));
        const ACCESS_MASK given=rights(input); assert(input);
        for (int k=0;k<2;++k) {
            assert(doe_dx_shared_fence_import(context,i==TIMELINE ? timeline : input,&fences[k],NULL)==DOE_DX_OK);
            kept[k]=doe_dx_shared_fence_handle(fences[k]); assert(doe_dx_shared_fence_native(fences[k])==native->fence);
        }
        assert(opens==before+(system==KNOWN && (i==TIMELINE || i==COPY) ? 0u : 2u));
        assert(kept[0]!=kept[1] && kept[0]!=timeline && kept[1]!=timeline && kept[0]!=input && kept[1]!=input);
        CloseHandle(input); assert(rights(kept[0])==given && rights(kept[1])==given);
        doe_dx_shared_fence_release(fences[0]); assert(!open_handle(kept[0]) && open_handle(kept[1]) && open_handle(timeline));
        doe_dx_shared_fence_release(fences[1]); assert(!open_handle(kept[1]) && open_handle(timeline));
    }
    native->same_object=saved.same_object; native->query_object=saved.query_object; native->shared_timeline_access=saved.shared_timeline_access;
    assert(source.references==leases && !context->objects);
}
int main(void)
{
    ID3D12FenceVtbl fm={0}; fm.AddRef=fence_add; fm.Release=fence_release; fm.GetDevice=fence_device;
    ID3D12DeviceVtbl dm={0}; dm.Release=device_release; dm.OpenSharedHandle=open_shared; dm.CreateSharedHandle=share;
    ID3D12CommandQueueVtbl qm={0}; qm.Wait=queue_wait; qm.Signal=queue_signal; qm.ExecuteCommandLists=execute;
    source.iface.lpVtbl=&fm; device.iface.lpVtbl=&dm; device.references=1;
    ID3D12CommandQueue queue={&qm};
    doe_dx_native_context native={.device=&device.iface,.queue=&queue};
    doe_dx_context context={.native=&native};
    doe_dx_native_commands list={.context=&native};
    doe_dx_native_texture image={.shared=true},image_b={.shared=true};
    doe_dx_texture texture={.native=&image,.context=&context},other={.native=&image_b,.context=&context};
    HANDLE borrowed=CreateEventW(NULL,TRUE,FALSE,NULL); assert(borrowed);
    doe_dx_shared_fence *imported=NULL; doe_dx_error error={0};
    assert(doe_dx_shared_fence_import(&context,borrowed,&imported,&error)==DOE_DX_OK);
    CloseHandle(borrowed); assert(source.references==1 && context.objects==1);
    device.get_result=E_OUTOFMEMORY;
    const doe_dx_shared_point points[]={{imported,11},{imported,12}},bad[]={{imported,11},{imported,UINT64_MAX}};
    assert(doe_dx_shared_texture_begin(&texture,true,false,points,2,&error)==DOE_DX_OUT_OF_MEMORY);
    assert(!native.shared_waits && !texture.shared_active && source.references==1 && device.references==1);
    device.get_result=S_OK;
    assert(doe_dx_shared_texture_begin(&texture,true,false,NULL,1,&error)==DOE_DX_INVALID_ARGUMENT);
    assert(!native.shared_waits && !native.access && !texture.shared_active);
    assert(doe_dx_shared_texture_begin(&texture,true,false,bad,2,&error)==DOE_DX_INVALID_ARGUMENT);
    assert(!native.shared_waits && !texture.shared_active && source.references==1 && device.references==1);
    doe_dx_commands unknown={.state=DOE_DX_SUBMITTED}; context.pending=&unknown; context.next_fence=18;
    assert(doe_dx_shared_texture_begin(&texture,true,false,points,2,NULL)==DOE_DX_BUSY && !texture.shared_active && !texture.shared_begin_fence);
    assert(!native.shared_waits && source.references==1);
    unknown.fence=18;
    assert(doe_dx_shared_texture_begin(&other,true,false,NULL,0,NULL)==DOE_DX_OK && other.shared_begin_fence==18);
    assert(doe_dx_shared_texture_begin(&texture,true,false,points,2,NULL)==DOE_DX_OK && texture.shared_active);
    doe_dx_shared_fence_release(imported);
    assert(source.references==2 && device.references==3 && !context.objects && !waits);
    /* Only the access that brought the waits needs them submitted before its end. */
    doe_dx_shared_fence *released=NULL; uint64_t end=0; bool ready=false;
    assert(doe_dx_shared_waits_unsubmitted(&context,&texture) && !doe_dx_shared_waits_unsubmitted(&context,&other));
    assert(doe_dx_shared_texture_release_point(&texture,&released,&end,&ready,NULL)==DOE_DX_BUSY && !released);
    native.fence=&source.iface;
    assert(doe_dx_shared_texture_release_point(&other,&released,&end,&ready,NULL)==DOE_DX_OK && end==18 && ready);
    doe_dx_shared_fence_release(released); released=NULL;
    const bool known=native.same_object && native.query_object && native.shared_timeline_access;
    assert(!known || native.shared_timeline_access==rights(native.shared_timeline_handle));
    for (int system=known ? KNOWN : NO_COMPARE;system<SYSTEMS;++system) timeline_returns(&context,(system_kind)system);
    puts(known ? "PASS own timeline: recognised, and opened when the system cannot tell" : "PASS own timeline: always opened, this system cannot tell");
    /* A failed wait runs no work and keeps every lease for the next submission. */
    fail_wait=2;
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_NATIVE_FAILURE);
    assert(error.native_code==(int32_t)E_FAIL && waits==2 && !executes && !list.shared_waits);
    assert(doe_dx_native_signal(&native,19,NULL)==DOE_DX_OK && doe_dx_shared_waits_unsubmitted(&context,&texture));
    assert(source.references==2 && device.references==3);
    fail_wait=0;
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_OK && executes==1 && waits==4);
    assert(waited[2]==11 && waited[3]==12 && list.shared_waits && !native.shared_waits);
    assert(source.references==2 && device.references==3); /* The submission holds them now. */
    assert(!doe_dx_shared_waits_unsubmitted(&context,&texture));
    assert(doe_dx_shared_texture_release_point(&texture,&released,&end,&ready,NULL)==DOE_DX_BUSY && !released);
    assert(doe_dx_native_signal(&native,20,NULL)==DOE_DX_OK && doe_dx_native_signal(&native,21,NULL)==DOE_DX_OK);
    assert(doe_dx_shared_texture_release_point(&texture,&released,&end,&ready,NULL)==DOE_DX_OK && end==20);
    doe_dx_shared_fence_release(released);
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_OK && executes==2 && waits==4);
    /* Another access's later producer never moves this access's point. */
    assert(doe_dx_shared_texture_end(&texture,NULL)==DOE_DX_OK && doe_dx_shared_texture_end(&other,NULL)==DOE_DX_OK);
    HANDLE again=CreateEventW(NULL,TRUE,FALSE,NULL); assert(again); released=NULL; imported=NULL;
    assert(doe_dx_shared_fence_import(&context,again,&imported,&error)==DOE_DX_OK); CloseHandle(again);
    const doe_dx_shared_point first={imported,13},second={imported,14};
    context.next_fence=21;
    assert(!doe_dx_shared_waits_unsubmitted(&context,NULL));
    assert(doe_dx_shared_texture_begin(&texture,true,false,&first,1,NULL)==DOE_DX_OK);
    /* Its waits never share a submission or a signal with a second access's: that
     * producer may wait for this release. The refused begin leaves nothing. */
    assert(doe_dx_shared_waits_unsubmitted(&context,NULL) && !doe_dx_shared_waits_unsubmitted(&context,&other));
    assert(doe_dx_shared_texture_begin(&other,true,false,&second,1,NULL)==DOE_DX_BUSY && !other.shared_active);
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_OK && !doe_dx_shared_waits_unsubmitted(&context,NULL));
    assert(doe_dx_shared_texture_begin(&other,true,false,&second,1,NULL)==DOE_DX_BUSY && !native.shared_waits);
    assert(doe_dx_native_signal(&native,22,NULL)==DOE_DX_OK);
    context.next_fence=22;
    assert(doe_dx_shared_texture_begin(&other,true,false,&second,1,NULL)==DOE_DX_OK);
    assert(doe_dx_shared_texture_release_point(&texture,&released,&end,&ready,NULL)==DOE_DX_OK && end==22);
    doe_dx_shared_fence_release(released); released=NULL;
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_OK && doe_dx_native_signal(&native,23,NULL)==DOE_DX_OK);
    assert(waits==6 && waited[4]==13 && waited[5]==14);
    assert(doe_dx_shared_texture_release_point(&texture,&released,&end,&ready,NULL)==DOE_DX_OK && end==22);
    doe_dx_shared_fence_release(released); released=NULL;
    assert(doe_dx_shared_texture_release_point(&other,&released,&end,&ready,NULL)==DOE_DX_OK && end==23);
    doe_dx_shared_fence_release(released); released=NULL;
    /* A clean access keeps its point when a later access's wait fails first, and that
     * retried access keeps its own when a third one follows. */
    assert(doe_dx_shared_texture_end(&texture,NULL)==DOE_DX_OK && doe_dx_shared_texture_end(&other,NULL)==DOE_DX_OK);
    doe_dx_native_texture image_c={.shared=true}; doe_dx_texture third={.native=&image_c,.context=&context};
    assert(doe_dx_shared_texture_begin(&texture,true,false,&first,1,NULL)==DOE_DX_OK);
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_OK && doe_dx_native_signal(&native,24,NULL)==DOE_DX_OK);
    assert(doe_dx_shared_texture_begin(&other,true,false,&second,1,NULL)==DOE_DX_OK);
    fail_wait=waits+1;
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_NATIVE_FAILURE && doe_dx_native_signal(&native,25,NULL)==DOE_DX_OK);
    assert(doe_dx_shared_texture_release_point(&other,&released,&end,&ready,NULL)==DOE_DX_BUSY && !released);
    fail_wait=0;
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_OK && doe_dx_native_signal(&native,26,NULL)==DOE_DX_OK);
    assert(doe_dx_shared_texture_begin(&third,true,false,&first,1,NULL)==DOE_DX_OK);
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_OK && doe_dx_native_signal(&native,27,NULL)==DOE_DX_OK);
    doe_dx_texture *const ended[]={&texture,&other,&third}; const uint64_t expected[]={24,26,27};
    for (size_t i=0;i<3;++i) {
        assert(doe_dx_shared_texture_release_point(ended[i],&released,&end,&ready,NULL)==DOE_DX_OK && end==expected[i]);
        doe_dx_shared_fence_release(released); released=NULL;
        assert(doe_dx_shared_texture_end(ended[i],NULL)==DOE_DX_OK);
    }
    /* An access that goes away before its signal is forgotten; its waits, perhaps
     * partly queued, keep their leases for the next submission. */
    assert(doe_dx_shared_texture_begin(&other,true,false,&first,1,NULL)==DOE_DX_OK && native.access==&image_b.access);
    assert(doe_dx_shared_texture_end(&other,NULL)==DOE_DX_OK && !native.access && native.shared_waits);
    assert(doe_dx_shared_waits_unsubmitted(&context,NULL) && !doe_dx_shared_waits_unsubmitted(&context,&other));
    assert(doe_dx_shared_texture_begin(&third,true,false,&second,1,NULL)==DOE_DX_BUSY);
    assert(doe_dx_native_execute(&native,&list,&error)==DOE_DX_OK && doe_dx_native_signal(&native,28,NULL)==DOE_DX_OK);
    doe_dx_shared_fence_release(imported);
    doe_dx_shared_waits_close(&list.shared_waits); /* Supplied terminal/discard precondition, not a simulated fence. */
    assert(!source.references && device.references==1 && !list.shared_waits && signals==10);
    CloseHandle(native.shared_timeline_handle);
    unknown.fence=0;
    texture.owner=&unknown;
    doe_dx_shared_fence *unchanged=(doe_dx_shared_fence *)&source; uint64_t point=999; bool initialized=false;
    assert(doe_dx_shared_texture_release_point(&texture,&unchanged,&point,&initialized,NULL)==DOE_DX_BUSY);
    assert(unchanged==(doe_dx_shared_fence *)&source && point==999 && !initialized);
    puts("PASS SDK CPU shared waits: independent imported handle, all-or-none begin, waits joined to the next submission in order, partial wait failure suppresses Execute and keeps leases, two accesses never share a signal, release point after the waits, explicit owner cleanup; no GPU");
}
