/* SPDX-License-Identifier: MIT */
#include "doe_session_models.h"
#include "doe_session_report.h"

namespace {

#ifdef _WIN32
std::wstring Utf8ToWide(const std::string& value) {
  if (value.empty()) {
    return {};
  }
  const int required = MultiByteToWideChar(CP_UTF8, 0, value.c_str(), -1, nullptr, 0);
  if (required <= 0) {
    return {};
  }
  std::wstring wide(static_cast<size_t>(required - 1), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, value.c_str(), -1, wide.data(), required);
  return wide;
}
#endif

size_t ElementCountFromDims(const std::vector<int64_t>& dims) {
  size_t element_count = 1;
  for (const int64_t dim : dims) {
    if (dim < 0) {
      return 0;
    }
    element_count *= static_cast<size_t>(dim);
  }
  return element_count;
}

std::vector<SmokeCaseSpec> BuildSmokeCases() {
  return {
      SmokeCaseSpec{
          .case_name = "identity",
          .model_kind = SmokeModelKind::kIdentity,
          .input_dims = {{1, 4}},
          .output_dims = {1, 4},
          .inputs = {{1.0f, -2.0f, 0.0f, 9.0f}},
          .expected_output = {1.0f, -2.0f, 0.0f, 9.0f},
      },
      SmokeCaseSpec{
          .case_name = "add",
          .model_kind = SmokeModelKind::kAdd,
          .input_dims = {{1, 4}, {1, 4}},
          .output_dims = {1, 4},
          .inputs = {{1.0f, 2.0f, 3.0f, 4.0f}, {10.0f, 20.0f, 30.0f, 40.0f}},
          .expected_output = {11.0f, 22.0f, 33.0f, 44.0f},
      },
      SmokeCaseSpec{
          .case_name = "relu",
          .model_kind = SmokeModelKind::kRelu,
          .input_dims = {{1, 4}},
          .output_dims = {1, 4},
          .inputs = {{-2.0f, -1.0f, 0.0f, 3.0f}},
          .expected_output = {0.0f, 0.0f, 0.0f, 3.0f},
      },
      SmokeCaseSpec{
          .case_name = "matmul",
          .model_kind = SmokeModelKind::kMatMul,
          .input_dims = {{2, 3}, {3, 2}},
          .output_dims = {2, 2},
          .inputs = {{1.0f, 2.0f, 3.0f, 4.0f, 5.0f, 6.0f}, {7.0f, 8.0f, 9.0f, 10.0f, 11.0f, 12.0f}},
          .expected_output = {58.0f, 64.0f, 139.0f, 154.0f},
      },
      SmokeCaseSpec{
          .case_name = "gemm",
          .model_kind = SmokeModelKind::kGemm,
          .input_dims = {{2, 3}, {3, 2}, {2, 2}},
          .output_dims = {2, 2},
          .inputs = {
              {1.0f, 2.0f, 3.0f, 4.0f, 5.0f, 6.0f},
              {7.0f, 8.0f, 9.0f, 10.0f, 11.0f, 12.0f},
              {1.0f, -2.0f, 3.0f, -4.0f}},
          .expected_output = {59.0f, 62.0f, 142.0f, 150.0f},
      },
      SmokeCaseSpec{
          .case_name = "gemm_relu_gemm",
          .model_kind = SmokeModelKind::kGemmReluGemm,
          .input_dims = {{1, 2}, {2, 3}, {1, 3}, {3, 2}, {1, 2}},
          .output_dims = {1, 2},
          .inputs = {
              {1.0f, 2.0f},
              {1.0f, 0.0f, -1.0f, 2.0f, 1.0f, 1.0f},
              {-4.0f, 1.0f, -2.0f},
              {1.0f, 2.0f, 0.0f, 1.0f, 3.0f, -1.0f},
              {4.0f, -6.0f}},
          .expected_output = {5.0f, -1.0f},
      },
      SmokeCaseSpec{
          .case_name = "matmul_add",
          .model_kind = SmokeModelKind::kMatMulAdd,
          .input_dims = {{2, 3}, {3, 2}, {2, 2}},
          .output_dims = {2, 2},
          .inputs = {
              {1.0f, 2.0f, 3.0f, 4.0f, 5.0f, 6.0f},
              {7.0f, 8.0f, 9.0f, 10.0f, 11.0f, 12.0f},
              {1.0f, -2.0f, 3.0f, -4.0f}},
          .expected_output = {59.0f, 62.0f, 142.0f, 150.0f},
      },
      SmokeCaseSpec{
          .case_name = "matmul_add_relu",
          .model_kind = SmokeModelKind::kMatMulAddRelu,
          .input_dims = {{2, 2}, {2, 2}, {2, 2}},
          .output_dims = {2, 2},
          .inputs = {
              {1.0f, 2.0f, 3.0f, 4.0f},
              {5.0f, 6.0f, 7.0f, 8.0f},
              {-20.0f, -30.0f, 10.0f, -60.0f}},
          .expected_output = {0.0f, 0.0f, 53.0f, 0.0f},
      },
      SmokeCaseSpec{
          .case_name = "add_relu",
          .model_kind = SmokeModelKind::kAddRelu,
          .input_dims = {{1, 4}, {1, 4}},
          .output_dims = {1, 4},
          .inputs = {{-5.0f, 1.0f, -2.0f, 7.0f}, {3.0f, -4.0f, 5.0f, -1.0f}},
          .expected_output = {0.0f, 0.0f, 3.0f, 6.0f},
      },
      // New element-wise ops added 2026-04-16. Placed after the original
      // 7-op coverage so any opset-version regression here doesn't halt
      // existing op coverage (the smoke runner breaks on first failure).
      SmokeCaseSpec{
          .case_name = "sigmoid",
          .model_kind = SmokeModelKind::kSigmoid,
          .input_dims = {{1, 4}},
          .output_dims = {1, 4},
          // sigmoid(x) = 1 / (1 + exp(-x))
          .inputs = {{0.0f, 1.0f, -1.0f, 2.0f}},
          .expected_output = {0.5f, 0.7310586f, 0.26894143f, 0.880797f},
      },
      SmokeCaseSpec{
          .case_name = "tanh",
          .model_kind = SmokeModelKind::kTanh,
          .input_dims = {{1, 4}},
          .output_dims = {1, 4},
          .inputs = {{0.0f, 1.0f, -1.0f, 2.0f}},
          .expected_output = {0.0f, 0.7615942f, -0.7615942f, 0.9640276f},
      },
      SmokeCaseSpec{
          .case_name = "gelu",
          .model_kind = SmokeModelKind::kGelu,
          .input_dims = {{1, 4}},
          .output_dims = {1, 4},
          // GeLU(x) = 0.5 * x * (1 + erf(x / sqrt(2)))
          // Note: ONNX Gelu was added in opset 20; the model uses opset 20.
          .inputs = {{0.0f, 1.0f, -1.0f, 2.0f}},
          .expected_output = {0.0f, 0.84134465f, -0.15865529f, 1.9544997f},
      },
      // Attention-shape ops added 2026-04-18. Each case covers one axis/shape
      // combination that the Doe EP claim path recognizes end-to-end.
      SmokeCaseSpec{
          .case_name = "softmax",
          .model_kind = SmokeModelKind::kSoftmax,
          .input_dims = {{1, 4}},
          .output_dims = {1, 4},
          // Softmax along axis -1 (default, opset 13+).
          // For x = [1, 2, 3, 4]: shifted by max=4 -> [-3, -2, -1, 0],
          // exp -> [0.049787, 0.135335, 0.367879, 1.000000],
          // sum = 1.553001, softmax = [0.032059, 0.087144, 0.236883, 0.643914].
          .inputs = {{1.0f, 2.0f, 3.0f, 4.0f}},
          .expected_output = {0.032058604f, 0.087144322f, 0.23688284f, 0.64391428f},
      },
      SmokeCaseSpec{
          .case_name = "layernorm",
          .model_kind = SmokeModelKind::kLayerNorm,
          // X = [1, 2, 3, 4], Scale = [1, 1, 1, 1].
          // mean = 2.5; var = 1.25; inv_std = 1/sqrt(1.25 + 1e-5).
          // y = (x - 2.5) * inv_std * scale.
          .input_dims = {{1, 4}, {4}},
          .output_dims = {1, 4},
          .inputs = {{1.0f, 2.0f, 3.0f, 4.0f}, {1.0f, 1.0f, 1.0f, 1.0f}},
          .expected_output = {-1.3416355f, -0.44721183f, 0.44721183f, 1.3416355f},
      },
      // Concat case is claimed and executed end-to-end by the Doe EP, but
      // its session-smoke model build hits a libonnx.so SIGSEGV inside
      // ReleaseOpAttr/CreateNode for the required `axis` integer attribute.
      // The ownership contract between CreateOpAttr and CreateNode needs to
      // be pinned down before this case can run inside the smoke harness.
      // The CreateBinaryConcatModel helper is kept so follow-up work
      // only has to re-enable the SmokeCaseSpec once the ownership edge
      // case is understood.
  };
}

std::vector<SmokeCaseSpec> SelectSmokeCases(
    const std::vector<SmokeCaseSpec>& cases,
    const std::string& case_selector) {
  if (case_selector == "all") {
    return cases;
  }
  std::vector<SmokeCaseSpec> selected;
  for (const SmokeCaseSpec& spec : cases) {
    if (spec.case_name == case_selector) {
      selected.push_back(spec);
      break;
    }
  }
  return selected;
}

OrtStatus* ReadFloatTensor(
    const OrtApi* api,
    const OrtValue* value,
    std::vector<int64_t>* dims_out,
    std::vector<float>* values_out) {
  if (dims_out == nullptr || values_out == nullptr) {
    return api->CreateStatus(ORT_INVALID_ARGUMENT, "Doe ORT plugin EP smoke requires dims_out and values_out pointers.");
  }

  OrtTensorTypeAndShapeInfo* tensor_info = nullptr;
  OrtStatus* status = api->GetTensorTypeAndShape(value, &tensor_info);
  if (status != nullptr) return status;

  ONNXTensorElementDataType element_type = ONNX_TENSOR_ELEMENT_DATA_TYPE_UNDEFINED;
  status = api->GetTensorElementType(tensor_info, &element_type);
  if (status != nullptr) {
    api->ReleaseTensorTypeAndShapeInfo(tensor_info);
    return status;
  }
  if (element_type != kSmokeElementType) {
    api->ReleaseTensorTypeAndShapeInfo(tensor_info);
    return api->CreateStatus(ORT_NOT_IMPLEMENTED, "Doe ORT plugin EP smoke expects float32 outputs.");
  }

  size_t rank = 0;
  status = api->GetDimensionsCount(tensor_info, &rank);
  if (status != nullptr) {
    api->ReleaseTensorTypeAndShapeInfo(tensor_info);
    return status;
  }

  dims_out->assign(rank, 0);
  if (rank != 0) {
    status = api->GetDimensions(tensor_info, dims_out->data(), dims_out->size());
    if (status != nullptr) {
      api->ReleaseTensorTypeAndShapeInfo(tensor_info);
      return status;
    }
  }

  size_t element_count = 0;
  status = api->GetTensorShapeElementCount(tensor_info, &element_count);
  api->ReleaseTensorTypeAndShapeInfo(tensor_info);
  if (status != nullptr) return status;

  const void* data = nullptr;
  status = api->GetTensorData(value, &data);
  if (status != nullptr) return status;
  if (data == nullptr) {
    return api->CreateStatus(ORT_FAIL, "Doe ORT plugin EP smoke received null output data.");
  }

  const auto* floats = static_cast<const float*>(data);
  values_out->assign(floats, floats + element_count);
  return nullptr;
}

bool ValidateCaseRouting(
    const SmokeCaseSpec& spec,
    const doe::ort_ep::DoeOrtEpDebugCounters& delta,
    std::string* error_out) {
  auto fail = [&](const std::string& message) {
    if (error_out != nullptr) {
      *error_out = message;
    }
    return false;
  };

  if (delta.get_capability_calls == 0) {
    return fail("GetCapability did not run for the case.");
  }
  if (delta.claimed_nodes != ExpectedClaimedNodes(spec.model_kind)) {
    std::ostringstream message;
    message << "expected claimedNodes=" << ExpectedClaimedNodes(spec.model_kind) << " but observed "
            << delta.claimed_nodes << '.';
    return fail(message.str());
  }
  if (delta.compile_calls == 0) {
    return fail("Compile did not run for the case.");
  }
  if (delta.create_state_calls == 0) {
    return fail("CreateState did not run for the case.");
  }
  if (delta.compute_calls == 0) {
    return fail("Compute did not run for the case.");
  }
  if (delta.release_state_calls == 0) {
    return fail("ReleaseState did not run for the case.");
  }

  switch (spec.model_kind) {
    case SmokeModelKind::kIdentity:
      if (delta.claimed_identity_nodes == 0 || delta.compiled_identity_groups == 0 || delta.compute_identity_calls == 0) {
        return fail("Identity case did not report Identity-specific claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kAdd:
      if (delta.claimed_add_nodes == 0 || delta.compiled_add_groups == 0 || delta.compute_add_calls == 0) {
        return fail("Add case did not report Add-specific claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kRelu:
      if (delta.claimed_relu_nodes == 0 || delta.compiled_relu_groups == 0 || delta.compute_relu_calls == 0) {
        return fail("Relu case did not report Relu-specific claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kSigmoid:
      if (delta.claimed_sigmoid_nodes == 0 || delta.compiled_sigmoid_groups == 0 || delta.compute_sigmoid_calls == 0) {
        return fail("Sigmoid case did not report Sigmoid-specific claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kTanh:
      if (delta.claimed_tanh_nodes == 0 || delta.compiled_tanh_groups == 0 || delta.compute_tanh_calls == 0) {
        return fail("Tanh case did not report Tanh-specific claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kGelu:
      if (delta.claimed_gelu_nodes == 0 || delta.compiled_gelu_groups == 0 || delta.compute_gelu_calls == 0) {
        return fail("Gelu case did not report Gelu-specific claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kMatMul:
      if (delta.claimed_matmul_nodes == 0 || delta.compiled_matmul_groups == 0 || delta.compute_matmul_calls == 0) {
        return fail("MatMul case did not report MatMul-specific claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kGemm:
      if (delta.claimed_gemm_nodes == 0 || delta.compiled_gemm_groups == 0 || delta.compute_gemm_calls == 0) {
        return fail("Gemm case did not report Gemm-specific claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kGemmReluGemm:
      if (delta.claimed_gemm_nodes != 2 || delta.claimed_relu_nodes == 0 ||
          delta.compiled_gemm_relu_gemm_groups == 0 || delta.compute_gemm_relu_gemm_calls == 0) {
        return fail("Gemm->Relu->Gemm case did not report fused Gemm/Relu/Gemm claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kMatMulAdd:
      if (delta.claimed_matmul_nodes == 0 || delta.claimed_add_nodes == 0 || delta.compiled_matmul_add_groups == 0 ||
          delta.compute_matmul_add_calls == 0) {
        return fail("MatMul->Add case did not report fused MatMul/Add claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kMatMulAddRelu:
      if (delta.claimed_matmul_nodes == 0 || delta.claimed_add_nodes == 0 || delta.claimed_relu_nodes == 0 ||
          delta.compiled_matmul_add_relu_groups == 0 || delta.compute_matmul_add_relu_calls == 0) {
        return fail("MatMul->Add->Relu case did not report fused MatMul/Add/Relu claim/compile/compute counters.");
      }
      break;
    case SmokeModelKind::kAddRelu:
      if (delta.claimed_add_nodes == 0 || delta.claimed_relu_nodes == 0 || delta.compiled_add_relu_groups == 0 ||
          delta.compute_add_relu_calls == 0) {
        return fail("Add->Relu case did not report fused Add/Relu claim/compile/compute counters.");
      }
      break;
  }

  return true;
}

bool RunSmokeCase(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    OrtEnv* env,
    OrtSessionOptions* session_options,
    DoeOrtEpGetDebugCountersFn get_debug_counters,
    const SmokeCaseSpec& spec,
    SmokeCaseResult* result) {
  result->case_name = spec.case_name;
  result->model_kind = SmokeModelKindName(spec.model_kind);
  result->expected_output_shape = spec.output_dims;
  result->expected_output = spec.expected_output;
  result->expected_claimed_nodes = ExpectedClaimedNodes(spec.model_kind);

  if (spec.input_dims.size() != ExpectedInputCount(spec.model_kind) || spec.inputs.size() != ExpectedInputCount(spec.model_kind)) {
    result->failure_reason = "Smoke case spec did not provide the expected number of input shapes and input tensors.";
    result->success = false;
    return false;
  }
  if (spec.expected_output.size() != ElementCountFromDims(spec.output_dims)) {
    result->failure_reason = "Smoke case expected output element count did not match the declared output shape.";
    result->success = false;
    return false;
  }

  get_debug_counters(&result->debug_counters_before);

  OrtModel* model = nullptr;
  OrtSession* session = nullptr;
  std::vector<OrtValue*> inputs(ExpectedInputCount(spec.model_kind), nullptr);
  std::vector<OrtValue*> outputs(kSingleOutputCount, nullptr);

  OrtStatus* status = CreateSmokeModel(api, model_editor_api, spec, &model);
  result->create_model_status = CaptureStatus(api, status);
  if (!result->create_model_status.ok) {
    result->failure_reason = "CreateSmokeModel failed.";
    goto cleanup;
  }

  status = model_editor_api->CreateSessionFromModel(env, model, session_options, &session);
  result->create_session_status = CaptureStatus(api, status);
  if (!result->create_session_status.ok) {
    result->failure_reason = "CreateSessionFromModel failed.";
    goto cleanup;
  }

  {
    std::vector<const OrtEpDevice*> input_ep_devices(inputs.size(), nullptr);
    status = api->SessionGetEpDeviceForInputs(session, input_ep_devices.data(), input_ep_devices.size());
    if (status == nullptr) {
      result->session_inputs_have_ep_device = true;
      for (const OrtEpDevice* ep_device : input_ep_devices) {
        if (ep_device == nullptr) {
          result->session_inputs_have_ep_device = false;
          break;
        }
      }
    } else {
      api->ReleaseStatus(status);
    }
  }

  {
    OrtAllocator* allocator = nullptr;
    status = api->GetAllocatorWithDefaultOptions(&allocator);
    result->run_status = CaptureStatus(api, status);
    if (!result->run_status.ok) {
      result->failure_reason = "GetAllocatorWithDefaultOptions failed.";
      goto cleanup;
    }

    for (size_t index = 0; index < inputs.size(); ++index) {
      status = api->CreateTensorAsOrtValue(
          allocator,
          spec.input_dims[index].empty() ? nullptr : spec.input_dims[index].data(),
          spec.input_dims[index].size(),
          kSmokeElementType,
          &inputs[index]);
      result->run_status = CaptureStatus(api, status);
      if (!result->run_status.ok) {
        result->failure_reason = "CreateTensorAsOrtValue failed for an input.";
        goto cleanup;
      }

      void* input_data = nullptr;
      status = api->GetTensorMutableData(inputs[index], &input_data);
      result->run_status = CaptureStatus(api, status);
      if (!result->run_status.ok) {
        result->failure_reason = "GetTensorMutableData failed for an input.";
        goto cleanup;
      }
      if (input_data == nullptr) {
        result->failure_reason = "Input tensor data pointer was null.";
        goto cleanup;
      }

      if (spec.inputs[index].size() != ElementCountFromDims(spec.input_dims[index])) {
        result->failure_reason = "Smoke case input element count did not match the declared shape.";
        goto cleanup;
      }

      std::memcpy(
          input_data,
          spec.inputs[index].data(),
          spec.inputs[index].size() * sizeof(float));
    }

    const std::vector<const char*> input_names = InputNamesForKind(spec.model_kind);
    std::vector<const OrtValue*> input_ptrs(inputs.size(), nullptr);
    for (size_t index = 0; index < inputs.size(); ++index) {
      input_ptrs[index] = inputs[index];
    }
    const char* const output_names[] = {"output"};
    status = api->Run(
        session,
        nullptr,
        input_names.data(),
        input_ptrs.data(),
        input_ptrs.size(),
        output_names,
        1,
        outputs.data());
    result->run_status = CaptureStatus(api, status);
    if (!result->run_status.ok) {
      result->failure_reason = "Run failed.";
      goto cleanup;
    }
  }

  if (outputs[0] == nullptr) {
    result->failure_reason = "Run returned a null output OrtValue.";
    goto cleanup;
  }

  status = ReadFloatTensor(api, outputs[0], &result->actual_output_shape, &result->actual_output);
  result->run_status = CaptureStatus(api, status);
  if (!result->run_status.ok) {
    result->failure_reason = "ReadFloatTensor failed for the output.";
    goto cleanup;
  }

  result->outputs_match =
      result->actual_output_shape == result->expected_output_shape &&
      FloatVectorsEqual(result->actual_output, result->expected_output);
  if (!result->outputs_match) {
    result->failure_reason = "Actual output did not match the expected smoke output.";
  }

cleanup:
  for (OrtValue*& output : outputs) {
    if (output != nullptr) {
      api->ReleaseValue(output);
      output = nullptr;
    }
  }
  for (OrtValue*& input : inputs) {
    if (input != nullptr) {
      api->ReleaseValue(input);
      input = nullptr;
    }
  }
  if (session != nullptr) {
    api->ReleaseSession(session);
    session = nullptr;
  }
  if (model != nullptr) {
    api->ReleaseModel(model);
    model = nullptr;
  }

  get_debug_counters(&result->debug_counters_after);
  result->debug_counters_delta = CounterDelta(result->debug_counters_before, result->debug_counters_after);

  if (result->failure_reason.empty()) {
    std::string routing_error;
    result->routed_through_doe = ValidateCaseRouting(spec, result->debug_counters_delta, &routing_error);
    if (!result->routed_through_doe) {
      result->failure_reason = routing_error;
    }
  }

  result->success = result->failure_reason.empty();
  return result->success;
}

int RunSessionSmoke(const CliOptions& options, SessionSmokeReport* report) {
  report->plugin_path = options.plugin_path;
  report->ort_lib_path = options.ort_lib_path;
  report->case_selector = options.case_selector;

  std::string loader_error;
  DynamicLibrary ort_library(options.ort_lib_path, &loader_error);
  if (!ort_library.IsOpen()) {
    report->failure_reason = loader_error;
    return 1;
  }

  OrtGetApiBaseFn get_api_base = ort_library.LoadSymbol<OrtGetApiBaseFn>("OrtGetApiBase", &loader_error);
  if (get_api_base == nullptr) {
    report->failure_reason = loader_error;
    return 1;
  }

  const OrtApiBase* api_base = get_api_base();
  if (api_base == nullptr) {
    report->failure_reason = "OrtGetApiBase returned null.";
    return 1;
  }
  report->ort_runtime_version = api_base->GetVersionString != nullptr ? api_base->GetVersionString() : "";

  const OrtApi* api = api_base->GetApi(doe::ort_ep::kOrtPluginEpRuntimeApiVersion);
  if (api == nullptr) {
    report->failure_reason = "OrtApiBase::GetApi returned null for the requested ORT runtime API version.";
    return 1;
  }

  DynamicLibrary plugin_debug_library(options.plugin_path, &loader_error);
  if (!plugin_debug_library.IsOpen()) {
    report->failure_reason = loader_error;
    return 1;
  }
  DoeOrtEpResetDebugCountersFn reset_debug_counters =
      plugin_debug_library.LoadSymbol<DoeOrtEpResetDebugCountersFn>("DoeOrtEpResetDebugCounters", &loader_error);
  if (reset_debug_counters == nullptr) {
    report->failure_reason = loader_error;
    return 1;
  }
  DoeOrtEpGetDebugCountersFn get_debug_counters =
      plugin_debug_library.LoadSymbol<DoeOrtEpGetDebugCountersFn>("DoeOrtEpGetDebugCounters", &loader_error);
  if (get_debug_counters == nullptr) {
    report->failure_reason = loader_error;
    return 1;
  }
  report->debug_symbols_loaded = true;
  reset_debug_counters();

  OrtEnv* env = nullptr;
  OrtSessionOptions* session_options = nullptr;
  const OrtModelEditorApi* model_editor_api = nullptr;
  std::vector<SmokeCaseSpec> selected_cases;

  OrtStatus* status = api->CreateEnv(ORT_LOGGING_LEVEL_WARNING, "doe-ort-ep-session-smoke", &env);
  report->register_library_status = CaptureStatus(api, status);
  if (!report->register_library_status.ok) {
    report->failure_reason = "CreateEnv failed for ORT session smoke.";
    goto cleanup;
  }

#ifdef _WIN32
  const std::wstring plugin_path_w = Utf8ToWide(options.plugin_path);
  status = api->RegisterExecutionProviderLibrary(env, options.registration_name.c_str(), plugin_path_w.c_str());
#else
  status = api->RegisterExecutionProviderLibrary(env, options.registration_name.c_str(), options.plugin_path.c_str());
#endif
  report->register_library_status = CaptureStatus(api, status);
  if (!report->register_library_status.ok) {
    report->failure_reason = "RegisterExecutionProviderLibrary failed.";
    goto cleanup;
  }

  {
    const OrtEpDevice* const* ep_devices = nullptr;
    size_t num_ep_devices = 0;
    status = api->GetEpDevices(env, &ep_devices, &num_ep_devices);
    report->get_ep_devices_status = CaptureStatus(api, status);
    report->discovered_ep_device_count = num_ep_devices;
    if (!report->get_ep_devices_status.ok) {
      report->failure_reason = "GetEpDevices failed.";
      goto cleanup;
    }

    const OrtEpDevice* selected_ep_device = nullptr;
    for (size_t index = 0; index < num_ep_devices; ++index) {
      const char* ep_name = api->EpDevice_EpName(ep_devices[index]);
      if (ep_name != nullptr && options.registration_name == ep_name) {
        selected_ep_device = ep_devices[index];
        report->selected_ep_name = ep_name;
        const char* ep_vendor = api->EpDevice_EpVendor(ep_devices[index]);
        report->selected_ep_vendor = ep_vendor != nullptr ? ep_vendor : "";
        const OrtHardwareDevice* hardware_device = api->EpDevice_Device(ep_devices[index]);
        if (hardware_device != nullptr) {
          report->selected_hardware_device_type = HardwareDeviceTypeName(api->HardwareDevice_Type(hardware_device));
        }
        break;
      }
    }
    if (selected_ep_device == nullptr) {
      report->failure_reason = "ORT did not expose a Doe OrtEpDevice after plugin registration.";
      goto cleanup;
    }

    status = api->CreateSessionOptions(&session_options);
    report->append_ep_status = CaptureStatus(api, status);
    if (!report->append_ep_status.ok) {
      report->failure_reason = "CreateSessionOptions failed.";
      goto cleanup;
    }

    status = api->SetSessionGraphOptimizationLevel(session_options, ORT_DISABLE_ALL);
    report->append_ep_status = CaptureStatus(api, status);
    if (!report->append_ep_status.ok) {
      report->failure_reason = "SetSessionGraphOptimizationLevel failed.";
      goto cleanup;
    }

    const OrtEpDevice* selected_devices[] = {selected_ep_device};
    status = api->SessionOptionsAppendExecutionProvider_V2(session_options, env, selected_devices, 1, nullptr, nullptr, 0);
    report->append_ep_status = CaptureStatus(api, status);
    if (!report->append_ep_status.ok) {
      report->failure_reason = "SessionOptionsAppendExecutionProvider_V2 failed.";
      goto cleanup;
    }
  }

  model_editor_api = api->GetModelEditorApi();
  if (model_editor_api == nullptr) {
    report->failure_reason = "GetModelEditorApi returned null; host ORT build cannot create the in-memory session smoke models.";
    goto cleanup;
  }

  selected_cases = SelectSmokeCases(BuildSmokeCases(), options.case_selector);
  if (selected_cases.empty()) {
    report->failure_reason = "No smoke cases matched the requested case selector.";
    goto cleanup;
  }

  for (const SmokeCaseSpec& spec : selected_cases) {
    SmokeCaseResult case_result{};
    const bool case_ok = RunSmokeCase(
        api,
        model_editor_api,
        env,
        session_options,
        get_debug_counters,
        spec,
        &case_result);
    report->cases.push_back(std::move(case_result));
    if (!case_ok) {
      report->failure_reason = "Smoke case '" + spec.case_name + "' failed";
      if (!report->cases.back().failure_reason.empty()) {
        report->failure_reason += ": ";
        report->failure_reason += report->cases.back().failure_reason;
      } else {
        report->failure_reason += '.';
      }
      break;
    }
  }

cleanup:
  if (session_options != nullptr) {
    api->ReleaseSessionOptions(session_options);
    session_options = nullptr;
  }
  if (env != nullptr) {
    const auto cleanup_status = CaptureStatus(
        api, api->UnregisterExecutionProviderLibrary(env, options.registration_name.c_str()));
    if (!cleanup_status.ok && report->failure_reason.empty()) {
      report->failure_reason = "UnregisterExecutionProviderLibrary failed.";
    }
    api->ReleaseEnv(env);
    env = nullptr;
  }
  get_debug_counters(&report->debug_counters);
  report->success = report->failure_reason.empty();
  return report->success ? 0 : 1;
}

}  // namespace

extern "C" int doeOrtEpSessionSmokeMain(int argc, char** argv) {
  std::string parse_error;
  const std::optional<CliOptions> options = ParseArgs(argc, argv, &parse_error);
  SessionSmokeReport report{};
  if (!options.has_value()) {
    report.failure_reason = parse_error;
    const std::string report_json = RenderReportJson(report);
    std::cerr << report_json;
    return 1;
  }

  const int exit_code = RunSessionSmoke(*options, &report);
  const std::string report_json = RenderReportJson(report);
  std::string output_error;
  if (!WriteOutputIfRequested(options->output_path, report_json, &output_error)) {
    std::cerr << output_error << '\n';
    std::cerr << report_json;
    return 1;
  }
  std::cout << report_json;
  return exit_code;
}
