/* SPDX-License-Identifier: MIT */
#ifndef ORT_INCUMBENT_CASES_H
#define ORT_INCUMBENT_CASES_H

#include "../vendor/onnxruntime/include/onnxruntime_c_api.h"
#include "doe_ort_ep_api_version.h"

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

constexpr const char* kDefaultProviderName = "WebGPU";
constexpr ONNXTensorElementDataType kSmokeElementType = ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT;
constexpr size_t kSingleOutputCount = 1;

using OrtGetApiBaseFn = const OrtApiBase* (*)();

enum class SmokeModelKind : uint8_t {
  kAdd,
  kRelu,
  kMatMul,
  kMatMulAdd,
  kMatMulAddRelu,
  kAddRelu,
};

struct CliOptions {
  std::string ort_lib_path;
  std::string provider_name = kDefaultProviderName;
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
  bool outputs_match = false;
  std::vector<int64_t> expected_output_shape;
  std::vector<int64_t> actual_output_shape;
  std::vector<float> expected_output;
  std::vector<float> actual_output;
  StatusInfo create_model_status;
  StatusInfo create_session_status;
  StatusInfo run_status;
};

struct SessionSmokeReport {
  bool success = false;
  std::string failure_reason;
  std::string ort_lib_path;
  std::string provider_name = kDefaultProviderName;
  std::string case_selector = "all";
  std::string ort_runtime_version;
  uint32_t ort_header_api_version = ORT_API_VERSION;
  uint32_t ort_api_version_requested = doe::ort_ep::kOrtPluginEpRuntimeApiVersion;
  std::vector<std::string> available_providers;
  StatusInfo create_env_status;
  StatusInfo create_session_options_status;
  StatusInfo append_provider_status;
  std::vector<SmokeCaseResult> cases;
};

}  // namespace

#endif
