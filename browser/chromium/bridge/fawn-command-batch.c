/* SPDX-License-Identifier: MIT */
#include "fawn-command-batch.h"

#include <stdbool.h>
#include <stdlib.h>

enum {
    batch_magic = 0x42435746,
    batch_version = 1,
    max_bytes = 1 << 20,
    max_commands = 4096,
    max_offsets = 64,
    max_label = 1024,
    word_bytes = 4,
    header_bytes = 4 * word_bytes,
    max_high_word = 0x1fffff,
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
} batch_opcode;

typedef struct byte_span {
    const uint8_t *data;
    size_t length;
} byte_span;

typedef struct command {
    batch_opcode opcode;
    byte_span payload;
    WGPUStringView label;
    void *first;
    void *second;
} command;

static uint32_t word(byte_span bytes, size_t index)
{
    const uint8_t *p = bytes.data + index * word_bytes;
    return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

static uint64_t wide_word(byte_span bytes, size_t index)
{
    return word(bytes, index) | (uint64_t)word(bytes, index + 1) << 32;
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

static bool parse_command(byte_span *source, bool *in_pass, command *record)
{
    uint32_t opcode;
    uint32_t words;
    if (!next_word(source, &opcode) || !next_word(source, &words)
        || words > source->length / word_bytes || opcode < begin_compute || opcode > clear_buffer)
        return false;
    record->opcode = (batch_opcode)opcode;
    if (!advance(source, (size_t)words * word_bytes, &record->payload)) return false;
    const byte_span args = record->payload;
    switch (record->opcode) {
    case begin_compute: {
        if (*in_pass) return false;
        byte_span label = args;
        if (!next_label(&label, &record->label) || label.length != 0) return false;
        *in_pass = true;
        return true;
    }
    case end_compute:
        if (!*in_pass || words != 0) return false;
        *in_pass = false;
        return true;
    case set_pipeline:
        return *in_pass && words == 1 && word(args, 0) != 0;
    case set_bind_group:
        return *in_pass && words >= 3 && words <= 3 + max_offsets && word(args, 2) == words - 3;
    case dispatch:
        return *in_pass && words == 3;
    case dispatch_indirect:
        return *in_pass && words == 3 && word(args, 0) != 0 && word(args, 2) <= max_high_word;
    case copy_buffer:
        return !*in_pass && words == 9 && word(args, 0) != 0 && word(args, 3) != 0
            && word(args, 2) <= max_high_word && word(args, 5) <= max_high_word && valid_size(args, 6);
    case clear_buffer:
        return !*in_pass && words == 6 && word(args, 0) != 0 && word(args, 2) <= max_high_word
            && valid_size(args, 3);
    }
    return false;
}

static bool resolve_command(command *record, WGPUDevice device, FawnBatchResolve resolve,
    void *context)
{
    const byte_span args = record->payload;
    switch (record->opcode) {
    case begin_compute:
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
    }
    return false;
}

static bool encode_command(const command *record, const FawnBatchProcs *procs,
    WGPUCommandEncoder encoder, WGPUComputePassEncoder *pass)
{
    const byte_span args = record->payload;
    switch (record->opcode) {
    case begin_compute: {
        WGPUComputePassDescriptor descriptor = WGPU_COMPUTE_PASS_DESCRIPTOR_INIT;
        descriptor.label = record->label;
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
    if (word(bytes, 1) != batch_version) return FawnBatchUnsupportedVersion;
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
    bool in_pass = false;
    for (size_t i = 0; i < count; ++i) {
        if (!parse_command(&bytes, &in_pass, &commands[i])) goto done;
    }
    if (in_pass || bytes.length != 0) goto done;
    status = FawnBatchUnknownResource;
    for (size_t i = 0; i < count; ++i) {
        if (!resolve_command(&commands[i], device, resolve, context)) goto done;
    }

    status = FawnBatchProviderFailed;
    WGPUCommandEncoder encoder = procs->create_encoder(device, &encoder_desc);
    if (!encoder) goto done;
    WGPUComputePassEncoder pass = NULL;
    bool ready = true;
    for (size_t i = 0; ready && i < count; ++i) {
        ready = encode_command(&commands[i], procs, encoder, &pass);
    }
    if (pass) procs->release_compute(pass);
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
