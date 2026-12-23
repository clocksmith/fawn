/* SPDX-License-Identifier: MIT
 * Public-ABI control of the Vulkan program journal: the exact rows, in order,
 * for an ordinary dispatch, a GPU-recorded program, a host replay, a direct
 * draw, a copy and an indirect dispatch, with the WGSL and SPIR-V they name.
 * The path is read once, so a process that started without it writes nothing. */
#include "consumer.h"
#include "doe_native_programs.h"
#include "../../common/include/doe_sha256.h"
#include <sys/wait.h>
#include <unistd.h>

#define JOURNAL "DOE_PROGRAM_IDENTITY_TRACE_PATH"
enum { WORDS = 64, BYTES = WORDS * 4, IMAGE = 8, ROW_BYTES = 256, PATH_BYTES = 4096 };

static const char *const compute_code =
    "@group(0) @binding(0) var<storage, read> input: array<u32>;\n"
    "@group(0) @binding(1) var<storage, read_write> output: array<u32>;\n"
    "@compute @workgroup_size(16) fn triple(@builtin(global_invocation_id) id: vec3u) {\n"
    "  output[id.x] = input[id.x] * 3u + 1u;\n"
    "}\n";
static const char *const render_code =
    "@vertex fn corner(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {\n"
    "  var points = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));\n"
    "  return vec4f(points[index], 0.0, 1.0);\n"
    "}\n"
    "@fragment fn red() -> @location(0) vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }\n";

typedef struct compute_fixture {
    WGPUComputePipeline pipeline;
    WGPUBuffer input, output, readback, arguments;
    WGPUBindGroup group;
} compute_fixture;

static WGPUCommandBuffer record_dispatch(state *s, const compute_fixture *f)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    dispatch(encoder, f->pipeline, f->group);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, f->output, 0, f->readback, 0, BYTES);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    wgpuCommandEncoderRelease(encoder);
    assert(commands);
    return commands;
}

static void expect_output(state *s, const compute_fixture *f)
{
    const uint32_t *words = map(s, f->readback, BYTES);
    for (uint32_t i = 0; i < WORDS; ++i) assert(words[i] == (i + 7u) * 3u + 1u);
    wgpuBufferUnmap(f->readback);
}

static void run_program(state *s, const compute_fixture *f, void *program, unsigned runs)
{
    assert(program);
    for (unsigned i = 0; i < runs; ++i) {
        assert(doeNativeComputeProgramSubmit(program) == 1);
        expect_output(s, f);
    }
    doeNativeComputeProgramRelease(program);
}

