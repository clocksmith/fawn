/* SPDX-License-Identifier: MIT */
// CPU-only controls with Dawn's actual ErrorSink, ErrorAdapter and error scopes.
#include "src/utils/assert.h"
#include <optional>
#include <string>
#include <thread>
#include <tuple>
#include <utility>
#include <vector>

#include "src/dawn/native/ErrorScope.h"
#include "src/dawn/native/ErrorSink.h"
#include "src/dawn/native/webgpu/InnerRuntimeError.h"

namespace dawn::native {
WGPU_IMPORT_BITMASK_OPERATORS
using namespace webgpu;

class Sink final : public ErrorSink {
  public:
    ErrorScopeStack scopes;
    std::vector<std::pair<wgpu::ErrorType, std::string>> events;
    bool lost = false;

    void ConsumeErrorImpl(std::unique_ptr<UnknownError> error,
                          InternalErrorType allowed) override {
        auto type = error->GetType();
        if (!(type & (allowed | InternalErrorType::Validation))) {
            lost = true;
            return;
        }
        auto publicType = ToWGPUErrorType(type);
        const auto& message = error->GetData()->GetMessage();
        if (!scopes.HandleError(publicType, message)) {
            events.emplace_back(publicType, message);
        }
    }
};

ResultOrError<void*> Construct(InnerRuntimeErrorCapture& errors, bool created) {
    DAWN_TRY(errors.Check(created, "controlled resource creation"));
    // Dawn Result<T*> uses low address bits for its error tag. A success
    // fixture must have the same alignment as a real allocated API handle.
    alignas(16) static char successfulHandle;
    return &successfulHandle;
}

// A worker's pipeline request, answered by a runtime that a test scripts. `report` stands
// for the runtime's uncaptured error callback on the requesting thread.
struct Request {
    enum class Answer { Now, Later, Refused };
    Answer answer = Answer::Now;
    WGPUCreatePipelineAsyncStatus status = WGPUCreatePipelineAsyncStatus_Success;
    bool created = true;
    std::optional<WGPUErrorType> report;
    const void* reportDevice = nullptr;
    bool taken = false;
    WGPURenderPipeline pipeline = nullptr;

