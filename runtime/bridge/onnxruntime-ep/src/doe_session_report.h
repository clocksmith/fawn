/* SPDX-License-Identifier: MIT */
#ifndef DOE_SESSION_REPORT_H
#define DOE_SESSION_REPORT_H

#include "doe_session_cases.h"
#include "smoke_library.h"

namespace {

std::string JsonEscape(const std::string& value) {
  std::string escaped;
  escaped.reserve(value.size() + 8);
  for (const char ch : value) {
    switch (ch) {
      case '\\':
        escaped += "\\\\";
        break;
      case '"':
        escaped += "\\\"";
        break;
      case '\n':
        escaped += "\\n";
        break;
      case '\r':
        escaped += "\\r";
        break;
      case '\t':
        escaped += "\\t";
        break;
      default:
        if (static_cast<unsigned char>(ch) < 0x20) {
          const char digits[] = "0123456789abcdef";
          escaped += "\\u00";
          escaped += digits[(ch >> 4) & 0x0f];
          escaped += digits[ch & 0x0f];
        } else {
          escaped += ch;
        }
        break;
    }
  }
  return escaped;
}

std::string Indent(const int spaces) {
  return std::string(static_cast<size_t>(spaces), ' ');
}

const char* ErrorCodeName(const OrtErrorCode code) {
  switch (code) {
    case ORT_OK:
      return "ORT_OK";
    case ORT_FAIL:
      return "ORT_FAIL";
    case ORT_INVALID_ARGUMENT:
      return "ORT_INVALID_ARGUMENT";
    case ORT_NO_SUCHFILE:
      return "ORT_NO_SUCHFILE";
    case ORT_NO_MODEL:
      return "ORT_NO_MODEL";
    case ORT_ENGINE_ERROR:
      return "ORT_ENGINE_ERROR";
    case ORT_RUNTIME_EXCEPTION:
      return "ORT_RUNTIME_EXCEPTION";
    case ORT_INVALID_PROTOBUF:
      return "ORT_INVALID_PROTOBUF";
    case ORT_MODEL_LOADED:
      return "ORT_MODEL_LOADED";
    case ORT_NOT_IMPLEMENTED:
      return "ORT_NOT_IMPLEMENTED";
    case ORT_INVALID_GRAPH:
      return "ORT_INVALID_GRAPH";
    case ORT_EP_FAIL:
      return "ORT_EP_FAIL";
    default:
      return "ORT_ERROR_UNKNOWN";
  }
}

const char* HardwareDeviceTypeName(const OrtHardwareDeviceType device_type) {
  switch (device_type) {
    case OrtHardwareDeviceType_CPU:
      return "OrtHardwareDeviceType_CPU";
    case OrtHardwareDeviceType_GPU:
      return "OrtHardwareDeviceType_GPU";
    case OrtHardwareDeviceType_NPU:
      return "OrtHardwareDeviceType_NPU";
    default:
      return "OrtHardwareDeviceType_UNKNOWN";
  }
}

const char* SmokeModelKindName(const SmokeModelKind kind) {
  switch (kind) {
    case SmokeModelKind::kIdentity:
      return "Identity";
    case SmokeModelKind::kAdd:
      return "Add";
    case SmokeModelKind::kRelu:
      return "Relu";
    case SmokeModelKind::kSigmoid:
      return "Sigmoid";
    case SmokeModelKind::kTanh:
      return "Tanh";
    case SmokeModelKind::kGelu:
      return "Gelu";
    case SmokeModelKind::kMatMul:
      return "MatMul";
    case SmokeModelKind::kGemm:
      return "Gemm";
    case SmokeModelKind::kGemmReluGemm:
      return "Gemm->Relu->Gemm";
    case SmokeModelKind::kMatMulAdd:
      return "MatMul->Add";
    case SmokeModelKind::kMatMulAddRelu:
      return "MatMul->Add->Relu";
    case SmokeModelKind::kAddRelu:
      return "Add->Relu";
    case SmokeModelKind::kSoftmax:
      return "Softmax";
    case SmokeModelKind::kLayerNorm:
      return "LayerNormalization";
    case SmokeModelKind::kConcat:
      return "Concat";
  }
  return "Unknown";
}

size_t ExpectedInputCount(const SmokeModelKind kind) {
  switch (kind) {
    case SmokeModelKind::kIdentity:
    case SmokeModelKind::kRelu:
    case SmokeModelKind::kSigmoid:
    case SmokeModelKind::kTanh:
    case SmokeModelKind::kGelu:
    case SmokeModelKind::kSoftmax:
      return 1;
    case SmokeModelKind::kAdd:
    case SmokeModelKind::kMatMul:
    case SmokeModelKind::kAddRelu:
    case SmokeModelKind::kLayerNorm:
    case SmokeModelKind::kConcat:
      return 2;
    case SmokeModelKind::kGemm:
      return 3;
    case SmokeModelKind::kGemmReluGemm:
      return 5;
    case SmokeModelKind::kMatMulAdd:
    case SmokeModelKind::kMatMulAddRelu:
      return 3;
  }
  return 0;
}

uint64_t ExpectedClaimedNodes(const SmokeModelKind kind) {
  switch (kind) {
    case SmokeModelKind::kGemmReluGemm:
      return 3;
    case SmokeModelKind::kMatMulAddRelu:
      return 3;
    case SmokeModelKind::kMatMulAdd:
    case SmokeModelKind::kAddRelu:
      return 2;
    case SmokeModelKind::kIdentity:
    case SmokeModelKind::kAdd:
    case SmokeModelKind::kRelu:
    case SmokeModelKind::kSigmoid:
    case SmokeModelKind::kTanh:
    case SmokeModelKind::kGelu:
    case SmokeModelKind::kMatMul:
    case SmokeModelKind::kGemm:
    case SmokeModelKind::kSoftmax:
    case SmokeModelKind::kLayerNorm:
    case SmokeModelKind::kConcat:
      return 1;
  }
  return 0;
}

std::vector<const char*> InputNamesForKind(const SmokeModelKind kind) {
  switch (kind) {
    case SmokeModelKind::kIdentity:
      return {"input"};
    case SmokeModelKind::kAdd:
    case SmokeModelKind::kMatMul:
    case SmokeModelKind::kAddRelu:
      return {"lhs", "rhs"};
    case SmokeModelKind::kGemm:
    case SmokeModelKind::kMatMulAdd:
    case SmokeModelKind::kMatMulAddRelu:
      return {"lhs", "rhs", "bias"};
    case SmokeModelKind::kGemmReluGemm:
      return {"input", "hidden_w", "hidden_bias", "output_w", "output_bias"};
    case SmokeModelKind::kRelu:
    case SmokeModelKind::kSigmoid:
    case SmokeModelKind::kTanh:
    case SmokeModelKind::kGelu:
    case SmokeModelKind::kSoftmax:
      return {"input"};
    case SmokeModelKind::kLayerNorm:
      return {"X", "Scale"};
    case SmokeModelKind::kConcat:
      return {"a", "b"};
  }
  return {};
}

std::vector<std::string> DefaultOrtLibraryCandidates() {
#ifdef _WIN32
  return {"onnxruntime.dll"};
#elif defined(__APPLE__)
  return {
      "libonnxruntime.dylib",
      "/usr/local/lib/libonnxruntime.dylib",
      "/opt/homebrew/lib/libonnxruntime.dylib",
  };
#else
  return {
      "libonnxruntime.so",
      "libonnxruntime.so.1.23",
      "/usr/lib/x86_64-linux-gnu/libonnxruntime.so.1.23",
  };
#endif
}

std::optional<CliOptions> ParseArgs(const int argc, char** argv, std::string* error_out) {
  CliOptions options;
  for (int index = 1; index < argc; ++index) {
    const std::string argument = argv[index];
    auto require_value = [&](const char* flag) -> const char* {
      if (index + 1 >= argc) {
        if (error_out != nullptr) {
          *error_out = std::string("missing value for ") + flag + ".";
        }
        return nullptr;
      }
      return argv[++index];
    };
    if (argument == "--plugin-path") {
      const char* value = require_value("--plugin-path");
      if (value == nullptr) return std::nullopt;
      options.plugin_path = value;
    } else if (argument == "--ort-lib-path") {
      const char* value = require_value("--ort-lib-path");
      if (value == nullptr) return std::nullopt;
      options.ort_lib_path = value;
    } else if (argument == "--registration-name") {
      const char* value = require_value("--registration-name");
      if (value == nullptr) return std::nullopt;
      options.registration_name = value;
    } else if (argument == "--case") {
      const char* value = require_value("--case");
      if (value == nullptr) return std::nullopt;
      options.case_selector = value;
    } else if (argument == "--output") {
      const char* value = require_value("--output");
      if (value == nullptr) return std::nullopt;
      options.output_path = value;
    } else if (argument == "--help" || argument == "-h") {
      std::cout
          << "Usage: doe-ort-ep-session-smoke --plugin-path <path> [--ort-lib-path <path>] "
          << "[--registration-name <name>] [--case identity|add|relu|matmul|gemm|gemm_relu_gemm|matmul_add|matmul_add_relu|add_relu|sigmoid|tanh|gelu|softmax|layernorm|concat|all] [--output <path>]\n";
      std::exit(0);
    } else {
      if (error_out != nullptr) {
        *error_out = "unknown argument '" + argument + "'.";
      }
      return std::nullopt;
    }
  }

  if (options.plugin_path.empty()) {
    if (error_out != nullptr) {
      *error_out = "missing required --plugin-path.";
    }
    return std::nullopt;
  }

  if (options.ort_lib_path.empty()) {
    for (const auto& candidate : DefaultOrtLibraryCandidates()) {
      std::string error;
      DynamicLibrary library(candidate, &error);
      if (library.IsOpen()) {
        options.ort_lib_path = candidate;
        break;
      }
    }
    if (options.ort_lib_path.empty()) {
      if (error_out != nullptr) {
        *error_out = "unable to locate an ONNX Runtime shared library; pass --ort-lib-path explicitly.";
      }
      return std::nullopt;
    }
  }

  const bool valid_case_selector =
      options.case_selector == "all" ||
      options.case_selector == "identity" ||
      options.case_selector == "add" ||
      options.case_selector == "relu" ||
      options.case_selector == "sigmoid" ||
      options.case_selector == "tanh" ||
      options.case_selector == "gelu" ||
      options.case_selector == "matmul" ||
      options.case_selector == "gemm" ||
      options.case_selector == "gemm_relu_gemm" ||
      options.case_selector == "matmul_add" ||
      options.case_selector == "matmul_add_relu" ||
      options.case_selector == "add_relu" ||
      options.case_selector == "softmax" ||
      options.case_selector == "layernorm" ||
      options.case_selector == "concat";
  if (!valid_case_selector) {
    if (error_out != nullptr) {
      *error_out = "unsupported --case value '" + options.case_selector +
                   "'; expected one of identity, add, relu, sigmoid, tanh, gelu, matmul, gemm, gemm_relu_gemm, matmul_add, matmul_add_relu, add_relu, softmax, layernorm, concat, all.";
    }
    return std::nullopt;
  }

  return options;
}

StatusInfo CaptureStatus(const OrtApi* api, OrtStatus* status) {
  StatusInfo info{};
  if (status == nullptr) {
    return info;
  }
  info.ok = false;
  if (api != nullptr) {
    info.code = ErrorCodeName(api->GetErrorCode(status));
    const char* message = api->GetErrorMessage(status);
    info.message = message != nullptr ? message : "";
    api->ReleaseStatus(status);
  } else {
    info.code = "ORT_ERROR_UNKNOWN";
    info.message = "status returned but OrtApi was null.";
  }
  return info;
}

doe::ort_ep::DoeOrtEpDebugCounters CounterDelta(
    const doe::ort_ep::DoeOrtEpDebugCounters& before,
    const doe::ort_ep::DoeOrtEpDebugCounters& after) {
  return doe::ort_ep::DoeOrtEpDebugCounters{
      .get_capability_calls = after.get_capability_calls - before.get_capability_calls,
      .claimed_nodes = after.claimed_nodes - before.claimed_nodes,
      .claimed_identity_nodes = after.claimed_identity_nodes - before.claimed_identity_nodes,
      .claimed_add_nodes = after.claimed_add_nodes - before.claimed_add_nodes,
      .claimed_relu_nodes = after.claimed_relu_nodes - before.claimed_relu_nodes,
      .claimed_sigmoid_nodes = after.claimed_sigmoid_nodes - before.claimed_sigmoid_nodes,
      .claimed_tanh_nodes = after.claimed_tanh_nodes - before.claimed_tanh_nodes,
      .claimed_gelu_nodes = after.claimed_gelu_nodes - before.claimed_gelu_nodes,
      .claimed_matmul_nodes = after.claimed_matmul_nodes - before.claimed_matmul_nodes,
      .claimed_gemm_nodes = after.claimed_gemm_nodes - before.claimed_gemm_nodes,
      .compile_calls = after.compile_calls - before.compile_calls,
      .compiled_identity_groups = after.compiled_identity_groups - before.compiled_identity_groups,
      .compiled_add_groups = after.compiled_add_groups - before.compiled_add_groups,
      .compiled_relu_groups = after.compiled_relu_groups - before.compiled_relu_groups,
      .compiled_sigmoid_groups = after.compiled_sigmoid_groups - before.compiled_sigmoid_groups,
      .compiled_tanh_groups = after.compiled_tanh_groups - before.compiled_tanh_groups,
      .compiled_gelu_groups = after.compiled_gelu_groups - before.compiled_gelu_groups,
      .compiled_matmul_groups = after.compiled_matmul_groups - before.compiled_matmul_groups,
      .compiled_gemm_groups = after.compiled_gemm_groups - before.compiled_gemm_groups,
      .compiled_gemm_relu_gemm_groups =
          after.compiled_gemm_relu_gemm_groups - before.compiled_gemm_relu_gemm_groups,
      .compiled_matmul_add_groups = after.compiled_matmul_add_groups - before.compiled_matmul_add_groups,
      .compiled_matmul_add_relu_groups =
          after.compiled_matmul_add_relu_groups - before.compiled_matmul_add_relu_groups,
      .compiled_add_relu_groups = after.compiled_add_relu_groups - before.compiled_add_relu_groups,
      .create_state_calls = after.create_state_calls - before.create_state_calls,
      .compute_calls = after.compute_calls - before.compute_calls,
      .compute_identity_calls = after.compute_identity_calls - before.compute_identity_calls,
      .compute_add_calls = after.compute_add_calls - before.compute_add_calls,
      .compute_relu_calls = after.compute_relu_calls - before.compute_relu_calls,
      .compute_sigmoid_calls = after.compute_sigmoid_calls - before.compute_sigmoid_calls,
      .compute_tanh_calls = after.compute_tanh_calls - before.compute_tanh_calls,
      .compute_gelu_calls = after.compute_gelu_calls - before.compute_gelu_calls,
      .compute_matmul_calls = after.compute_matmul_calls - before.compute_matmul_calls,
      .compute_gemm_calls = after.compute_gemm_calls - before.compute_gemm_calls,
      .compute_gemm_relu_gemm_calls =
          after.compute_gemm_relu_gemm_calls - before.compute_gemm_relu_gemm_calls,
      .compute_matmul_add_calls = after.compute_matmul_add_calls - before.compute_matmul_add_calls,
      .compute_matmul_add_relu_calls = after.compute_matmul_add_relu_calls - before.compute_matmul_add_relu_calls,
      .compute_add_relu_calls = after.compute_add_relu_calls - before.compute_add_relu_calls,
      .release_state_calls = after.release_state_calls - before.release_state_calls,
  };
}

bool FloatVectorsEqual(const std::vector<float>& lhs, const std::vector<float>& rhs) {
  if (lhs.size() != rhs.size()) {
    return false;
  }
  // Element-wise equality with small absolute tolerance to accommodate ULP-level
  // float32 differences between literal expected values and runtime-computed
  // values (e.g., transcendental functions like Gelu/Sigmoid where the literal
  // truncation in source can differ from std::exp/std::erf output by a few ULPs).
  // Existing exact-arithmetic ops (Identity/Add/Relu/MatMul/Gemm) still match
  // exactly under this tolerance.
  constexpr float kAbsTolerance = 1e-5f;
  for (size_t i = 0; i < lhs.size(); ++i) {
    const float diff = std::fabs(lhs[i] - rhs[i]);
    if (diff > kAbsTolerance) {
      return false;
    }
  }
  return true;
}

std::string RenderFloatArrayJson(const std::vector<float>& values) {
  std::ostringstream json;
  json << '[';
  for (size_t index = 0; index < values.size(); ++index) {
    if (index != 0) {
      json << ", ";
    }
    json << values[index];
  }
  json << ']';
  return json.str();
}

std::string RenderInt64ArrayJson(const std::vector<int64_t>& values) {
  std::ostringstream json;
  json << '[';
  for (size_t index = 0; index < values.size(); ++index) {
    if (index != 0) {
      json << ", ";
    }
    json << values[index];
  }
  json << ']';
  return json.str();
}

std::string RenderStatusJson(const StatusInfo& status, const int indent_spaces) {
  const std::string indent = Indent(indent_spaces);
  const std::string child_indent = Indent(indent_spaces + 2);
  std::ostringstream json;
  json << "{\n";
  json << child_indent << "\"ok\": " << (status.ok ? "true" : "false") << ",\n";
  json << child_indent << "\"code\": \"" << JsonEscape(status.code) << "\",\n";
  json << child_indent << "\"message\": \"" << JsonEscape(status.message) << "\"\n";
  json << indent << '}';
  return json.str();
}

std::string RenderCountersJson(const doe::ort_ep::DoeOrtEpDebugCounters& counters, const int indent_spaces) {
  const std::string indent = Indent(indent_spaces);
  const std::string child_indent = Indent(indent_spaces + 2);
  std::ostringstream json;
  json << "{\n";
  json << child_indent << "\"getCapabilityCalls\": " << counters.get_capability_calls << ",\n";
  json << child_indent << "\"claimedNodes\": " << counters.claimed_nodes << ",\n";
  json << child_indent << "\"claimedIdentityNodes\": " << counters.claimed_identity_nodes << ",\n";
  json << child_indent << "\"claimedAddNodes\": " << counters.claimed_add_nodes << ",\n";
  json << child_indent << "\"claimedReluNodes\": " << counters.claimed_relu_nodes << ",\n";
  json << child_indent << "\"claimedSigmoidNodes\": " << counters.claimed_sigmoid_nodes << ",\n";
  json << child_indent << "\"claimedTanhNodes\": " << counters.claimed_tanh_nodes << ",\n";
  json << child_indent << "\"claimedGeluNodes\": " << counters.claimed_gelu_nodes << ",\n";
  json << child_indent << "\"claimedMatMulNodes\": " << counters.claimed_matmul_nodes << ",\n";
  json << child_indent << "\"claimedGemmNodes\": " << counters.claimed_gemm_nodes << ",\n";
  json << child_indent << "\"claimedSoftmaxNodes\": " << counters.claimed_softmax_nodes << ",\n";
  json << child_indent << "\"claimedLayerNormNodes\": " << counters.claimed_layernorm_nodes << ",\n";
  json << child_indent << "\"claimedConcatNodes\": " << counters.claimed_concat_nodes << ",\n";
  json << child_indent << "\"compileCalls\": " << counters.compile_calls << ",\n";
  json << child_indent << "\"compiledIdentityGroups\": " << counters.compiled_identity_groups << ",\n";
  json << child_indent << "\"compiledAddGroups\": " << counters.compiled_add_groups << ",\n";
  json << child_indent << "\"compiledReluGroups\": " << counters.compiled_relu_groups << ",\n";
  json << child_indent << "\"compiledSigmoidGroups\": " << counters.compiled_sigmoid_groups << ",\n";
  json << child_indent << "\"compiledTanhGroups\": " << counters.compiled_tanh_groups << ",\n";
  json << child_indent << "\"compiledGeluGroups\": " << counters.compiled_gelu_groups << ",\n";
  json << child_indent << "\"compiledMatMulGroups\": " << counters.compiled_matmul_groups << ",\n";
  json << child_indent << "\"compiledGemmGroups\": " << counters.compiled_gemm_groups << ",\n";
  json << child_indent << "\"compiledGemmReluGemmGroups\": " << counters.compiled_gemm_relu_gemm_groups << ",\n";
  json << child_indent << "\"compiledMatMulAddGroups\": " << counters.compiled_matmul_add_groups << ",\n";
  json << child_indent << "\"compiledMatMulAddReluGroups\": " << counters.compiled_matmul_add_relu_groups << ",\n";
  json << child_indent << "\"compiledAddReluGroups\": " << counters.compiled_add_relu_groups << ",\n";
  json << child_indent << "\"compiledSoftmaxGroups\": " << counters.compiled_softmax_groups << ",\n";
  json << child_indent << "\"compiledLayerNormGroups\": " << counters.compiled_layernorm_groups << ",\n";
  json << child_indent << "\"compiledConcatGroups\": " << counters.compiled_concat_groups << ",\n";
  json << child_indent << "\"createStateCalls\": " << counters.create_state_calls << ",\n";
  json << child_indent << "\"computeCalls\": " << counters.compute_calls << ",\n";
  json << child_indent << "\"computeIdentityCalls\": " << counters.compute_identity_calls << ",\n";
  json << child_indent << "\"computeAddCalls\": " << counters.compute_add_calls << ",\n";
  json << child_indent << "\"computeReluCalls\": " << counters.compute_relu_calls << ",\n";
  json << child_indent << "\"computeSigmoidCalls\": " << counters.compute_sigmoid_calls << ",\n";
  json << child_indent << "\"computeTanhCalls\": " << counters.compute_tanh_calls << ",\n";
  json << child_indent << "\"computeGeluCalls\": " << counters.compute_gelu_calls << ",\n";
  json << child_indent << "\"computeMatMulCalls\": " << counters.compute_matmul_calls << ",\n";
  json << child_indent << "\"computeGemmCalls\": " << counters.compute_gemm_calls << ",\n";
  json << child_indent << "\"computeGemmReluGemmCalls\": " << counters.compute_gemm_relu_gemm_calls << ",\n";
  json << child_indent << "\"computeMatMulAddCalls\": " << counters.compute_matmul_add_calls << ",\n";
  json << child_indent << "\"computeMatMulAddReluCalls\": " << counters.compute_matmul_add_relu_calls << ",\n";
  json << child_indent << "\"computeAddReluCalls\": " << counters.compute_add_relu_calls << ",\n";
  json << child_indent << "\"computeSoftmaxCalls\": " << counters.compute_softmax_calls << ",\n";
  json << child_indent << "\"computeLayerNormCalls\": " << counters.compute_layernorm_calls << ",\n";
  json << child_indent << "\"computeConcatCalls\": " << counters.compute_concat_calls << ",\n";
  json << child_indent << "\"releaseStateCalls\": " << counters.release_state_calls << '\n';
  json << indent << '}';
  return json.str();
}

std::string RenderCaseJson(const SmokeCaseResult& result, const int indent_spaces) {
  const std::string indent = Indent(indent_spaces);
  const std::string child_indent = Indent(indent_spaces + 2);
  std::ostringstream json;
  json << "{\n";
  json << child_indent << "\"caseName\": \"" << JsonEscape(result.case_name) << "\",\n";
  json << child_indent << "\"modelKind\": \"" << JsonEscape(result.model_kind) << "\",\n";
  json << child_indent << "\"success\": " << (result.success ? "true" : "false") << ",\n";
  json << child_indent << "\"failureReason\": \"" << JsonEscape(result.failure_reason) << "\",\n";
  json << child_indent << "\"sessionInputsHaveEpDevice\": "
       << (result.session_inputs_have_ep_device ? "true" : "false") << ",\n";
  json << child_indent << "\"outputsMatch\": " << (result.outputs_match ? "true" : "false") << ",\n";
  json << child_indent << "\"routedThroughDoe\": " << (result.routed_through_doe ? "true" : "false") << ",\n";
  json << child_indent << "\"expectedClaimedNodes\": " << result.expected_claimed_nodes << ",\n";
  json << child_indent << "\"expectedOutputShape\": " << RenderInt64ArrayJson(result.expected_output_shape) << ",\n";
  json << child_indent << "\"actualOutputShape\": " << RenderInt64ArrayJson(result.actual_output_shape) << ",\n";
  json << child_indent << "\"expectedOutput\": " << RenderFloatArrayJson(result.expected_output) << ",\n";
  json << child_indent << "\"actualOutput\": " << RenderFloatArrayJson(result.actual_output) << ",\n";
  json << child_indent << "\"debugCountersBefore\": " << RenderCountersJson(result.debug_counters_before, indent_spaces + 2)
       << ",\n";
  json << child_indent << "\"debugCountersAfter\": " << RenderCountersJson(result.debug_counters_after, indent_spaces + 2)
       << ",\n";
  json << child_indent << "\"debugCountersDelta\": " << RenderCountersJson(result.debug_counters_delta, indent_spaces + 2)
       << ",\n";
  json << child_indent << "\"operations\": {\n";
  json << child_indent << "  \"createModel\": " << RenderStatusJson(result.create_model_status, indent_spaces + 4) << ",\n";
  json << child_indent << "  \"createSessionFromModel\": "
       << RenderStatusJson(result.create_session_status, indent_spaces + 4) << ",\n";
  json << child_indent << "  \"run\": " << RenderStatusJson(result.run_status, indent_spaces + 4) << '\n';
  json << child_indent << "}\n";
  json << indent << '}';
  return json.str();
}

std::string RenderReportJson(const SessionSmokeReport& report) {
  std::ostringstream json;
  json << "{\n";
  json << "  \"success\": " << (report.success ? "true" : "false") << ",\n";
  json << "  \"failureReason\": \"" << JsonEscape(report.failure_reason) << "\",\n";
  json << "  \"pluginPath\": \"" << JsonEscape(report.plugin_path) << "\",\n";
  json << "  \"ortLibraryPath\": \"" << JsonEscape(report.ort_lib_path) << "\",\n";
  json << "  \"caseSelector\": \"" << JsonEscape(report.case_selector) << "\",\n";
  json << "  \"ortRuntimeVersion\": \"" << JsonEscape(report.ort_runtime_version) << "\",\n";
  json << "  \"ortHeaderApiVersion\": " << report.ort_header_api_version << ",\n";
  json << "  \"ortApiVersionRequested\": " << report.ort_api_version_requested << ",\n";
  json << "  \"selectedEp\": {\n";
  json << "    \"discoveredDeviceCount\": " << report.discovered_ep_device_count << ",\n";
  json << "    \"name\": \"" << JsonEscape(report.selected_ep_name) << "\",\n";
  json << "    \"vendor\": \"" << JsonEscape(report.selected_ep_vendor) << "\",\n";
  json << "    \"hardwareDeviceType\": \"" << JsonEscape(report.selected_hardware_device_type) << "\"\n";
  json << "  },\n";
  json << "  \"pluginDebug\": {\n";
  json << "    \"symbolsLoaded\": " << (report.debug_symbols_loaded ? "true" : "false") << ",\n";
  json << "    \"finalCounters\": " << RenderCountersJson(report.debug_counters, 4) << '\n';
  json << "  },\n";
  json << "  \"operations\": {\n";
  json << "    \"registerExecutionProviderLibrary\": " << RenderStatusJson(report.register_library_status, 4) << ",\n";
  json << "    \"getEpDevices\": " << RenderStatusJson(report.get_ep_devices_status, 4) << ",\n";
  json << "    \"appendExecutionProviderV2\": " << RenderStatusJson(report.append_ep_status, 4) << '\n';
  json << "  },\n";
  json << "  \"cases\": [\n";
  for (size_t index = 0; index < report.cases.size(); ++index) {
    json << "    " << RenderCaseJson(report.cases[index], 4);
    if (index + 1 != report.cases.size()) {
      json << ',';
    }
    json << '\n';
  }
  json << "  ]\n";
  json << "}\n";
  return json.str();
}

bool WriteOutputIfRequested(const std::optional<std::string>& output_path, const std::string& contents, std::string* error_out) {
  if (!output_path.has_value()) {
    return true;
  }
  std::ofstream stream(*output_path, std::ios::binary | std::ios::trunc);
  if (!stream.is_open()) {
    if (error_out != nullptr) {
      *error_out = "failed to open output path '" + *output_path + "'.";
    }
    return false;
  }
  stream << contents;
  if (!stream.good()) {
    if (error_out != nullptr) {
      *error_out = "failed to write output path '" + *output_path + "'.";
    }
    return false;
  }
  return true;
}

}  // namespace

#endif
