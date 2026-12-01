// SPDX-License-Identifier: MIT
#include <array>
#include <cassert>
#include <chrono>
#include <cstring>
#include <fstream>
#include <iostream>
#include <thread>
#include <utility>
#include <vector>

#include "dawn/native/DawnNative.h"
#include "dawn/wire/WireClient.h"
#include "dawn/wire/WireServer.h"

class Pipe final : public dawn::wire::CommandSerializer {
  public:
    dawn::wire::CommandHandler* peer = nullptr;
    std::optional<std::span<volatile std::byte>> GetCommandSpace(size_t size) override {
        const size_t offset = bytes.size();
        bytes.resize(offset + size);
        return std::span<volatile std::byte>(bytes).subspan(offset, size);
    }
    bool Flush() override {
        if (bytes.empty()) return true;
        auto send = std::exchange(bytes, {});
        return peer->HandleCommands(send);
    }
    size_t GetMaximumAllocationSize() const override { return 1024 * 1024; }
  private:
    std::vector<std::byte> bytes;
};

static bool owns(WGPUDevice device, dawn::wire::FawnBatchObjectKind kind, const void* raw) {
    if (kind == dawn::wire::FawnBatchObjectKind::Device) {
        return raw == device && dawn::native::FawnCanBatchDevice(device);
    }
    if (kind == dawn::wire::FawnBatchObjectKind::Buffer) {
        return dawn::native::FawnOwnsBatchResource(device,
            static_cast<WGPUBuffer>(const_cast<void*>(raw)));
    }
#ifdef FAWN_TEST_CHECKPOINT_TRANSPORT
    if (kind == dawn::wire::FawnBatchObjectKind::Texture) {
        return dawn::native::FawnOwnsBatchResource(device,
            static_cast<WGPUTexture>(const_cast<void*>(raw)));
    }
#endif
    return false;
}

#ifdef FAWN_TEST_CHECKPOINT_TRANSPORT
// A software Vulkan stand-in for the Metal capture callback. The command
// stream, device registry, validation and restore all use the production path.
static bool clone_test_pixel(WGPUDevice device, size_t count,
                             const WGPUTexture* sources, WGPUTexture* clones) {
    const auto& p = dawn::native::GetProcs();
    if (count != 1 || p.textureGetWidth(sources[0]) != 1 ||
        p.textureGetHeight(sources[0]) != 1 || p.textureGetDepthOrArrayLayers(sources[0]) != 1 ||
        p.textureGetFormat(sources[0]) != WGPUTextureFormat_RGBA8Unorm) return false;
    WGPUTextureDescriptor texture = WGPU_TEXTURE_DESCRIPTOR_INIT;
    texture.size = {1, 1, 1};
    texture.format = WGPUTextureFormat_RGBA8Unorm;
    texture.usage = WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;
    auto clone = p.deviceCreateTexture(device, &texture);
    auto encoder = p.deviceCreateCommandEncoder(device, nullptr);
    WGPUTexelCopyTextureInfo from = {.texture = sources[0], .aspect = WGPUTextureAspect_All};
    WGPUTexelCopyTextureInfo to = from;
    to.texture = clone;
    p.commandEncoderCopyTextureToTexture(encoder, &from, &to, &texture.size);
    auto commands = p.commandEncoderFinish(encoder, nullptr);
    auto queue = p.deviceGetQueue(device);
    p.queueSubmit(queue, 1, &commands);
    p.queueRelease(queue);
    p.commandBufferRelease(commands);
    p.commandEncoderRelease(encoder);
    clones[0] = clone;
    return true;
}
#endif

