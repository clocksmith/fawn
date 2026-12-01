/* SPDX-License-Identifier: MIT */
#include "fawn-command-batch.h"
#include "fawn-command-layout.h"
#include "fawn-command-render.h"

#include <stdbool.h>
#include <stdlib.h>

enum {
    batch_magic = 0x42435746,
    batch_version = 1,
    extended_version = 2,
    max_bytes = 1 << 20,
    max_commands = 4096,
    max_label = 1024,
    header_bytes = 4 * word_bytes,
    max_high_word = 0x1fffff,
    image_buffer_words = 5,
    image_texture_words = 6,
    extent_words = 3,
    timestamp_words = 3,
    aspect_all = 1,
    aspect_stencil_only = 2,
    aspect_depth_only = 3,
};

typedef enum batch_opcode {
    begin_compute = 1,
    end_compute,
    set_pipeline,
    set_bind_group,
    dispatch,
    dispatch_indirect,
    copy_buffer,
    clear_buffer,
    copy_buffer_to_texture,
    copy_texture_to_buffer,
    copy_texture_to_texture,
    resolve_query_set,
} batch_opcode;

typedef enum batch_pass { no_pass, compute_pass, render_pass } batch_pass;

typedef struct command {
    uint32_t opcode;
    byte_span payload;
    WGPUStringView label;
    size_t timestamp_offset;
    void *first;
    void *second;
    FawnRenderResources render;
} command;

static bool is_render(uint32_t opcode)
{
    return opcode >= begin_render && opcode <= scissor_render;
}

static bool advance(byte_span *source, size_t count, byte_span *prefix)
{
    if (count > source->length) return false;
    *prefix = (byte_span){source->data, count};
    source->data += count;
    source->length -= count;
    return true;
}

static bool next_word(byte_span *source, uint32_t *value)
{
    byte_span bytes;
    if (!advance(source, word_bytes, &bytes)) return false;
    *value = word(bytes, 0);
    return true;
}

static bool valid_utf8(const uint8_t *bytes, size_t length)
{
    for (size_t i = 0; i < length;) {
        const uint8_t lead = bytes[i++];
        if (lead < 0x80) continue;
        size_t rest;
        uint8_t lower = 0x80;
        uint8_t upper = 0xbf;
        if (lead >= 0xc2 && lead <= 0xdf) {
            rest = 1;
        } else if (lead >= 0xe0 && lead <= 0xef) {
            rest = 2;
            if (lead == 0xe0) lower = 0xa0;
            if (lead == 0xed) upper = 0x9f;
        } else if (lead >= 0xf0 && lead <= 0xf4) {
            rest = 3;
            if (lead == 0xf0) lower = 0x90;
            if (lead == 0xf4) upper = 0x8f;
        } else {
            return false;
        }
        if (rest > length - i || bytes[i] < lower || bytes[i] > upper) return false;
        ++i;
        for (size_t j = 1; j < rest; ++j, ++i) {
            if ((bytes[i] & 0xc0) != 0x80) return false;
        }
    }
    return true;
}

static bool next_label(byte_span *source, WGPUStringView *label)
{
    uint32_t bytes;
    if (!next_word(source, &bytes) || bytes > max_label) return false;
    const size_t padded = (bytes + word_bytes - 1) / word_bytes * word_bytes;
    byte_span text;
    if (!advance(source, padded, &text) || !valid_utf8(text.data, bytes)) return false;
    for (size_t i = bytes; i < padded; ++i) {
        if (text.data[i] != 0) return false;
    }
    *label = (WGPUStringView){(const char *)text.data, bytes};
    return true;
}

static bool valid_size(byte_span bytes, size_t index)
{
    const uint32_t present = word(bytes, index);
    if (present == 0) return wide_word(bytes, index + 1) == 0;
    return present == 1 && word(bytes, index + 2) <= max_high_word;
}

static bool valid_image_buffer(byte_span bytes, size_t index)
{
    return word(bytes, index) != 0 && word(bytes, index + 2) <= max_high_word;
}

static bool valid_image_texture(byte_span bytes, size_t index)
{
    const uint32_t aspect = word(bytes, index + 5);
    return word(bytes, index) != 0 && aspect >= aspect_all && aspect <= aspect_depth_only;
}

