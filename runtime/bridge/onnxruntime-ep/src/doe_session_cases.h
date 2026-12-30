/* SPDX-License-Identifier: MIT */
#ifndef DOE_SESSION_CASES_H
#define DOE_SESSION_CASES_H

#include "../vendor/onnxruntime/include/onnxruntime_c_api.h"
#include "doe_ort_ep.h"
#include "doe_ort_ep_api_version.h"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <optional>
#include <sstream>
#include <string>
#include <utility>
#include <vector>

namespace {

constexpr const char* kDefaultRegistrationName = "DoeExecutionProvider";
constexpr ONNXTensorElementDataType kSmokeElementType = ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT;
constexpr size_t kSingleOutputCount = 1;

using OrtGetApiBaseFn = const OrtApiBase* (*)();
using DoeOrtEpResetDebugCountersFn = void (*)();
using DoeOrtEpGetDebugCountersFn = void (*)(doe::ort_ep::DoeOrtEpDebugCounters*);

enum class SmokeModelKind : uint8_t {
  kIdentity,
  kAdd,
  kRelu,
  kSigmoid,
  kTanh,
  kGelu,
  kMatMul,
  kGemm,
  kGemmReluGemm,
  kMatMulAdd,
  kMatMulAddRelu,
  kAddRelu,
  kSoftmax,
  kLayerNorm,
  kConcat,
};

struct CliOptions {
  std::string plugin_path;
  std::string ort_lib_path;
  std::string registration_name = kDefaultRegistrationName;
  std::string case_selector = "all";
  std::optional<std::string> output_path;
};

struct StatusInfo {
  bool ok = true;
  std::string code = "ORT_OK";
  std::string message;
};

struct SmokeCaseSpec {
  std::string case_name;
  SmokeModelKind model_kind = SmokeModelKind::kAdd;
  std::vector<std::vector<int64_t>> input_dims;
  std::vector<int64_t> output_dims;
  std::vector<std::vector<float>> inputs;
  std::vector<float> expected_output;
};

struct SmokeCaseResult {
  std::string case_name;
  std::string model_kind;
  bool success = false;
  std::string failure_reason;
  bool session_inputs_have_ep_device = false;
  bool outputs_match = false;
  bool routed_through_doe = false;
  uint64_t expected_claimed_nodes = 0;
  std::vector<int64_t> expected_output_shape;
  std::vector<int64_t> actual_output_shape;
  std::vector<float> expected_output;
  std::vector<float> actual_output;
  doe::ort_ep::DoeOrtEpDebugCounters debug_counters_before{};
  doe::ort_ep::DoeOrtEpDebugCounters debug_counters_after{};
  doe::ort_ep::DoeOrtEpDebugCounters debug_counters_delta{};
  StatusInfo create_model_status;
  StatusInfo create_session_status;
  StatusInfo run_status;
};

struct SessionSmokeReport {
  bool success = false;
  std::string failure_reason;
  std::string plugin_path;
  std::string ort_lib_path;
  std::string case_selector = "all";
  std::string ort_runtime_version;
  uint32_t ort_header_api_version = ORT_API_VERSION;
  uint32_t ort_api_version_requested = doe::ort_ep::kOrtPluginEpRuntimeApiVersion;
  size_t discovered_ep_device_count = 0;
  std::string selected_ep_name;
  std::string selected_ep_vendor;
  std::string selected_hardware_device_type;
  bool debug_symbols_loaded = false;
  doe::ort_ep::DoeOrtEpDebugCounters debug_counters{};
  StatusInfo register_library_status;
  StatusInfo get_ep_devices_status;
  StatusInfo append_ep_status;
  std::vector<SmokeCaseResult> cases;
};

}  // namespace

#endif
