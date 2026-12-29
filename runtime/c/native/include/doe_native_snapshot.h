/* SPDX-License-Identifier: MIT
 * Doe GPU-state snapshot extension (not webgpu.h): tracked restore, stage 1.
 * Listed in ../EXTENSION_SYMBOLS.txt, never resolved by wgpuGetProcAddress.
 *
 * A snapshot freezes a set of writable buffers and 2D textures as the base
 * state. Between BranchBegin and BranchEnd every queue submission on the device
 * runs against one private slot copy of that set: bindings, copies, clears and
 * render attachments that name a tracked resource are lowered against the
 * slot, so the base resources are never written. The compiler marks the 64 KiB
 * page of every storage-buffer store and atomic and the 256x256 tile of every
 * 2D or 2D-array textureStore; submission marks the destination ranges (and
 * mip/layer subresources) of copies, clears, query resolves and render
 * attachments. BranchBegin fills a new slot with a full copy and refills a
 * recycled slot by copying back only the pages and tiles (in only the marked
 * mips and layers) the previous branch marked.
 *
 * Stage 1 limits, each refused with a device error instead of run unmarked:
 * Vulkan and D3D12 devices only; one snapshot and one slot per device; write
 * marks must be enabled before any shader module is created; tracked buffers
 * need CopySrc, no map usage and must be unmapped; tracked textures are
 * single-sample 2D textures (including multi-mip and multi-layer 2D arrays)
 * with CopySrc and a tiled format; a branch submission that dispatches a
 * pipeline compiled without marks, and queue writes to a tracked resource, are
 * refused. Outside a branch the base stays frozen while
 * the snapshot lives: submissions and compute programs that would write a
 * tracked resource (copies, clears, attachments, writable storage bindings)
 * are refused, since the next restore copies back only the previous branch's
 * units. Restore reads the marks on the host after the caller has observed
 * completion of the branch's work. */
#ifndef DOE_NATIVE_SNAPSHOT_H
#define DOE_NATIVE_SNAPSHOT_H
#include "doe_native_extension.h"
#include "webgpu.h"
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

typedef struct DoeNativeSnapshotDesc {
    size_t bufferCount;
    const WGPUBuffer *buffers;
    size_t textureCount;
    const WGPUTexture *textures;
} DoeNativeSnapshotDesc;

/* Byte and event counters; every byte is counted from the commands recorded. */
typedef struct DoeNativeSnapshotLedger {
    uint64_t declaredBytes;      /* Bytes of the tracked set: a D3 copy per branch. */
    uint64_t branchesBegun;
    uint64_t branchesEnded;
    uint64_t lastPrepareBytes;   /* Bytes copied into the slot for the last begun branch. */
    uint64_t totalPrepareBytes;
    uint64_t lastPrepareCopies;  /* Copy commands recorded for the last begun branch. */
    uint64_t lastMarkedUnits;    /* Pages plus tiles the last ended branch marked. */
    uint64_t lastMarkedBytes;    /* Their bytes, clipped to each resource. */
    uint64_t prepareSubmits;
    uint64_t branchSubmits;
    uint64_t slotViews;          /* Image views over slot textures the snapshot holds now. */
} DoeNativeSnapshotLedger;

/* 1 when every later WGSL module on this Vulkan or D3D12 device compiles with write
 * marks; 0 otherwise. Must precede the first shader module of the device. */
DOE_NATIVE_EXTENSION uint32_t doeNativeSnapshotEnableWriteMarks(WGPUDevice device);
/* Freezes the given resources as the base. NULL reports a device error. */
DOE_NATIVE_EXTENSION void *doeNativeSnapshotCreate(WGPUDevice device, const DoeNativeSnapshotDesc *desc);
/* Enqueues the slot fill or marked-page restore, then routes later
 * submissions to the slot. 1 on success. */
DOE_NATIVE_EXTENSION uint32_t doeNativeSnapshotBranchBegin(void *snapshot);
/* Ends the branch after the caller observed completion of its submissions;
 * reads the branch's marks for the next restore. 1 on success. */