int main(int argc, char* argv[]) {
    assert(argc == 3);
    dawn::native::DawnInstanceDescriptor doe;
    doe.webgpuExternalRuntimeLibraryPath = argv[1];
    doe.webgpuExternalRuntimeRequired = true;
    wgpu::InstanceDescriptor descriptor;
    descriptor.nextInChain = &doe;
    dawn::native::Instance instance(&descriptor);
    DawnProcTable native = dawn::native::GetProcs();
    native.instanceRequestAdapter = [](WGPUInstance handle,
        const WGPURequestAdapterOptions* request, WGPURequestAdapterCallbackInfo callback) {
        WGPURequestAdapterOptions options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
        if (request) options = *request;
        WGPURequestAdapterWebGPUBackendOptions inner =
            WGPU_REQUEST_ADAPTER_WEBGPU_BACKEND_OPTIONS_INIT;
        inner.chain.next = options.nextInChain;
        options.nextInChain = &inner.chain;
        options.backendType = WGPUBackendType_Vulkan;
        options.forceFallbackAdapter = WGPU_TRUE;
        return dawn::native::GetProcs().instanceRequestAdapter(handle, &options, callback);
    };
    const auto& wire = dawn::wire::client::GetProcs();
    Pipe toServer, toClient;
    dawn::wire::WireServer server({
        .procs = &native, .serializer = &toClient, .fawnBatchOwnerCheck = owns,
#ifdef FAWN_TEST_CHECKPOINT_TRANSPORT
        .fawnTextureClone = clone_test_pixel,
#endif
    });
    dawn::wire::WireClient client({.serializer = &toServer});
    toServer.peer = &server;
    toClient.peer = &client;
    auto clientInstance = client.ReserveInstance();
    assert(server.InjectInstance(instance.Get(), clientInstance.handle));
    WGPUDevice device = nullptr;
    auto pump = [&](auto done) {
        const auto end = std::chrono::steady_clock::now() + std::chrono::seconds(12);
        while (!done() && std::chrono::steady_clock::now() < end) {
            assert(toServer.Flush());
            dawn::native::InstanceProcessEvents(instance.Get());
            if (device) {
                const auto handle = client.GetWireHandle(device);
                if (auto raw = server.GetDevice(handle.id, handle.generation)) {
                    dawn::native::DeviceTick(raw);
                }
            }
            assert(toClient.Flush());
            wire.instanceProcessEvents(clientInstance.instance);
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        assert(done());
    };
    WGPUAdapter adapter = nullptr;
    WGPURequestAdapterOptions options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    WGPURequestAdapterCallbackInfo adapterInfo = WGPU_REQUEST_ADAPTER_CALLBACK_INFO_INIT;
    adapterInfo.mode = WGPUCallbackMode_AllowProcessEvents;
    adapterInfo.userdata1 = &adapter;
    adapterInfo.callback = [](WGPURequestAdapterStatus status, WGPUAdapter value,
        WGPUStringView message, void* data, void*) {
        if (status != WGPURequestAdapterStatus_Success)
            std::cerr << std::string_view(message.data, message.length) << '\n';
        assert(status == WGPURequestAdapterStatus_Success);
        *static_cast<WGPUAdapter*>(data) = value;
    };
    wire.instanceRequestAdapter(clientInstance.instance, &options, adapterInfo);
    pump([&] { return adapter != nullptr; });
    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
    assert(wire.adapterGetInfo(adapter, &info) == WGPUStatus_Success);
    std::cout << std::string_view(info.description.data, info.description.length) << '\n';
    assert(info.backendType == WGPUBackendType_WebGPU);
    wire.adapterInfoFreeMembers(info);

    WGPURequestDeviceCallbackInfo deviceInfo = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
    deviceInfo.mode = WGPUCallbackMode_AllowProcessEvents;
    deviceInfo.userdata1 = &device;
    deviceInfo.callback = [](WGPURequestDeviceStatus status, WGPUDevice value,
        WGPUStringView message, void* data, void*) {
        if (status != WGPURequestDeviceStatus_Success)
            std::cerr << std::string_view(message.data, message.length) << '\n';
        assert(status == WGPURequestDeviceStatus_Success);
        *static_cast<WGPUDevice*>(data) = value;
    };
    wire.adapterRequestDevice(adapter, nullptr, deviceInfo);
    pump([&] { return device != nullptr; });
    auto queue = wire.deviceGetQueue(device);
    const WGPUBufferDescriptor inputDesc = {.usage = WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst, .size = 16};
    const WGPUBufferDescriptor readDesc = {.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead, .size = 16};
    auto input = wire.deviceCreateBuffer(device, &inputDesc);
    auto readback = wire.deviceCreateBuffer(device, &readDesc);
    std::ifstream file(argv[2], std::ios::binary);
    const std::vector<char> bytes{std::istreambuf_iterator<char>(file), {}};
    assert(!bytes.empty());
    auto packet = std::as_bytes(std::span(bytes));
    std::array<dawn::wire::FawnBatchResource, 2> bound{input, readback};

    wire.devicePushErrorScope(device, WGPUErrorFilter_Validation);
    const std::array<std::byte, 24> malformed{};
    assert(client.SubmitFawnCommandBatch(device, {}, malformed));
    bool rejected = false;
    WGPUPopErrorScopeCallbackInfo errorInfo = WGPU_POP_ERROR_SCOPE_CALLBACK_INFO_INIT;
    errorInfo.mode = WGPUCallbackMode_AllowProcessEvents;
    errorInfo.userdata1 = &rejected;
    errorInfo.callback = [](WGPUPopErrorScopeStatus status, WGPUErrorType error,
        WGPUStringView, void* data, void*) {
        assert(status == WGPUPopErrorScopeStatus_Success && error == WGPUErrorType_Validation);
        *static_cast<bool*>(data) = true;
    };
    wire.devicePopErrorScope(device, errorInfo);
    pump([&] { return rejected; });

    const std::array<uint32_t, 4> first{2, 3, 5, 7};
    const std::array<uint32_t, 4> later{11, 13, 17, 19};
    wire.queueWriteBuffer(queue, input, 0, first.data(), sizeof(first));
    assert(client.SubmitFawnCommandBatch(device, bound, packet));
    wire.queueWriteBuffer(queue, input, 0, later.data(), sizeof(later));
    auto read = [&] {
        bool mapped = false;
        WGPUBufferMapCallbackInfo mapInfo = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
        mapInfo.mode = WGPUCallbackMode_AllowProcessEvents;
        mapInfo.userdata1 = &mapped;
        mapInfo.callback = [](WGPUMapAsyncStatus status, WGPUStringView, void* data, void*) {
            assert(status == WGPUMapAsyncStatus_Success);
            *static_cast<bool*>(data) = true;
        };
        wire.bufferMapAsync(readback, WGPUMapMode_Read, 0, sizeof(first), mapInfo);
        pump([&] { return mapped; });
        std::array<uint32_t, 4> result;
        auto* raw = wire.bufferGetConstMappedRange(readback, 0, sizeof(first));
        assert(raw);
        std::memcpy(result.data(), raw, sizeof(first));
        wire.bufferUnmap(readback);
        return result;
    };
    const std::array<uint32_t, 4> expectedFirst{2, 3, 5, 0};
    const std::array<uint32_t, 4> expectedSecond{11, 13, 17, 0};
    const auto pixels = read();
    assert(pixels == expectedFirst);
    assert(client.SubmitFawnCommandBatch(device, bound, packet));
    assert(read() == expectedSecond);
    std::cout << "PASS JavaScript packet through actual Dawn wire client and receiver over Doe, "
                 "exact readback, scoped malformed-packet error, and queue order\n";

#ifdef FAWN_TEST_CHECKPOINT_TRANSPORT
    WGPUTextureDescriptor tex = WGPU_TEXTURE_DESCRIPTOR_INIT;
    tex.size = {1, 1, 1};
    tex.format = WGPUTextureFormat_RGBA8Unorm;
    tex.usage = WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;
    auto parent = wire.deviceCreateTexture(device, &tex);
    auto candidate = wire.deviceCreateTexture(device, &tex);
    auto pixelInfo = [](WGPUTexture texture) {
        return WGPUTexelCopyTextureInfo{.texture = texture, .aspect = WGPUTextureAspect_All};
    };
    const WGPUTexelCopyBufferLayout layout = {.bytesPerRow = 256, .rowsPerImage = 1};
    auto writePixel = [&](WGPUTexture texture, uint32_t value) {
        auto info = pixelInfo(texture);
        wire.queueWriteTexture(queue, &info, &value, sizeof(value), &layout, &tex.size);
    };
    auto readPixel = [&](WGPUTexture texture) {
        auto from = pixelInfo(texture);
        const WGPUTexelCopyBufferInfo destination = {.layout = layout, .buffer = readback};
        auto encoder = wire.deviceCreateCommandEncoder(device, nullptr);
        wire.commandEncoderCopyTextureToBuffer(encoder, &from, &destination, &tex.size);
        auto commands = wire.commandEncoderFinish(encoder, nullptr);
        wire.queueSubmit(queue, 1, &commands);
        wire.commandBufferRelease(commands);
        wire.commandEncoderRelease(encoder);
        return read()[0];
    };
    auto operation = [&](dawn::wire::FawnTextureCheckpointOp op, std::span<const WGPUTexture> textures,
                         bool shouldReject = false) {
        wire.devicePushErrorScope(device, WGPUErrorFilter_Validation);
        assert(client.SubmitFawnTextureCheckpoint(device, static_cast<uint32_t>(op), 1, textures));
        struct Result { bool done = false; WGPUErrorType error; } result;
        errorInfo.userdata1 = &result;
        errorInfo.callback = [](WGPUPopErrorScopeStatus status, WGPUErrorType error,
                               WGPUStringView, void* data, void*) {
            assert(status == WGPUPopErrorScopeStatus_Success);
            *static_cast<Result*>(data) = {.done = true, .error = error};
        };
        wire.devicePopErrorScope(device, errorInfo);
        pump([&] { return result.done; });
        assert(result.error == (shouldReject ? WGPUErrorType_Validation : WGPUErrorType_NoError));
    };
    using Op = dawn::wire::FawnTextureCheckpointOp;
    writePixel(parent, 0x12345678u);
    operation(Op::Capture, std::span(&parent, 1));
    writePixel(parent, 0x87654321u);
    operation(Op::Restore, std::span(&parent, 1), true);
    for (uint32_t mutation : {0xfeedcafeu, 0xdeafbeefu}) {
        writePixel(candidate, mutation);
        operation(Op::Restore, std::span(&candidate, 1));
        assert(readPixel(candidate) == 0x12345678u);
        assert(readPixel(parent) == 0x87654321u);
    }
    operation(Op::Release, {});
    operation(Op::Restore, std::span(&candidate, 1), true);
    operation(Op::Capture, std::span(&parent, 1), true);
    wire.textureRelease(candidate);
    wire.textureRelease(parent);
    std::cout << "PASS checkpoint wire restore, source isolation, release and token rejection "
                 "with a software Vulkan capture callback\n";
#endif

    wire.bufferRelease(readback);
    wire.bufferRelease(input);
    wire.queueRelease(queue);
    wire.deviceRelease(device);
    wire.adapterRelease(adapter);
    wire.instanceRelease(clientInstance.instance);
    assert(toServer.Flush());
}
