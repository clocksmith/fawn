/* SPDX-License-Identifier: MIT
 * Official SDK CPU control for held dispatch buffer states and recorded-binding
 * skips (windows_states.c). A fake command list records every barrier and
 * binding call; no device is created and no GPU executes. */
#include "../src/windows_internal.h"
#include <assert.h>
#include <stdio.h>

typedef struct sdk_list {
    ID3D12GraphicsCommandList iface;
    D3D12_RESOURCE_BARRIER barriers[256];
    unsigned barrier_count, barrier_calls, pipelines, compute_roots, graphics_roots, heap_sets, copies;
} sdk_list;

static void STDMETHODCALLTYPE barrier(ID3D12GraphicsCommandList *raw, UINT count, const D3D12_RESOURCE_BARRIER *values)
{
    sdk_list *list = (sdk_list *)raw;
    assert(count && list->barrier_count + count <= 256);
    for (UINT i = 0; i < count; ++i) list->barriers[list->barrier_count++] = values[i];
    list->barrier_calls++;
}
static void STDMETHODCALLTYPE set_pipeline(ID3D12GraphicsCommandList *raw, ID3D12PipelineState *state)
{
    assert(state);
    ((sdk_list *)raw)->pipelines++;
}
static void STDMETHODCALLTYPE set_compute_root(ID3D12GraphicsCommandList *raw, ID3D12RootSignature *root)
{
    assert(root);
    ((sdk_list *)raw)->compute_roots++;
}
static void STDMETHODCALLTYPE set_graphics_root(ID3D12GraphicsCommandList *raw, ID3D12RootSignature *root)
{
    assert(root);
    ((sdk_list *)raw)->graphics_roots++;
}
static void STDMETHODCALLTYPE set_heaps(ID3D12GraphicsCommandList *raw, UINT count, ID3D12DescriptorHeap *const *heaps)
{
    assert(count <= 2 && (!count || heaps[0]));
    ((sdk_list *)raw)->heap_sets++;
}
static void STDMETHODCALLTYPE copy_region(ID3D12GraphicsCommandList *raw, ID3D12Resource *destination, UINT64 to,
    ID3D12Resource *source, UINT64 from, UINT64 size)
{
    (void)to; (void)from;
    assert(destination && source && destination != source && size);
    ((sdk_list *)raw)->copies++;
}
static CONST_VTBL ID3D12GraphicsCommandListVtbl list_methods = {
    .CopyBufferRegion=copy_region,.ResourceBarrier=barrier,.SetPipelineState=set_pipeline,.SetComputeRootSignature=set_compute_root,
    .SetGraphicsRootSignature=set_graphics_root,.SetDescriptorHeaps=set_heaps};

static void expect_transition(const sdk_list *list, unsigned index, const ID3D12Resource *resource,
    D3D12_RESOURCE_STATES before, D3D12_RESOURCE_STATES after)
{
    const D3D12_RESOURCE_BARRIER *b = &list->barriers[index];
    assert(b->Type == D3D12_RESOURCE_BARRIER_TYPE_TRANSITION && b->Transition.pResource == resource);
    assert(b->Transition.StateBefore == before && b->Transition.StateAfter == after);
    assert(b->Transition.Subresource == D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES);
}
static void expect_uav(const sdk_list *list, unsigned index, const ID3D12Resource *resource)
{
    assert(list->barriers[index].Type == D3D12_RESOURCE_BARRIER_TYPE_UAV);
    assert(list->barriers[index].UAV.pResource == resource);
}

/* A pass attaches mip 1 of a combined depth/stencil texture and samples mips 0
 * and 2 of its depth plane: the draw's transitions leave the attached mip to the
 * pass, in both planes, and return exactly what they moved. */