DOE_NATIVE_EXTENSION uint32_t doeNativeSnapshotBranchEnd(void *snapshot);
DOE_NATIVE_EXTENSION uint32_t doeNativeSnapshotGetLedger(void *snapshot, DoeNativeSnapshotLedger *out);
/* Marks of the last ended branch for one tracked resource (buffers first, then
 * textures): one byte per page or tile, 1 when marked. Returns the unit count;
 * writes at most capacity bytes. 0 for an invalid index. */
DOE_NATIVE_EXTENSION size_t doeNativeSnapshotGetMarks(void *snapshot, size_t resource,
    uint8_t *out, size_t capacity);
/* Waits for no work: the caller must have observed completion of every
 * submission that used the slot. */
DOE_NATIVE_EXTENSION void doeNativeSnapshotRelease(void *snapshot);

/* Metal full-copy capture for forked object tables. All sources must belong to
 * the same live device, be unmapped, and have sizes divisible by four. The
 * caller holds the source application at a completed queue boundary. On
 * success, each output owns a distinct buffer with the source size and usage.
 * Copies run on the existing queue without a CPU wait. The caller must
 * observe successful queue completion before publishing the child. Outputs
 * are untouched on refusal or failed submission. The caller retains ownership
 * of the inputs throughout the call and releases the returned buffers. */
DOE_NATIVE_EXTENSION uint32_t doeNativeSnapshotCloneMetalBuffers(WGPUDevice device,
    size_t count, const WGPUBuffer *sources, WGPUBuffer *out);

/* Copy buffers and rebuild dependent bind groups in one held Metal capture.
 * Every bound buffer must appear in buffers. Repeated buffer handles are
 * represented by the same clone with one reference per output. Bindings keep
 * their layout identity, offsets and ranges. Samplers may be shared. Texture
 * views and external textures are refused by this buffer-only capture. */
typedef struct DoeNativeMetalBufferGraph {
    size_t bufferCount;
    const WGPUBuffer *buffers;
    size_t groupCount;
    const WGPUBindGroup *groups;
} DoeNativeMetalBufferGraph;
/* Child outputs are untouched on refusal. On success the caller owns both
 * arrays' handles and must observe successful queue completion before use.
 * Caller keeps all input objects live and holds the source application as
 * for doeNativeSnapshotCloneMetalBuffers. */
DOE_NATIVE_EXTENSION uint32_t doeNativeSnapshotCloneMetalBufferGraph(WGPUDevice device,
    const DoeNativeMetalBufferGraph *graph, WGPUBuffer *childBuffers, WGPUBindGroup *childGroups);
/* Held Metal resource graph. Regular, single-sample 2D textures and their
 * array views may be captured along with buffers and bind groups when their
 * format supports lazy attachment clears. Every
 * view's parent texture must be listed. Surface, imported, transient and
 * combined depth/stencil textures, and swizzled views, are refused. */
typedef struct DoeNativeMetalGraph {
    DoeNativeMetalBufferGraph bufferGraph;
    size_t textureCount;
    const WGPUTexture *textures;
    size_t viewCount;
    const WGPUTextureView *views;
} DoeNativeMetalGraph;
typedef struct DoeNativeMetalGraphOutput {
    WGPUBuffer *buffers;
    WGPUBindGroup *groups;
    WGPUTexture *textures;
    WGPUTextureView *views;
} DoeNativeMetalGraphOutput;
/* One owned reference per output slot. Nothing is published on refusal.
 * As with the buffer graph, wait for successful queue completion before
 * publishing the child object namespace or using the returned resources. */
DOE_NATIVE_EXTENSION uint32_t doeNativeSnapshotCloneMetalGraph(WGPUDevice device,
    const DoeNativeMetalGraph *graph, const DoeNativeMetalGraphOutput *child);