static bool parse_command(byte_span *source, uint32_t version, batch_pass *pass, command *record)
{
    uint32_t opcode;
    uint32_t words;
    const uint32_t last_opcode = version == batch_version ? clear_buffer : resolve_query_set;
    if (!next_word(source, &opcode) || !next_word(source, &words)
        || words > source->length / word_bytes) return false;
    record->opcode = opcode;
    if (!advance(source, (size_t)words * word_bytes, &record->payload)) return false;
    if (is_render(opcode)) {
        if (version < extended_version) return false;
        if (opcode == begin_render) {
            if (*pass != no_pass || !next_label(&record->payload, &record->label)) return false;
            *pass = render_pass;
        } else {
            if (*pass != render_pass) return false;
            if (opcode == end_render) *pass = no_pass;
        }
        return fawnRenderParse((FawnRenderOpcode)opcode, record->payload);
    }
    if (opcode < begin_compute || opcode > last_opcode) return false;
    const byte_span args = record->payload;
    switch ((batch_opcode)record->opcode) {
    case begin_compute: {
        if (*pass != no_pass) return false;
        byte_span suffix = args;
        if (!next_label(&suffix, &record->label)) return false;
        if (suffix.length != 0) {
            if (version == batch_version || suffix.length != timestamp_words * word_bytes
                || word(suffix, 0) == 0
                || (word(suffix, 1) == UINT32_MAX && word(suffix, 2) == UINT32_MAX))
                return false;
            record->timestamp_offset = (args.length - suffix.length) / word_bytes;
        }
        *pass = compute_pass;
        return true;
    }
    case end_compute:
        if (*pass != compute_pass || words != 0) return false;
        *pass = no_pass;
        return true;
    case set_pipeline:
        return *pass == compute_pass && words == 1 && word(args, 0) != 0;
    case set_bind_group:
        return *pass == compute_pass && words >= 3 && words <= 3 + max_offsets && word(args, 2) == words - 3;
    case dispatch:
        return *pass == compute_pass && words == 3;
    case dispatch_indirect:
        return *pass == compute_pass && words == 3 && word(args, 0) != 0 && word(args, 2) <= max_high_word;
    case copy_buffer:
        return *pass == no_pass && words == 9 && word(args, 0) != 0 && word(args, 3) != 0
            && word(args, 2) <= max_high_word && word(args, 5) <= max_high_word && valid_size(args, 6);
    case clear_buffer:
        return *pass == no_pass && words == 6 && word(args, 0) != 0 && word(args, 2) <= max_high_word
            && valid_size(args, 3);
    case copy_buffer_to_texture:
        return *pass == no_pass && words == image_buffer_words + image_texture_words + extent_words
            && valid_image_buffer(args, 0) && valid_image_texture(args, image_buffer_words);
    case copy_texture_to_buffer:
        return *pass == no_pass && words == image_texture_words + image_buffer_words + extent_words
            && valid_image_texture(args, 0) && valid_image_buffer(args, image_texture_words);
    case copy_texture_to_texture:
        return *pass == no_pass && words == 2 * image_texture_words + extent_words
            && valid_image_texture(args, 0) && valid_image_texture(args, image_texture_words);
    case resolve_query_set:
        return *pass == no_pass && words == 6 && word(args, 0) != 0 && word(args, 3) != 0
            && word(args, 5) <= max_high_word;
    }
    return false;
}

static bool resolve_command(command *record, WGPUDevice device, FawnBatchResolve resolve,
    void *context)
{
    const byte_span args = record->payload;
    if (is_render(record->opcode)) {
        return fawnRenderResolve((FawnRenderOpcode)record->opcode, args, &record->render,
            device, resolve, context);
    }
    switch ((batch_opcode)record->opcode) {
    case begin_compute:
        if (!record->timestamp_offset) return true;
        record->first = resolve(context, device, FawnBatchQuerySet, word(args, record->timestamp_offset));
        return record->first != NULL;
    case end_compute:
    case dispatch:
        return true;
    case set_pipeline:
        record->first = resolve(context, device, FawnBatchComputePipeline, word(args, 0));
        return record->first != NULL;
    case set_bind_group:
        if (word(args, 1) == 0) return true;
        record->first = resolve(context, device, FawnBatchBindGroup, word(args, 1));
        return record->first != NULL;
    case copy_buffer:
        record->first = resolve(context, device, FawnBatchBuffer, word(args, 0));
        if (!record->first) return false;
        record->second = resolve(context, device, FawnBatchBuffer, word(args, 3));
        return record->second != NULL;
    case clear_buffer:
    case dispatch_indirect:
        record->first = resolve(context, device, FawnBatchBuffer, word(args, 0));
        return record->first != NULL;
    case copy_buffer_to_texture:
        record->first = resolve(context, device, FawnBatchBuffer, word(args, 0));
        record->second = resolve(context, device, FawnBatchTexture, word(args, image_buffer_words));
        return record->first && record->second;
    case copy_texture_to_buffer:
        record->first = resolve(context, device, FawnBatchTexture, word(args, 0));
        record->second = resolve(context, device, FawnBatchBuffer, word(args, image_texture_words));
        return record->first && record->second;
    case copy_texture_to_texture:
        record->first = resolve(context, device, FawnBatchTexture, word(args, 0));
        record->second = resolve(context, device, FawnBatchTexture, word(args, image_texture_words));
        return record->first && record->second;
    case resolve_query_set:
        record->first = resolve(context, device, FawnBatchQuerySet, word(args, 0));
        record->second = resolve(context, device, FawnBatchBuffer, word(args, 3));
        return record->first && record->second;
    }
    return false;
}