    MaybeError Run(const void* device) {
        alignas(16) static char handle;
        std::thread later;
        WGPUCreateRenderPipelineAsyncCallbackInfo info =
            WGPU_CREATE_RENDER_PIPELINE_ASYNC_CALLBACK_INFO_INIT;
        MaybeError result =
            CreateInnerPipelineAndWait(device, info, &pipeline, [&](const auto& callback) {
                if (report) {
                    taken = ThreadErrorScope::Record(reportDevice, *report, {"reported", 8});
                }
                if (answer == Answer::Refused) {
                    return WGPUFuture{0};
                }
                auto reply = [callback, status = status, created = created] {
                    callback.callback(status,
                                      created ? reinterpret_cast<WGPURenderPipeline>(&handle)
                                              : nullptr,
                                      {"told", 4}, callback.userdata1, callback.userdata2);
                };
                if (answer == Answer::Now) {
                    reply();
                } else {
                    later = std::thread(reply);
                }
                return WGPUFuture{1};
            });
        if (later.joinable()) {
            later.join();
        }
        return result;
    }
};

void ExpectError(MaybeError result, InternalErrorType type, const std::string& message) {
    DAWN_CHECK(result.IsError());
    auto error = result.AcquireError();
    DAWN_CHECK(error->GetType() == type);
    DAWN_CHECK(error->GetData()->GetMessage().find(message) != std::string::npos);
}

void RunWorkerControls() {
    int device = 0;
    int other = 0;
    using enum Request::Answer;
    for (auto answer : {Now, Later}) {
        Request good{.answer = answer};
        DAWN_CHECK(good.Run(&device).IsSuccess() && good.pipeline != nullptr);
        Request invalid{.answer = answer,
                        .status = WGPUCreatePipelineAsyncStatus_ValidationError,
                        .created = false};
        ExpectError(invalid.Run(&device), InternalErrorType::Validation, "told");
        for (auto status : {WGPUCreatePipelineAsyncStatus_InternalError,
                            WGPUCreatePipelineAsyncStatus_CallbackCancelled}) {
            Request failed{.answer = answer, .status = status, .created = false};
            ExpectError(failed.Run(&device), InternalErrorType::PipelineUncategorized, "told");
        }
        Request empty{.answer = answer, .created = false};
        ExpectError(empty.Run(&device), InternalErrorType::Unrecoverable, "without an error");
        // An error besides a success is not lost, and the caller owns the pipeline.
        Request both{
            .answer = answer, .report = WGPUErrorType_OutOfMemory, .reportDevice = &device};
        ExpectError(both.Run(&device), InternalErrorType::OutOfMemory, "reported");
        DAWN_CHECK(both.taken && both.pipeline != nullptr);
    }
    // A refused request has no callback. The runtime reports why, or nothing.
    for (auto [reported, type] : {
             std::pair{WGPUErrorType_OutOfMemory, InternalErrorType::OutOfMemory},
             std::pair{WGPUErrorType_Validation, InternalErrorType::Validation},
             std::pair{WGPUErrorType_Internal, InternalErrorType::PipelineUncategorized}}) {
        Request refused{.answer = Refused, .report = reported, .reportDevice = &device};
        ExpectError(refused.Run(&device), type, "reported");
        DAWN_CHECK(refused.taken && refused.pipeline == nullptr);
    }
    Request silent{.answer = Refused};
    ExpectError(silent.Run(&device), InternalErrorType::PipelineUncategorized, "refused");
    // Another device's error is left to that device, and so is one of another thread.
    Request foreign{.report = WGPUErrorType_Validation, .reportDevice = &other};
    DAWN_CHECK(foreign.Run(&device).IsSuccess() && !foreign.taken);
    ThreadErrorScope outer(&device);
    std::thread([&] {
        DAWN_CHECK(!ThreadErrorScope::Record(&device, WGPUErrorType_Validation, {"x", 1}));
    }).join();
    {
        ThreadErrorScope inner(&other);
        DAWN_CHECK(ThreadErrorScope::Record(&device, WGPUErrorType_Validation, {"outer", 5}));
        DAWN_CHECK(inner.Check(true, "inner").IsSuccess());
    }
    ExpectError(outer.Check(true, "outer"), InternalErrorType::Validation, "outer");
}

int RunControls() {
    RunWorkerControls();
    constexpr auto allowed =
        InternalErrorType::OutOfMemory | InternalErrorType::PipelineUncategorized;
    for (auto [nativeType, filter, publicType] : {
             std::tuple{WGPUErrorType_Validation, wgpu::ErrorFilter::Validation,
                        wgpu::ErrorType::Validation},
             std::tuple{WGPUErrorType_OutOfMemory, wgpu::ErrorFilter::OutOfMemory,
                        wgpu::ErrorType::OutOfMemory},
             std::tuple{WGPUErrorType_Internal, wgpu::ErrorFilter::Internal,
                        wgpu::ErrorType::Internal}}) {
        for (bool scoped : {false, true}) {
            Sink sink;
            if (scoped) sink.scopes.Push(filter);
            InnerRuntimeErrorCapture errors;
            std::string message = "provider rejected creation";
            errors.Record(nativeType, {message.data(), message.size()});
            message.assign(message.size(), 'x');
            // Preserve the first provider error and its copied bytes.
            errors.Record(WGPUErrorType_Validation, {"later error", 11});
            void* object = nullptr;
            size_t forwardedCommands = 0;
            if (!sink.ConsumedError(Construct(errors, false), &object, allowed)) {
                ++forwardedCommands;
            }
            DAWN_CHECK(!sink.lost && !object && forwardedCommands == 0);
            if (scoped) {
                auto captured = sink.scopes.Pop();
                DAWN_CHECK(captured.GetErrorType() == publicType);
                DAWN_CHECK(ToString(captured.GetErrorMessage()) == "provider rejected creation");
                DAWN_CHECK(sink.events.empty());
            } else {
                DAWN_CHECK(sink.events.size() == 1);
                DAWN_CHECK(sink.events[0].first == publicType);
                DAWN_CHECK(sink.events[0].second == "provider rejected creation");
            }
        }
    }
    // A null object without a provider error is a backend contract violation.
    Sink unreported;
    InnerRuntimeErrorCapture missing;
    void* object = nullptr;
    DAWN_CHECK(unreported.ConsumedError(Construct(missing, false), &object, allowed));
    DAWN_CHECK(unreported.lost && !object);
    // NoError never invents an error, and a real object can be published.
    Sink success;
    InnerRuntimeErrorCapture valid;
    valid.Record(WGPUErrorType_NoError, {"", 0});
    DAWN_CHECK(!success.ConsumedError(Construct(valid, true), &object, allowed));
    DAWN_CHECK(object && success.events.empty() && !success.lost);
    return 0;
}

}  // namespace dawn::native

int main() { return dawn::native::RunControls(); }
