// Integration and fail-closed tests for browser/chromium/bridge/js-webgpu-shim.c.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serveNativeAbiSocket } from './native-abi-bridge.js';
import { createGPU } from './provider.js';
import { skipReason } from './tests/frontend-fixture.js';
import { testUnless } from './tests/test-unless.js';
import { withOwnAdapter } from './tests/open-device.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');

const PROBE_C_SOURCE = `
#include "js-webgpu-shim.h"
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct probe_state {
    WGPUAdapter adapter;
    WGPUDevice device;
    WGPUMapAsyncStatus map_status;
    WGPUErrorType scope_err;
} probe_state;

static void on_adapter(WGPURequestAdapterStatus st, WGPUAdapter a, WGPUStringView msg, void *u1, void *u2) {
    (void)msg; (void)u2;
    assert(st == WGPURequestAdapterStatus_Success && a);
    ((probe_state *)u1)->adapter = a;
}
static void on_device(WGPURequestDeviceStatus st, WGPUDevice d, WGPUStringView msg, void *u1, void *u2) {
    (void)msg; (void)u2;
    assert(st == WGPURequestDeviceStatus_Success && d);
    ((probe_state *)u1)->device = d;
}
static void on_map(WGPUMapAsyncStatus st, WGPUStringView msg, void *u1, void *u2) {
    (void)msg; (void)u2;
    ((probe_state *)u1)->map_status = st;
}
static void on_scope(WGPUPopErrorScopeStatus st, WGPUErrorType type, WGPUStringView msg, void *u1, void *u2) {
    (void)msg; (void)u2;
    assert(st == WGPUPopErrorScopeStatus_Success);
    ((probe_state *)u1)->scope_err = type;
}

int main(int argc, char **argv) {
    const char *mode = argc > 1 ? argv[1] : "run";
    DoeJsChromiumWebGPUProcTable procs;

    if (strcmp(mode, "expect-opt-in-fail") == 0) {
        DoeJsChromiumShimStatus st = doeJsChromiumGetProcTable(&procs, sizeof(procs));
        assert(st == DOE_JS_SHIM_ERR_OPT_IN_REQUIRED);
        assert(procs.createInstance == NULL);
        assert(doeJsChromiumCreateInstance(NULL) == NULL);
        printf("PASS opt-in-fail: %s\\n", doeJsChromiumLastError());
        return 0;
    }
    if (strcmp(mode, "expect-host-fail") == 0) {
        DoeJsChromiumShimStatus st = doeJsChromiumGetProcTable(&procs, sizeof(procs));
        assert(st == DOE_JS_SHIM_OK);
        assert(procs.createInstance != NULL);
        WGPUInstance inst = procs.createInstance(NULL);
        assert(inst == NULL);
        printf("PASS host-fail: %s\\n", doeJsChromiumLastError());
        return 0;
    }

    const size_t original_size = offsetof(DoeJsChromiumWebGPUProcTable, deviceCreateSampler);
    memset(&procs, 0x5a, sizeof(procs));
    assert(doeJsChromiumGetProcTable(&procs, original_size) == DOE_JS_SHIM_OK);
    assert(procs.abi_version == 1 && procs.struct_size == original_size && procs.bindGroupRelease);
    for (size_t i = original_size; i < sizeof(procs); ++i) assert(((unsigned char *)&procs)[i] == 0x5a);
    assert(doeJsChromiumGetProcTable(&procs, original_size + 1) == DOE_JS_SHIM_ERR_INVALID_ARGS);
    assert(doeJsChromiumGetProcTable(&procs, sizeof(procs)) == DOE_JS_SHIM_OK);
    assert(procs.abi_version == 2 && procs.struct_size == sizeof(procs));
    assert(procs.deviceCreateSampler && procs.bufferWriteMappedRange);
    assert(procs.getProcAddress((WGPUStringView){"wgpuCreateInstance", WGPU_STRLEN}) == (WGPUProc)procs.createInstance);
    WGPUInstance inst = procs.createInstance(NULL);
    assert(inst != NULL);

    char identity[64] = {0};
    assert(doeJsChromiumVerifyInstanceIdentity(inst, identity, sizeof(identity)));
    assert(strcmp(identity, "doe-js") == 0);

    probe_state s = {0};
    WGPURequestAdapterOptions aopts = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    aopts.forceFallbackAdapter = WGPU_TRUE;
    procs.instanceRequestAdapter(inst, &aopts, (WGPURequestAdapterCallbackInfo){
        .mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_adapter, .userdata1 = &s,
    });
    assert(s.adapter != NULL);

    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
    assert(procs.adapterGetInfo(s.adapter, &info) == WGPUStatus_Success);
    assert(info.vendor.length == 6 && memcmp(info.vendor.data, "doe-js", 6) == 0);
    procs.adapterInfoFreeMembers(info);

    procs.adapterRequestDevice(s.adapter, NULL, (WGPURequestDeviceCallbackInfo){
        .mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_device, .userdata1 = &s,
    });
    assert(s.device != NULL);
    WGPUQueue queue = procs.deviceGetQueue(s.device);
    assert(queue != NULL);

    const char *wgsl =
        "@group(0) @binding(0) var<storage, read> src: array<u32>;\\n"
        "@group(0) @binding(1) var<storage, read_write> dst: array<u32>;\\n"
        "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {\\n"
        "  dst[gid.x] = src[gid.x] + 100u;\\n"
        "}\\n";
    WGPUShaderSourceWGSL wgsl_src = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl_src.code = (WGPUStringView){wgsl, WGPU_STRLEN};
    WGPUShaderModule shader = procs.deviceCreateShaderModule(s.device, &(WGPUShaderModuleDescriptor){
        .nextInChain = &wgsl_src.chain,
    });
    WGPUComputePipelineDescriptor cp_desc = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    cp_desc.compute.module = shader;
    WGPUComputePipeline pipe = procs.deviceCreateComputePipeline(s.device, &cp_desc);
    WGPUBindGroupLayout bgl = procs.computePipelineGetBindGroupLayout(pipe, 0);

    WGPUBuffer src_buf = procs.deviceCreateBuffer(s.device, &(WGPUBufferDescriptor){
        .size = 16, .usage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst,
    });
    WGPUBuffer dst_buf = procs.deviceCreateBuffer(s.device, &(WGPUBufferDescriptor){
        .size = 16, .usage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc,
    });
    WGPUBuffer read_buf = procs.deviceCreateBuffer(s.device, &(WGPUBufferDescriptor){
        .size = 16, .usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst,
    });

    const uint32_t input[4] = {1, 2, 3, 4};
    procs.queueWriteBuffer(queue, src_buf, 0, input, sizeof(input));
    WGPUBindGroupEntry bg_entries[2] = {
        {.binding = 0, .buffer = src_buf, .size = WGPU_WHOLE_SIZE},
        {.binding = 1, .buffer = dst_buf, .size = WGPU_WHOLE_SIZE},
    };
    WGPUBindGroup bg = procs.deviceCreateBindGroup(s.device, &(WGPUBindGroupDescriptor){
        .layout = bgl, .entryCount = 2, .entries = bg_entries,
    });

    WGPUCommandEncoder enc = procs.deviceCreateCommandEncoder(s.device, NULL);
    WGPUComputePassEncoder pass = procs.commandEncoderBeginComputePass(enc, NULL);
    procs.computePassEncoderSetPipeline(pass, pipe);
    procs.computePassEncoderSetBindGroup(pass, 0, bg, 0, NULL);
    procs.computePassEncoderDispatchWorkgroups(pass, 4, 1, 1);
    procs.computePassEncoderEnd(pass);
    procs.computePassEncoderRelease(pass);
    procs.commandEncoderCopyBufferToBuffer(enc, dst_buf, 0, read_buf, 0, 16);
    WGPUCommandBuffer cmd = procs.commandEncoderFinish(enc, NULL);
    procs.commandEncoderRelease(enc);
    procs.queueSubmit(queue, 1, &cmd);
    procs.commandBufferRelease(cmd);

    WGPUFuture mf = procs.bufferMapAsync(read_buf, WGPUMapMode_Read, 0, 16, (WGPUBufferMapCallbackInfo){
        .mode = WGPUCallbackMode_WaitAnyOnly, .callback = on_map, .userdata1 = &s,
    });
    WGPUFutureWaitInfo mw = {.future = mf};
    assert(procs.instanceWaitAny(inst, 1, &mw, UINT64_C(5000000000)) == WGPUWaitStatus_Success);
    assert(mw.completed && s.map_status == WGPUMapAsyncStatus_Success);

    uint32_t copied[4] = {0};
    assert(procs.bufferReadMappedRange(read_buf, 0, copied, sizeof(copied)) == WGPUStatus_Success);
    WGPUSampler sampler = procs.deviceCreateSampler(s.device, NULL);
    assert(sampler);
    procs.samplerSetLabel(sampler, (WGPUStringView){"probe", WGPU_STRLEN});
    procs.samplerRelease(sampler);
    const uint32_t *out = (const uint32_t *)procs.bufferGetConstMappedRange(read_buf, 0, 16);
    assert(out && out[0] == 101 && out[1] == 102 && out[2] == 103 && out[3] == 104);
    assert(memcmp(copied, out, sizeof(copied)) == 0);
    procs.bufferUnmap(read_buf);

    procs.devicePushErrorScope(s.device, WGPUErrorFilter_Validation);
    WGPUFuture sf = procs.devicePopErrorScope(s.device, (WGPUPopErrorScopeCallbackInfo){
        .mode = WGPUCallbackMode_WaitAnyOnly, .callback = on_scope, .userdata1 = &s,
    });
    WGPUFutureWaitInfo sw = {.future = sf};
    assert(procs.instanceWaitAny(inst, 1, &sw, UINT64_C(5000000000)) == WGPUWaitStatus_Success);
    assert(s.scope_err == WGPUErrorType_NoError);

    procs.bindGroupRelease(bg);
    procs.bindGroupLayoutRelease(bgl);
    procs.computePipelineRelease(pipe);
    procs.shaderModuleRelease(shader);
    procs.bufferRelease(src_buf);
    procs.bufferRelease(dst_buf);
    procs.bufferRelease(read_buf);
    procs.queueRelease(queue);
    procs.deviceRelease(s.device);
    procs.adapterRelease(s.adapter);
    procs.instanceRelease(inst);
    printf("PASS chromium-shim identity=%s\\n", identity);
    return 0;
}
`;