static WGPUTexelCopyBufferInfo copy_buffer_info(byte_span args, size_t start, WGPUBuffer buffer)
{
    return (WGPUTexelCopyBufferInfo){
        .buffer = buffer,
        .layout = {
            .offset = wide_word(args, start + 1),
            .bytesPerRow = word(args, start + 3),
            .rowsPerImage = word(args, start + 4),
        },
    };
}

static WGPUTexelCopyTextureInfo copy_texture_info(byte_span args, size_t start, WGPUTexture texture)
{
    const uint32_t aspect = word(args, start + 5);
    return (WGPUTexelCopyTextureInfo){
        .texture = texture,
        .mipLevel = word(args, start + 1),
        .origin = {word(args, start + 2), word(args, start + 3), word(args, start + 4)},
        .aspect = aspect == aspect_stencil_only ? WGPUTextureAspect_StencilOnly
            : aspect == aspect_depth_only ? WGPUTextureAspect_DepthOnly : WGPUTextureAspect_All,
    };
}

static WGPUExtent3D copy_extent(byte_span args, size_t start)
{
    return (WGPUExtent3D){word(args, start), word(args, start + 1), word(args, start + 2)};
}

static bool supports_command(uint32_t opcode, const FawnBatchProcs *procs)
{
    if (is_render(opcode)) return fawnRenderAvailable((FawnRenderOpcode)opcode, procs->render);
    switch ((batch_opcode)opcode) {
    case copy_buffer_to_texture: return procs->copy_buffer_to_texture != NULL;
    case copy_texture_to_buffer: return procs->copy_texture_to_buffer != NULL;
    case copy_texture_to_texture: return procs->copy_texture_to_texture != NULL;
    case resolve_query_set: return procs->resolve_query_set != NULL;
    case begin_compute:
    case end_compute:
    case set_pipeline:
    case set_bind_group:
    case dispatch:
    case dispatch_indirect:
    case copy_buffer:
    case clear_buffer:
        return true;
    }
    return false;
}

static bool encode_command(const command *record, const FawnBatchProcs *procs,
    WGPUCommandEncoder encoder, WGPUComputePassEncoder *pass, WGPURenderPassEncoder *render)
{
    const byte_span args = record->payload;
    if (is_render(record->opcode)) {
        return fawnRenderEncode((FawnRenderOpcode)record->opcode, args, record->label,
            &record->render, procs->render, encoder, render);
    }
    switch ((batch_opcode)record->opcode) {
    case begin_compute: {
        WGPUComputePassDescriptor descriptor = WGPU_COMPUTE_PASS_DESCRIPTOR_INIT;
        WGPUPassTimestampWrites writes = WGPU_PASS_TIMESTAMP_WRITES_INIT;
        descriptor.label = record->label;
        if (record->timestamp_offset) {
            writes.querySet = record->first;
            writes.beginningOfPassWriteIndex = word(args, record->timestamp_offset + 1);
            writes.endOfPassWriteIndex = word(args, record->timestamp_offset + 2);
            descriptor.timestampWrites = &writes;
        }
        *pass = procs->begin_compute(encoder, &descriptor);
        return *pass != NULL;
    }
    case end_compute:
        procs->end_compute(*pass);
        procs->release_compute(*pass);
        *pass = NULL;
        return true;
    case set_pipeline:
        procs->set_pipeline(*pass, record->first);
        return true;
    case set_bind_group: {
        uint32_t offsets[max_offsets];
        const uint32_t count = word(args, 2);
        for (size_t i = 0; i < count; ++i) offsets[i] = word(args, 3 + i);
        procs->set_bind_group(*pass, word(args, 0), record->first, count, count ? offsets : NULL);
        return true;
    }
    case dispatch:
        procs->dispatch(*pass, word(args, 0), word(args, 1), word(args, 2));
        return true;
    case dispatch_indirect:
        procs->dispatch_indirect(*pass, record->first, wide_word(args, 1));
        return true;
    case copy_buffer: {
        const uint64_t source_offset = wide_word(args, 1);
        const uint64_t destination_offset = wide_word(args, 4);
        uint64_t size = wide_word(args, 7);
        if (word(args, 6) == 0) {
            const uint64_t length = procs->buffer_size(record->first);
            size = source_offset > length ? 0 : length - source_offset;
        }
        procs->copy_buffer(encoder, record->first, source_offset, record->second, destination_offset, size);
        return true;
    }
    case clear_buffer: {
        const uint64_t offset = wide_word(args, 1);
        const uint64_t size = word(args, 3) ? wide_word(args, 4) : WGPU_WHOLE_SIZE;
        procs->clear_buffer(encoder, record->first, offset, size);
        return true;
    }
    case copy_buffer_to_texture: {
        WGPUTexelCopyBufferInfo source = copy_buffer_info(args, 0, record->first);
        WGPUTexelCopyTextureInfo target = copy_texture_info(args, image_buffer_words, record->second);
        const WGPUExtent3D extent = copy_extent(args, image_buffer_words + image_texture_words);
        procs->copy_buffer_to_texture(encoder, &source, &target, &extent);
        return true;
    }
    case copy_texture_to_buffer: {
        WGPUTexelCopyTextureInfo source = copy_texture_info(args, 0, record->first);
        WGPUTexelCopyBufferInfo target = copy_buffer_info(args, image_texture_words, record->second);
        const WGPUExtent3D extent = copy_extent(args, image_texture_words + image_buffer_words);
        procs->copy_texture_to_buffer(encoder, &source, &target, &extent);
        return true;
    }
    case copy_texture_to_texture: {
        WGPUTexelCopyTextureInfo source = copy_texture_info(args, 0, record->first);
        WGPUTexelCopyTextureInfo target = copy_texture_info(args, image_texture_words, record->second);
        const WGPUExtent3D extent = copy_extent(args, 2 * image_texture_words);
        procs->copy_texture_to_texture(encoder, &source, &target, &extent);
        return true;
    }
    case resolve_query_set:
        procs->resolve_query_set(encoder, record->first, word(args, 1), word(args, 2),
            record->second, wide_word(args, 4));
        return true;
    }
    return false;
}