/* Restore captured Metal 2D textures in place into existing live textures on
 * the same device at a completed queue boundary, without requiring CopySrc or
 * CopyDst usage flags. Each source/destination pair must match in format,
 * dimensions, array layers, mip levels, and sample count (1), and must not be
 * surface, imported/shared, or transient textures. Arrays must be disjoint
 * with unique destinations. On refusal, every destination is untouched. */
DOE_NATIVE_EXTENSION uint32_t doeNativeSnapshotRestoreMetalTextures(WGPUDevice device,
    size_t count, const WGPUTexture *sources, const WGPUTexture *destinations);

/* Restore captured Metal buffers in place into existing live buffers on the
 * same device at a completed queue boundary, without requiring CopySrc or
 * CopyDst usage flags. All sources and destinations must be alive, unmapped,
 * have non-zero sizes divisible by four, and match per-pair sizes. Arrays must
 * be disjoint with unique destinations. On refusal, every destination is
 * untouched. */
DOE_NATIVE_EXTENSION uint32_t doeNativeSnapshotRestoreMetalBuffers(WGPUDevice device,
    size_t count, const WGPUBuffer *sources, const WGPUBuffer *destinations);
/* Share settled Metal buffer contents read-only with another device of the
 * same Metal GPU. Each output is a buffer on destination backed by the same
 * native allocation as its source: no bytes are copied and no new allocation
 * is made. Both the source and the shared buffer are sealed: CopyDst leaves
 * their usage, so queue writes, copies and clears into them are refused, and
 * binding either as writable storage is refused. Sources must belong to
 * source, be unmapped, distinct, initialized, and have no map or query-resolve
 * usage; source's queue must be settled. On refusal neither device changes and
 * outputs are untouched. Each owner releases or destroys its buffer
 * independently; the allocation lives until the last one does. */
DOE_NATIVE_EXTENSION uint32_t doeNativeShareMetalBuffers(WGPUDevice source, WGPUDevice destination,
    size_t count, const WGPUBuffer *sources, WGPUBuffer *shared);
/* Gives up each destination's own allocation for the matching source's, in
 * place: the destination handle, and every bind group already made from it,
 * now reads the source's allocation. Both devices must be Metal, distinct and
 * settled. Each pair must be sealable, unsealed on the destination side, equal
 * in size, on different allocations and byte-for-byte identical; otherwise
 * nothing changes and 0 is returned. On success both sides are sealed as with
 * doeNativeShareMetalBuffers and each destination's former allocation is
 * released. */
DOE_NATIVE_EXTENSION uint32_t doeNativeAdoptSharedMetalBuffers(WGPUDevice source, WGPUDevice destination,
    size_t count, const WGPUBuffer *sources, const WGPUBuffer *destinations);
/* Identity of a Metal buffer's native allocation, or 0. Equal values mean one
 * allocation; the value is not a handle and must not be dereferenced. */
DOE_NATIVE_EXTENSION uintptr_t doeNativeMetalBufferAllocation(WGPUBuffer buffer);
/* Opt in to shared uploads: sha256 holds count 32-byte SHA-256 hashes. From
 * then on a queue write that fills a whole Metal buffer of at least 64 KiB
 * with listed bytes shares one allocation with every other buffer, on any
 * device of the same GPU, that uploaded the same bytes; a later uploader's own
 * allocation is released unwritten. Sharers are sealed as with
 * doeNativeShareMetalBuffers, and a later write gives the writer a private
 * copy, whether or not anyone else still shares the allocation. count 0 stops new sharing. The environment variable
 * DOE_SHARED_UPLOAD_LIST may name a file of hex hashes instead. */
DOE_NATIVE_EXTENSION void doeNativeShareListedUploads(const uint8_t *sha256, size_t count);
/* Buffers that became the shared allocation, later buffers that joined one, and their bytes. */
DOE_NATIVE_EXTENSION void doeNativeSharedUploadCounts(uint64_t *offered, uint64_t *adopted, uint64_t *adopted_bytes);
#ifdef __cplusplus
}
#endif
#endif