function compileProbeBinary(stage) {
  const cc = process.env.CC || 'cc';
  const probeSource = join(stage, 'probe.c');
  const probeBin = join(stage, 'chromium_shim_probe');
  writeFileSync(probeSource, PROBE_C_SOURCE);
  execFileSync(cc, [
    '-std=c11',
    '-O2',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-D_POSIX_C_SOURCE=200809L',
    '-I', join(REPO_ROOT, 'runtime/vendor/webgpu-headers'),
    '-I', join(REPO_ROOT, 'runtime/js'),
    '-I', join(REPO_ROOT, 'browser/chromium/bridge'),
    probeSource,
    join(REPO_ROOT, 'runtime/js/native-abi.c'),
    join(REPO_ROOT, 'runtime/js/native-resources-abi.c'),
    join(REPO_ROOT, 'browser/chromium/bridge/js-webgpu-shim.c'),
    '-o', probeBin,
  ], { stdio: 'inherit' });
  return probeBin;
}

/** Run the probe in one mode. `hostSocket` is the path of the JavaScript host, if there is one. */
function runProbe(probe, mode, provider, hostSocket) {
  const env = { ...process.env, DOE_CHROMIUM_WEBGPU_PROVIDER: provider, DOE_JS_WEBGPU_HOST_SOCK: hostSocket };
  for (const name of Object.keys(env)) if (env[name] === undefined) delete env[name];
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(probe, [mode], { env }, (error, stdout, stderr) => {
      if (error) rejectPromise(Object.assign(error, { stdout, stderr }));
      else resolvePromise(stdout);
    });
  });
}