static void same_depth_texture(void)
{
    const D3D12_RESOURCE_STATES copy = D3D12_RESOURCE_STATE_COPY_DEST;
    const D3D12_RESOURCE_STATES read = D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE |
        D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE;
    sdk_list list = {.iface={.lpVtbl=&list_methods}};
    doe_dx_native_context context = {0};
    doe_dx_native_commands commands = {.context=&context,.list=&list.iface};
    ID3D12Resource resource = {0};
    doe_dx_native_texture texture = {.resource=&resource,.format=DOE_DX_D32_FLOAT_S8_UINT,
        .description={.Dimension=D3D12_RESOURCE_DIMENSION_TEXTURE2D,.MipLevels=3,.DepthOrArraySize=1}};
    const doe_dx_native_render_depth depth = {.texture=&texture,.view={.dimension=2,.base_mip=1,.mip_count=1,.layer_count=1}};
    doe_dx_native_texture *const textures[2] = {&texture,&texture};
    doe_dx_texture_view_desc views[2] = {
        {.dimension=2,.base_mip=0,.mip_count=1,.layer_count=1,.aspect=1},
        {.dimension=2,.base_mip=2,.mip_count=1,.layer_count=1,.aspect=1}};
    const doe_dx_native_resources resources = {.textures=textures,.texture_count=2,.texture_views=views};
    assert(!doe_dx_attached_planes(&depth,&resources));
    doe_dx_texture_binding_layout layouts[2] = {{.access=DOE_DX_READ_ONLY},{.access=DOE_DX_READ_ONLY}};
    const doe_dx_resource_set set = {NULL,layouts,&resources};
    const doe_dx_native_render_draw draw = {0};
    for (unsigned restore = 0; restore < 2; ++restore) {
        doe_dx_transition_render_sets(&commands,&set,1,&draw,&depth,restore != 0);
        assert(list.barrier_count == 2 * (restore + 1));
        for (unsigned i = 0; i < 2; ++i) {
            const D3D12_RESOURCE_TRANSITION_BARRIER *moved = &list.barriers[restore * 2 + i].Transition;
            assert(moved->pResource == &resource && moved->Subresource == i * 2);
            assert(moved->StateBefore == (restore ? read : copy) && moved->StateAfter == (restore ? copy : read));
        }
    }
    /* The attached mip itself, read-only: the pass owns its state, no draw moves it. */
    views[0].base_mip = 1;
    views[1] = views[0];
    views[1].aspect = 2;
    assert(doe_dx_attached_planes(&depth,&resources) == 3);
    doe_dx_transition_render_sets(&commands,&set,1,&draw,&depth,false);
    assert(list.barrier_count == 4);
}

/* Forty draws, each with a buffer and a texture of its own, read two mips of a
 * common texture; two of them write a common buffer. The pass moves each
 * resource once, in few calls, orders the writes, and moves everything back. */