FawnBatchStatus fawnEncodeCommandBatch(const uint8_t *packet, size_t length, WGPUDevice device,
    const FawnBatchProcs *procs, FawnBatchResolve resolve, void *context, WGPUCommandBuffer *out)
{
    if (!device || !procs || !resolve || !out || !procs->create_encoder || !procs->begin_compute
        || !procs->end_compute || !procs->release_compute || !procs->set_pipeline
        || !procs->set_bind_group || !procs->dispatch || !procs->dispatch_indirect
        || !procs->copy_buffer || !procs->clear_buffer || !procs->buffer_size
        || !procs->finish || !procs->release_encoder) return FawnBatchProviderFailed;
    if (!packet || length < header_bytes || length > max_bytes || length % word_bytes)
        return FawnBatchInvalidPacket;

    byte_span bytes = {packet, length};
    if (word(bytes, 0) != batch_magic || word(bytes, 2) != length) return FawnBatchInvalidPacket;
    const uint32_t version = word(bytes, 1);
    if (version != batch_version && version != extended_version) return FawnBatchUnsupportedVersion;
    const size_t count = word(bytes, 3);
    bytes.data += header_bytes;
    bytes.length -= header_bytes;
    WGPUCommandEncoderDescriptor encoder_desc = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
    WGPUCommandBufferDescriptor finish_desc = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
    if (count > max_commands || !next_label(&bytes, &encoder_desc.label)
        || !next_label(&bytes, &finish_desc.label) || count > bytes.length / (2 * word_bytes))
        return FawnBatchInvalidPacket;

    command *commands = count ? calloc(count, sizeof(*commands)) : NULL;
    if (count && !commands) return FawnBatchAllocationFailed;
    FawnBatchStatus status = FawnBatchInvalidPacket;
    batch_pass current_pass = no_pass;
    for (size_t i = 0; i < count; ++i) {
        if (!parse_command(&bytes, version, &current_pass, &commands[i])) goto done;
    }
    if (current_pass != no_pass || bytes.length != 0) goto done;
    status = FawnBatchProviderFailed;
    for (size_t i = 0; i < count; ++i) {
        if (!supports_command(commands[i].opcode, procs)) goto done;
    }
    status = FawnBatchUnknownResource;
    for (size_t i = 0; i < count; ++i) {
        if (!resolve_command(&commands[i], device, resolve, context)) goto done;
    }

    status = FawnBatchProviderFailed;
    WGPUCommandEncoder encoder = procs->create_encoder(device, &encoder_desc);
    if (!encoder) goto done;
    WGPUComputePassEncoder pass = NULL;
    WGPURenderPassEncoder render = NULL;
    bool ready = true;
    for (size_t i = 0; ready && i < count; ++i) {
        ready = encode_command(&commands[i], procs, encoder, &pass, &render);
    }
    if (pass) procs->release_compute(pass);
    if (render) procs->render->release(render);
    if (ready) {
        WGPUCommandBuffer result = procs->finish(encoder, &finish_desc);
        if (result) {
            *out = result;
            status = FawnBatchSuccess;
        }
    }
    procs->release_encoder(encoder);
done:
    free(commands);
    return status;
}