static void run_compute(state *s)
{
    compute_fixture f = {.pipeline = pipeline(s, compute_code)};
    f.input = buffer(s, BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
    f.output = buffer(s, BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    f.readback = buffer(s, BYTES, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    f.arguments = buffer(s, 12, WGPUBufferUsage_Indirect | WGPUBufferUsage_CopyDst);
    WGPUBindGroupEntry entries[2] = {{.binding = 0, .buffer = f.input, .size = BYTES},
        {.binding = 1, .buffer = f.output, .size = BYTES}};
    f.group = group(s, f.pipeline, entries, 2);
    uint32_t input[WORDS];
    for (uint32_t i = 0; i < WORDS; ++i) input[i] = i + 7u;
    wgpuQueueWriteBuffer(s->queue, f.input, 0, input, sizeof(input));
    const uint32_t workgroups[3] = {4, 1, 1};
    wgpuQueueWriteBuffer(s->queue, f.arguments, 0, workgroups, sizeof(workgroups));

    WGPUCommandBuffer commands = record_dispatch(s, &f);
    wgpuQueueSubmit(s->queue, 1, &commands);
    wgpuCommandBufferRelease(commands);
    expect_output(s, &f);

    commands = record_dispatch(s, &f);
    run_program(s, &f, doeNativeComputeProgramPrepare(s->queue, commands), 2);
    wgpuCommandBufferRelease(commands);
    commands = record_dispatch(s, &f);
    run_program(s, &f, doeNativeComputeProgramPrepareHostReplay(s->queue, commands), 1);
    wgpuCommandBufferRelease(commands);

    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, f.pipeline);
    wgpuComputePassEncoderSetBindGroup(pass, 0, f.group, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroupsIndirect(pass, f.arguments, 0);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    submit(s, encoder);
    encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, f.output, 0, f.readback, 0, BYTES);
    submit(s, encoder);
    expect_output(s, &f);

    wgpuBindGroupRelease(f.group);
    wgpuBufferRelease(f.arguments);
    wgpuBufferRelease(f.readback);
    wgpuBufferRelease(f.output);
    wgpuBufferRelease(f.input);
    wgpuComputePipelineRelease(f.pipeline);
}

/* One direct and one indexed draw; the image is read back in a second submission. */
static void run_render(state *s)
{
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){render_code, WGPU_STRLEN};
    WGPUShaderModuleDescriptor module_descriptor = {.nextInChain = &source.chain};
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(s->device, &module_descriptor);
    WGPUColorTargetState color = {.format = WGPUTextureFormat_RGBA8Unorm, .writeMask = WGPUColorWriteMask_All};
    WGPUFragmentState fragment = {.module = module, .targetCount = 1, .targets = &color};
    WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    descriptor.vertex.module = module;
    descriptor.fragment = &fragment;
    WGPURenderPipeline render = wgpuDeviceCreateRenderPipeline(s->device, &descriptor);
    wgpuShaderModuleRelease(module);
    WGPUTextureDescriptor image_descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    image_descriptor.format = WGPUTextureFormat_RGBA8Unorm;
    image_descriptor.size = (WGPUExtent3D){IMAGE, IMAGE, 1};
    image_descriptor.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
    WGPUTexture image = wgpuDeviceCreateTexture(s->device, &image_descriptor);
    WGPUTextureView view = wgpuTextureCreateView(image, NULL);
    WGPUBuffer indices = buffer(s, 12, WGPUBufferUsage_Index | WGPUBufferUsage_CopyDst);
    WGPUBuffer readback = buffer(s, ROW_BYTES * IMAGE, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    assert(render && image && view);
    const uint32_t order[3] = {0, 1, 2};
    wgpuQueueWriteBuffer(s->queue, indices, 0, order, sizeof(order));

    WGPURenderPassColorAttachment attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    attachment.view = view;
    attachment.loadOp = WGPULoadOp_Clear;
    attachment.storeOp = WGPUStoreOp_Store;
    WGPURenderPassDescriptor pass_descriptor = {.colorAttachmentCount = 1, .colorAttachments = &attachment};
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &pass_descriptor);
    wgpuRenderPassEncoderSetPipeline(pass, render);
    wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
    wgpuRenderPassEncoderSetIndexBuffer(pass, indices, WGPUIndexFormat_Uint32, 0, 12);
    wgpuRenderPassEncoderDrawIndexed(pass, 3, 1, 0, 0, 0);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    submit(s, encoder);
    work_done(s);
    encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    texture_to_buffer(encoder, image, readback, 0, IMAGE, IMAGE);
    submit(s, encoder);
    const unsigned char *pixels = map(s, readback, ROW_BYTES * IMAGE);
    for (size_t y = 0; y < IMAGE; ++y)
        for (size_t x = 0; x < IMAGE; ++x)
            assert(!memcmp(pixels + y * ROW_BYTES + x * 4, (const unsigned char[]){255, 0, 0, 255}, 4));
    wgpuBufferUnmap(readback);

    wgpuBufferRelease(readback);
    wgpuBufferRelease(indices);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(image);
    wgpuRenderPipelineRelease(render);
}

static void run_all(void)
{
    state s = {0};
    consumer_init(&s);
    run_compute(&s);
    run_render(&s);
    consumer_finish(&s);
}

static char *read_file(const char *path, size_t *size)
{
    FILE *file = fopen(path, "rb");
    assert(file && fseek(file, 0, SEEK_END) == 0);
    const long length = ftell(file);
    assert(length >= 0 && fseek(file, 0, SEEK_SET) == 0);
    char *bytes = malloc((size_t)length + 1);
    assert(bytes && fread(bytes, 1, (size_t)length, file) == (size_t)length);
    bytes[length] = 0;
    assert(fclose(file) == 0);
    *size = (size_t)length;
    return bytes;
}

/* Copies the 64 hex digits of a field. */
static void hash_field(const char *row, const char *name, char out[65])
{
    char key[64];
    assert(snprintf(key, sizeof(key), "\"%s\":\"", name) < (int)sizeof(key));
    const char *value = strstr(row, key);
    assert(value && strlen(value + strlen(key)) > 64 && value[strlen(key) + 64] == '"');
    memcpy(out, value + strlen(key), 64);
    out[64] = 0;
}

static void expect_text(const char *row, const char *text)
{
    if (strstr(row, text)) return;
    fprintf(stderr, "missing %s in %s\n", text, row);
    abort();
}

/* The stage's WGSL is the source given and its SPIR-V file has the named hash. */
static void expect_stage(const char *directory, const char *row, const char *source, const char *wgsl_field,
    const char *hash_name, const char *file_name)
{
    uint8_t digest[32];
    char expected[65], actual[65], path[PATH_BYTES], text[256];
    doe_common_sha256(source, strlen(source), digest);
    doe_common_sha256_hex(digest, expected);
    hash_field(row, wgsl_field, actual);
    assert(!strcmp(expected, actual));
    hash_field(row, hash_name, actual);
    assert(snprintf(text, sizeof(text), "\"%s\":\"doe-native-vulkan-%s.spv\"", file_name, actual) < (int)sizeof(text));
    expect_text(row, text);
    assert(snprintf(path, sizeof(path), "%s/doe-native-vulkan-%s.spv", directory, actual) < (int)sizeof(path));
    size_t size;
    char *spirv = read_file(path, &size);
    static const unsigned char magic[4] = {0x03, 0x02, 0x23, 0x07};
    assert(size > 20 && !memcmp(spirv, magic, sizeof(magic)));
    doe_common_sha256(spirv, size, digest);
    doe_common_sha256_hex(digest, expected);
    assert(!strcmp(expected, actual));
    free(spirv);
}

static void expect_dispatch(const char *directory, const char *row)
{
    expect_stage(directory, row, compute_code, "wgslSha256", "backendArtifactSha256", "backendArtifactFile");
    expect_text(row, "\"entryPoint\":\"triple\",\"workgroups\":[4,1,1],\"repeatIndex\":0,\"descriptorHash\":");
    expect_text(row, ",\"bindingCount\":2,\"bindingResourceHash\":");
}

static void expect_rows(const char *directory, char *journal)
{
    static const char *const events[] = {
        "dispatch_encoded", "submission_succeeded",                             /* Ordinary. */
        "dispatch_encoded", "compute_program_prepared",                         /* GPU-recorded. */
        "compute_program_submitted", "compute_program_submitted",
        "dispatch_encoded", "submission_succeeded",                             /* Host replay. */
        "submission_succeeded", "submission_succeeded",                         /* Indirect, copy. */
        "render_draw_executed", "submission_succeeded"};                        /* Draw, image copy. */
    enum { ROWS = sizeof(events) / sizeof(events[0]) };
    char *rows[ROWS];
    size_t count = 0;
    for (char *row = strtok(journal, "\n"); row; row = strtok(NULL, "\n")) {
        if (count == ROWS) fprintf(stderr, "unexpected row %s\n", row);
        assert(count < ROWS);
        rows[count++] = row;
    }
    for (size_t i = 0; i < count; ++i) {
        char prefix[256];
        assert(snprintf(prefix, sizeof(prefix), "{\"schemaVersion\":1,\"traceKind\":\"doe_native_program_identity_v1\","
            "\"event\":\"%s\",\"processId\":%ld,\"sequence\":%zu,\"backend\":\"doe_vulkan\"", events[i], (long)getpid(),
            i + 1) < (int)sizeof(prefix));
        if (strncmp(rows[i], prefix, strlen(prefix))) fprintf(stderr, "row %zu is %s\n", i + 1, rows[i]);
        assert(!strncmp(rows[i], prefix, strlen(prefix)) && rows[i][strlen(rows[i]) - 1] == '}');
    }
    assert(count == ROWS);
    expect_dispatch(directory, rows[0]);
    expect_dispatch(directory, rows[2]);
    expect_dispatch(directory, rows[6]);
    expect_text(rows[3], ",\"dispatchCount\":1,\"submissionIndex\":0}");
    expect_text(rows[4], ",\"dispatchCount\":1,\"submissionIndex\":1}");
    expect_text(rows[5], ",\"dispatchCount\":1,\"submissionIndex\":2}");
    const char *draw = rows[10];
    expect_stage(directory, draw, render_code, "vertexWgslSha256", "vertexBackendArtifactSha256",
        "vertexBackendArtifactFile");
    expect_stage(directory, draw, render_code, "fragmentWgslSha256", "fragmentBackendArtifactSha256",
        "fragmentBackendArtifactFile");
    expect_text(draw, "\"completion\":\"internal_submit_and_wait_succeeded\"");
    expect_text(draw, "\"vertexEntryPoint\":\"corner\",\"fragmentEntryPoint\":\"red\",\"drawKind\":\"draw\",\"args\":[3,1,0,0]}");
}

static void remove_artifact(const char *directory, const char *row, const char *hash_name)
{
    char hash[65], path[PATH_BYTES];
    hash_field(row, hash_name, hash);
    assert(snprintf(path, sizeof(path), "%s/doe-native-vulkan-%s.spv", directory, hash) < (int)sizeof(path));
    assert(unlink(path) == 0);
}

int main(void)
{
    const char *root = getenv("TMPDIR");
    char directory[PATH_BYTES / 2], path[PATH_BYTES];
    assert(snprintf(directory, sizeof(directory), "%s/doe-journal-XXXXXX", root && *root ? root : "/tmp") <
        (int)sizeof(directory));
    assert(mkdtemp(directory));
    assert(snprintf(path, sizeof(path), "%s/journal.jsonl", directory) < (int)sizeof(path));
    FILE *created = fopen(path, "wbx"); /* The reader creates it; the provider only appends. */
    assert(created && fclose(created) == 0);

    assert(unsetenv(JOURNAL) == 0);
    const pid_t child = fork();
    assert(child >= 0);
    if (!child) {
        run_all();
        assert(setenv(JOURNAL, path, 1) == 0);
        run_all();
        _exit(0);
    }
    int status = 0;
    assert(waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0);
    size_t size;
    char *journal = read_file(path, &size);
    assert(size == 0);
    free(journal);

    assert(setenv(JOURNAL, path, 1) == 0);
    run_all();
    journal = read_file(path, &size);
    char *rows = malloc(size + 1);
    assert(rows);
    memcpy(rows, journal, size + 1);
    expect_rows(directory, rows);
    free(rows);
    remove_artifact(directory, journal, "backendArtifactSha256");
    const char *draw = strstr(journal, "render_draw_executed");
    assert(draw);
    remove_artifact(directory, draw, "vertexBackendArtifactSha256");
    remove_artifact(directory, draw, "fragmentBackendArtifactSha256");
    free(journal);
    assert(unlink(path) == 0 && rmdir(directory) == 0); /* Nothing else was written. */
    printf("PASS public program journal: exact rows and SPIR-V for dispatch, programs and draw; "
        "nothing without the variable %s\n", adapter_class_scope());
    return 0;
}