static void whole_pass(void)
{
    enum { DRAWS = 40, MOVED = DRAWS * 2 + 3 };
    static ID3D12Resource resources[DRAWS * 2 + 2];
    static doe_dx_native_buffer buffers[DRAWS];
    static doe_dx_native_texture textures[DRAWS];
    static doe_dx_native_render_draw draws[DRAWS];
    static doe_dx_native_resources stages[DRAWS][2];
    static doe_dx_native_binding bound[DRAWS][2];
    static doe_dx_native_texture *sampled[DRAWS][2];
    static doe_dx_texture_view_desc views[DRAWS][2];
    static doe_dx_windows_render_layout layouts[2];
    static doe_dx_native_pipeline pipelines[2];
    static sdk_list list;
    list.iface.lpVtbl = &list_methods;
    doe_dx_native_context context = {0};
    doe_dx_native_commands commands = {.context=&context,.list=&list.iface};
    doe_dx_native_buffer written = {.resource=&resources[DRAWS * 2]};
    doe_dx_native_texture common = {.resource=&resources[DRAWS * 2 + 1],.format=DOE_DX_RGBA8_UNORM,
        .description={.Dimension=D3D12_RESOURCE_DIMENSION_TEXTURE2D,.MipLevels=3,.DepthOrArraySize=1}};
    for (unsigned i = 0; i < 2; ++i) {
        pipelines[i].render = &layouts[i];
        layouts[i].stages[0].bindings[0] = (doe_dx_binding_layout){.view=DOE_DX_UNIFORM};
        layouts[i].stages[0].bindings[1] = (doe_dx_binding_layout){.view=DOE_DX_RAW,.access=DOE_DX_READ_WRITE};
        for (unsigned j = 0; j < 2; ++j) layouts[i].stages[1].textures[j].access = DOE_DX_READ_ONLY;
    }
    for (unsigned i = 0; i < DRAWS; ++i) {
        const bool writes = i == 7 || i == 30;
        buffers[i].resource = &resources[i * 2];
        textures[i] = (doe_dx_native_texture){.resource=&resources[i * 2 + 1],.format=DOE_DX_RGBA8_UNORM,
            .description={.Dimension=D3D12_RESOURCE_DIMENSION_TEXTURE2D,.MipLevels=1,.DepthOrArraySize=1}};
        bound[i][0] = (doe_dx_native_binding){&buffers[i], 0, 256};
        bound[i][1] = (doe_dx_native_binding){&written, 0, 4};
        sampled[i][0] = &textures[i];
        sampled[i][1] = &common;
        views[i][0] = (doe_dx_texture_view_desc){.dimension=2,.mip_count=1,.layer_count=1};
        views[i][1] = (doe_dx_texture_view_desc){.dimension=2,.base_mip=i & 1u,.mip_count=1,.layer_count=1};
        stages[i][0] = (doe_dx_native_resources){.buffers=bound[i],.buffer_count=writes ? 2u : 1u};
        stages[i][1] = (doe_dx_native_resources){.textures=sampled[i],.texture_views=views[i],.texture_count=2};
        draws[i] = (doe_dx_native_render_draw){.pipeline=&pipelines[i & 1u],.stages={&stages[i][0],&stages[i][1]},
            .binding_set=i,.vertex_count=3,.instance_count=1,.vertex_buffer_count=1,.vertices={{&buffers[0],0,64}}};
    }
    for (unsigned repeat = 1; repeat <= 2; ++repeat) { /* A second pass starts from nothing. */
        list.barrier_count = list.barrier_calls = 0;
        doe_dx_pass_states *pass = NULL;
        assert(doe_dx_pass_states_begin(&commands, draws, DRAWS, NULL, &pass) && pass);
        assert(list.barrier_count == MOVED && list.barrier_calls == 4);
        for (unsigned i = 0; i < DRAWS; ++i) {
            doe_dx_pass_states_draw(&commands, pass, &draws[i]);
            assert(list.barrier_count == MOVED + (i >= 30 ? 1u : 0u));
        }
        expect_uav(&list, MOVED, written.resource);
        doe_dx_pass_states_end(&commands, pass);
        assert(list.barrier_count == MOVED * 2 + 1);
        for (unsigned i = 0; i < MOVED; ++i) {
            const D3D12_RESOURCE_TRANSITION_BARRIER *out = &list.barriers[i].Transition;
            const D3D12_RESOURCE_TRANSITION_BARRIER *back = &list.barriers[MOVED + 1 + i].Transition;
            assert(out->pResource == back->pResource && out->Subresource == back->Subresource);
            assert(out->StateBefore == back->StateAfter && out->StateAfter == back->StateBefore);
            for (unsigned j = 0; j < i; ++j)
                assert(list.barriers[j].Transition.pResource != out->pResource ||
                    list.barriers[j].Transition.Subresource != out->Subresource);
        }
    }
    /* One texture cannot be read and written in the pass: draws move their own. */
    layouts[1].stages[1].textures[1].access = DOE_DX_READ_WRITE;
    doe_dx_pass_states *pass = NULL;
    assert(!doe_dx_pass_states_begin(&commands, draws, DRAWS, NULL, &pass) && !pass);
}

/* Copies that must follow what the list did with their buffers before. */
static void ordered_copies(void)
{
    const D3D12_RESOURCE_STATES copy = D3D12_RESOURCE_STATE_COPY_DEST, uav = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
    const D3D12_RESOURCE_STATES source = D3D12_RESOURCE_STATE_COPY_SOURCE;
    sdk_list list = {.iface={.lpVtbl=&list_methods}};
    doe_dx_native_context context = {0};
    ID3D12Resource resources[3] = {0};
    doe_dx_native_buffer stored = {.resource=&resources[0]}, copied = {.resource=&resources[1]}, untouched = {.resource=&resources[2]};
    doe_dx_native_commands commands = {.context=&context,.list=&list.iface,.serial=++context.recording_serial};
    const doe_dx_buffer_state use = {&stored, uav};
    assert(doe_dx_hold_buffers(&commands, &use, 1));
    doe_dx_native_buffer *target = &copied;
    doe_dx_settle_tracked(&commands, &target, 1);
    assert(!list.barrier_calls && copied.held_state == copy);
    /* The transition of a stored buffer waits for its writes. One that already
     * takes copies leaves that state and comes back; an unused one needs nothing. */
    doe_dx_native_buffer *const all[3] = {&stored, &copied, &untouched};
    doe_dx_native_order_buffers(&commands, all, 3);
    assert(list.barrier_calls == 3 && list.barrier_count == 3);
    expect_transition(&list, 0, &resources[0], uav, copy);
    expect_transition(&list, 1, &resources[1], copy, source);
    expect_transition(&list, 2, &resources[1], source, copy);
    /* After an operation that does not report its buffers, any may have been copied to. */
    doe_dx_settle_buffers(&commands);
    assert(commands.untracked && list.barrier_calls == 3);
    doe_dx_native_order_buffers(&commands, all, 3);
    assert(list.barrier_calls == 5 && list.barrier_count == 9);
    for (unsigned i = 0; i < 3; ++i) {
        expect_transition(&list, 3 + i, &resources[i], copy, source);
        expect_transition(&list, 6 + i, &resources[i], source, copy);
    }
}