/** Serve the JavaScript host on a socket while `run(path)` runs. Returns what the host counted, for each connection. */
async function withHost(stage, options, run) {
  const path = join(stage, 'host.sock');
  const sessions = [];
  const server = createServer(socket => {
    const session = serveNativeAbiSocket(socket, options);
    session.catch(() => {}); // a refused client ends its session with an error; whoever awaits the session still sees it
    sessions.push(session);
  });
  await new Promise(resolvePromise => server.listen(path, resolvePromise));
  try {
    await run(path);
  } finally {
    await new Promise(resolvePromise => server.close(resolvePromise));
  }
  return sessions;
}

const stage = mkdtempSync(join(tmpdir(), 'doe-chromium-shim-'));
const probe = compileProbeBinary(stage);
after(() => rmSync(stage, { recursive: true, force: true }));

test('the Chromium shim refuses to start unless the JavaScript provider was asked for', async () => {
  for (const provider of [undefined, 'doe-c', 'dawn']) {
    assert.match(await runProbe(probe, 'expect-opt-in-fail', provider), /PASS opt-in-fail: opt_in_required/);
  }
});

test('the Chromium shim creates no instance without a JavaScript host', async () => {
  assert.match(await runProbe(probe, 'expect-host-fail', 'doe-js'), /PASS host-fail: missing_js_host_socket/);
  const missing = join(stage, 'missing.sock');
  assert.match(await runProbe(probe, 'expect-host-fail', 'doe-js', missing), /PASS host-fail: js_host_connect_failed/);
});

test('the Chromium shim refuses a host that says it is another provider', async () => {
  await withHost(stage, { createGpu: createGPU, providerIdentity: 'doe-c' }, async path => {
    assert.match(await runProbe(probe, 'expect-host-fail', 'doe-js', path), /PASS host-fail: provider_identity_mismatch/);
  });
});

testUnless(skipReason())('the Chromium shim computes on the JavaScript host', async () => {
  const host = { createGpu: () => withOwnAdapter(createGPU()), providerIdentity: 'doe-js' };
  const [session] = await withHost(stage, host, async path => {
    assert.match(await runProbe(probe, 'run', 'doe-js', path), /PASS chromium-shim identity=doe-js/);
  });
  const { objectsRemaining, futuresRemaining, stats } = await session;
  assert.deepEqual([objectsRemaining, futuresRemaining, stats.submitted], [0, 0, 1]);
});