int main(void)
{
    same_depth_texture();
    whole_pass();
    ordered_copies();
    const D3D12_RESOURCE_STATES copy = D3D12_RESOURCE_STATE_COPY_DEST, uav = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
    const D3D12_RESOURCE_STATES srv = D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE;
    const D3D12_RESOURCE_STATES cbv = D3D12_RESOURCE_STATE_VERTEX_AND_CONSTANT_BUFFER;
    const D3D12_RESOURCE_STATES args = D3D12_RESOURCE_STATE_INDIRECT_ARGUMENT;
    sdk_list list = {.iface={.lpVtbl=&list_methods}};
    doe_dx_native_context context = {0};
    ID3D12Resource ra = {0}, rb = {0}, rc = {0};
    doe_dx_native_buffer a = {.resource=&ra}, b = {.resource=&rb}, c = {.resource=&rc};
    doe_dx_native_commands first = {.context=&context,.list=&list.iface,.serial=++context.recording_serial};

    /* First use in a list: implicit promotion from the decayed state, no barrier. */
    doe_dx_buffer_state uses[3] = {{&a, uav}, {&b, srv}};
    assert(doe_dx_hold_buffers(&first, uses, 2));
    assert(!list.barrier_calls && first.held_count == 2 && a.held_state == uav && b.held_state == srv);
    /* UAV -> UAV keeps the state and orders writes with a UAV barrier; a read
     * buffer that becomes writable transitions. One call. */
    uses[0] = (doe_dx_buffer_state){&a, uav};
    uses[1] = (doe_dx_buffer_state){&b, uav};
    assert(doe_dx_hold_buffers(&first, uses, 2));
    assert(list.barrier_calls == 1 && list.barrier_count == 2 && first.held_count == 2);
    expect_uav(&list, 0, &ra);
    expect_transition(&list, 1, &rb, srv, uav);
    /* Write -> read transitions; a new indirect argument buffer is promoted. */
    uses[0] = (doe_dx_buffer_state){&a, srv};
    uses[1] = (doe_dx_buffer_state){&b, cbv};
    uses[2] = (doe_dx_buffer_state){&c, args};
    assert(doe_dx_hold_buffers(&first, uses, 3));
    assert(list.barrier_calls == 2 && list.barrier_count == 4 && first.held_count == 3 && c.held_state == args);
    expect_transition(&list, 2, &ra, uav, srv);
    expect_transition(&list, 3, &rb, uav, cbv);
    /* Read -> read: a covered read records nothing; a new read kind widens the union. */
    uses[0] = (doe_dx_buffer_state){&a, srv};
    assert(doe_dx_hold_buffers(&first, uses, 1));
    assert(list.barrier_calls == 2);
    uses[0] = (doe_dx_buffer_state){&b, srv};
    assert(doe_dx_hold_buffers(&first, uses, 1));
    assert(list.barrier_calls == 3 && list.barrier_count == 5);
    expect_transition(&list, 4, &rb, cbv, cbv | srv);
    uses[0] = (doe_dx_buffer_state){&b, cbv};
    assert(doe_dx_hold_buffers(&first, uses, 1));
    assert(list.barrier_calls == 3 && b.held_state == (cbv | srv));
    /* A copy naming a tracked buffer returns only it to COPY_DEST; an untouched
     * copy buffer becomes tracked at COPY_DEST, so its next dispatch use
     * transitions explicitly (the copy wrote it in this list). */
    ID3D12Resource rd = {0};
    doe_dx_native_buffer d = {.resource=&rd};
    doe_dx_native_buffer *copied[2] = {&a, &d};
    doe_dx_settle_tracked(&first, copied, 2);
    assert(list.barrier_calls == 4 && list.barrier_count == 6 && first.held_count == 4 && !first.untracked);
    expect_transition(&list, 5, &ra, srv, copy);
    assert(a.held_state == copy && d.held_state == copy && b.held_state == (cbv | srv));
    uses[0] = (doe_dx_buffer_state){&a, uav};
    uses[1] = (doe_dx_buffer_state){&d, srv};
    assert(doe_dx_hold_buffers(&first, uses, 2));
    assert(list.barrier_calls == 5 && list.barrier_count == 8);
    expect_transition(&list, 6, &ra, copy, uav);
    expect_transition(&list, 7, &rd, copy, srv);
    /* An operation that does not report its buffers settles everything in one
     * call; untouched buffers are then assumed at COPY_DEST. */
    doe_dx_settle_buffers(&first);
    assert(list.barrier_calls == 6 && list.barrier_count == 12 && first.untracked);
    expect_transition(&list, 8, &ra, uav, copy);
    expect_transition(&list, 9, &rb, cbv | srv, copy);
    expect_transition(&list, 10, &rc, args, copy);
    expect_transition(&list, 11, &rd, srv, copy);
    doe_dx_settle_buffers(&first);
    assert(list.barrier_calls == 6);
    ID3D12Resource re = {0};
    doe_dx_native_buffer e = {.resource=&re};
    uses[0] = (doe_dx_buffer_state){&e, srv};
    assert(doe_dx_hold_buffers(&first, uses, 1));
    expect_transition(&list, 12, &re, copy, srv);
    /* Close records nothing: decay ends every tracked state. */
    const unsigned closed = list.barrier_calls;
    doe_dx_forget_buffers(&first);
    assert(!first.held_count && list.barrier_calls == closed);

    /* The next recording sees a stale serial as untouched and promotes again. */
    doe_dx_native_commands second = {.context=&context,.list=&list.iface,.serial=++context.recording_serial};
    uses[0] = (doe_dx_buffer_state){&a, srv};
    uses[1] = (doe_dx_buffer_state){&e, uav};
    assert(doe_dx_hold_buffers(&second, uses, 2));
    assert(list.barrier_calls == closed && a.held_serial == second.serial);
    doe_dx_forget_buffers(&second);

    /* Row-by-row copies out of one DEFAULT buffer: the source is promoted to
     * COPY_SOURCE once and stays there; a later copy into it returns it to
     * COPY_DEST (write after read) and a dispatch then transitions it. */
    doe_dx_native_commands copies = {.context=&context,.list=&list.iface,.serial=++context.recording_serial};
    ID3D12Resource rf = {0}, rg = {0};
    doe_dx_native_buffer staging = {.resource=&rf,.memory=DOE_DX_DEFAULT}, readback = {.resource=&rg,.memory=DOE_DX_READBACK};
    const unsigned calls = list.barrier_calls, start = list.barrier_count;
    for (UINT64 row = 0; row < 8; ++row) doe_dx_native_copy(&copies, &staging, row * 256, &readback, row * 256, 256);
    assert(list.copies == 8 && list.barrier_calls == calls && staging.held_state == D3D12_RESOURCE_STATE_COPY_SOURCE);
    assert(readback.held_serial != copies.serial); /* Fixed-state heaps are never tracked. */
    doe_dx_native_buffer other = {.resource=&rc,.memory=DOE_DX_DEFAULT};
    doe_dx_native_copy(&copies, &other, 0, &staging, 0, 256);
    assert(list.barrier_calls == calls + 1 && list.barrier_count == start + 1);
    expect_transition(&list, start, &rf, D3D12_RESOURCE_STATE_COPY_SOURCE, copy);
    assert(other.held_state == D3D12_RESOURCE_STATE_COPY_SOURCE && staging.held_state == copy);
    uses[0] = (doe_dx_buffer_state){&staging, srv};
    assert(doe_dx_hold_buffers(&copies, uses, 1));
    expect_transition(&list, start + 1, &rf, copy, srv);
    doe_dx_forget_buffers(&copies);
    free(copies.held);
    free(first.held);
    free(second.held);

    /* Unheld round trip used when the held list cannot grow. */
    doe_dx_buffer_state round[2] = {{&a, uav}, {&b, copy}};
    const unsigned count = list.barrier_count;
    doe_dx_apply_buffer_states(&list.iface, round, 2, false);
    doe_dx_apply_buffer_states(&list.iface, round, 2, true);
    assert(list.barrier_count == count + 2);
    expect_transition(&list, count, &ra, copy, uav);
    expect_transition(&list, count + 1, &ra, uav, copy);
    /* Merging duplicate uses ORs their states. */
    doe_dx_buffer_state merged[2];
    size_t used = doe_dx_add_buffer_state(merged, 0, &a, cbv);
    used = doe_dx_add_buffer_state(merged, used, &a, srv);
    assert(used == 1 && merged[0].state == (cbv | srv));

    /* Recorded bindings: equal pipeline/root/heaps are not set again; a root or
     * heap change forgets the bound descriptor tables. */
    doe_dx_native_commands third = {.context=&context,.list=&list.iface,.serial=++context.recording_serial};
    ID3D12PipelineState *state = (ID3D12PipelineState *)&rc, *other_state = (ID3D12PipelineState *)&rb;
    ID3D12RootSignature *root = (ID3D12RootSignature *)&ra, *other_root = (ID3D12RootSignature *)&rb;
    ID3D12DescriptorHeap *heap = (ID3D12DescriptorHeap *)&rc, *sampler = (ID3D12DescriptorHeap *)&rb;
    doe_dx_descriptor_use use = {0};
    doe_dx_bind_state(&third, state);
    doe_dx_bind_state(&third, state);
    doe_dx_bind_state(&third, other_state);
    assert(list.pipelines == 2);
    assert(doe_dx_bind_compute_root(&third, root) && !doe_dx_bind_compute_root(&third, root));
    assert(doe_dx_bind_graphics_root(&third, root) && list.compute_roots == 1 && list.graphics_roots == 1);
    third.bound.compute_use = &use;
    third.bound.graphics_use = &use;
    doe_dx_bind_heaps(&third, &heap, 1);
    assert(list.heap_sets == 1 && !third.bound.compute_use && !third.bound.graphics_use);
    third.bound.compute_use = &use;
    doe_dx_bind_heaps(&third, &heap, 1);
    assert(list.heap_sets == 1 && third.bound.compute_use == &use);
    ID3D12DescriptorHeap *pair[2] = {heap, sampler};
    doe_dx_bind_heaps(&third, pair, 2);
    assert(list.heap_sets == 2 && !third.bound.compute_use);
    third.bound.compute_use = &use;
    assert(doe_dx_bind_compute_root(&third, other_root) && !third.bound.compute_use);

    /* Descriptor reuse compares exactly the fields descriptor writing reads. */
    static doe_dx_native_rows from, to;
    from.buffers[0] = (doe_dx_native_binding){&a, 0, 256};
    from.buffers[1] = (doe_dx_native_binding){&b, 256, 512};
    const doe_dx_native_resources x = {.buffers=from.buffers,.textures=from.textures,.texture_views=from.texture_views,
        .samplers=from.samplers,.logical_size_indices=from.logical_size_indices,.buffer_count=2};
    doe_dx_native_resources y = doe_dx_copy_resources(&to, &x);
    assert(y.buffers == to.buffers && doe_dx_same_resources(&x, &y));
    y.immediate_words[0] = 7; /* Not in a descriptor. */
    assert(doe_dx_same_resources(&x, &y));
    to.buffers[1].offset = 0;
    assert(!doe_dx_same_resources(&x, &y));
    y = doe_dx_copy_resources(&to, &x);
    to.logical_size_indices[1] = 3;
    assert(!doe_dx_same_resources(&x, &y));
    y = doe_dx_copy_resources(&to, &x);
    to.buffers[5] = (doe_dx_native_binding){&c, 0, 4}; /* Beyond the counts: ignored. */
    assert(doe_dx_same_resources(&x, &y));
    y.buffer_count = 1;
    assert(!doe_dx_same_resources(&x, &y));
    puts("PASS actual SDK CPU tracked buffer states (implicit first-use promotion, UAV->UAV barrier, read unions, ordered copies, "
        "write->read, indirect arguments, single-call batching, copy-named and full settles, untracked fallback, "
        "barrier-free row copies from one source, whole-pass unions of many draws, "
        "barrier-free Close, stale serial), unheld round trip, recorded binding skips and descriptor reuse "
        "keys; no device/GPU");
    return 0;
}
