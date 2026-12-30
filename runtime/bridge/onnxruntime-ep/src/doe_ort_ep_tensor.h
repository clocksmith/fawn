/* SPDX-License-Identifier: MIT */
#ifndef DOE_ORT_EP_TENSOR_H
#define DOE_ORT_EP_TENSOR_H

#include "doe_ort_ep.h"

#include <array>
#include <atomic>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <limits>
#include <memory>
#include <sstream>
#include <string>
#include <string_view>
#include <unordered_set>
#include <utility>
#include <vector>

namespace doe::ort_ep {

namespace {

constexpr const char* kCompatibilityInfo = "doe-ort-basic-ops-ep-v7";
constexpr const char* kOnnxDomain = "";
constexpr const char* kOnnxAiDomain = "ai.onnx";
constexpr const char* kGemmAlphaAttribute = "alpha";
constexpr const char* kGemmBetaAttribute = "beta";
constexpr const char* kGemmTransAAttribute = "transA";
constexpr const char* kGemmTransBAttribute = "transB";
constexpr const char* kAxisAttribute = "axis";
constexpr ONNXTensorElementDataType kSupportedElementType = ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT;
constexpr size_t kUnaryInputCount = 1;
constexpr size_t kBinaryInputCount = 2;
constexpr size_t kTernaryInputCount = 3;
constexpr size_t kQuinaryInputCount = 5;
constexpr size_t kSingleOutputCount = 1;
constexpr size_t kMatrixRank = 2;
constexpr size_t kNoInferredInput = std::numeric_limits<size_t>::max();
constexpr float kSupportedGemmAlpha = 1.0f;
constexpr float kSupportedGemmBeta = 1.0f;
constexpr int64_t kSupportedGemmTransA = 0;
constexpr int64_t kSupportedGemmTransB = 0;
constexpr float kDefaultLayerNormEpsilon = 1e-5f;

enum class CompiledOpKind : uint8_t {
  kIdentity = 0,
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

constexpr size_t kCompiledOpKindCount = 15;

constexpr size_t OpIndex(const CompiledOpKind kind) {
  return static_cast<size_t>(kind);
}

struct ClaimIncrement {
  CompiledOpKind kind;
  uint8_t count;
};

struct OpKindMetadata {
  CompiledOpKind kind;
  const char* display_name;
  const char* single_node_op;
  size_t expected_inputs;
  size_t claimed_node_count;
  std::array<ClaimIncrement, 3> claim_breakdown;
};

constexpr std::array<OpKindMetadata, kCompiledOpKindCount> kOpMetadata{{
    {CompiledOpKind::kIdentity, "Identity", "Identity", kUnaryInputCount, 1,
     {{{CompiledOpKind::kIdentity, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kAdd, "Add", "Add", kBinaryInputCount, 1,
     {{{CompiledOpKind::kAdd, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kRelu, "Relu", "Relu", kUnaryInputCount, 1,
     {{{CompiledOpKind::kRelu, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kSigmoid, "Sigmoid", "Sigmoid", kUnaryInputCount, 1,
     {{{CompiledOpKind::kSigmoid, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kTanh, "Tanh", "Tanh", kUnaryInputCount, 1,
     {{{CompiledOpKind::kTanh, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kGelu, "Gelu", "Gelu", kUnaryInputCount, 1,
     {{{CompiledOpKind::kGelu, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kMatMul, "MatMul", "MatMul", kBinaryInputCount, 1,
     {{{CompiledOpKind::kMatMul, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kGemm, "Gemm", "Gemm", kTernaryInputCount, 1,
     {{{CompiledOpKind::kGemm, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kGemmReluGemm, "Gemm->Relu->Gemm", nullptr, kQuinaryInputCount, 3,
     {{{CompiledOpKind::kGemm, 2}, {CompiledOpKind::kRelu, 1}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kMatMulAdd, "MatMul->Add", nullptr, kTernaryInputCount, 2,
     {{{CompiledOpKind::kMatMul, 1}, {CompiledOpKind::kAdd, 1}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kMatMulAddRelu, "MatMul->Add->Relu", nullptr, kTernaryInputCount, 3,
     {{{CompiledOpKind::kMatMul, 1}, {CompiledOpKind::kAdd, 1}, {CompiledOpKind::kRelu, 1}}}},
    {CompiledOpKind::kAddRelu, "Add->Relu", nullptr, kBinaryInputCount, 2,
     {{{CompiledOpKind::kAdd, 1}, {CompiledOpKind::kRelu, 1}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kSoftmax, "Softmax", "Softmax", kUnaryInputCount, 1,
     {{{CompiledOpKind::kSoftmax, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kLayerNorm, "LayerNormalization", "LayerNormalization", kBinaryInputCount, 1,
     {{{CompiledOpKind::kLayerNorm, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
    {CompiledOpKind::kConcat, "Concat", "Concat", kBinaryInputCount, 1,
     {{{CompiledOpKind::kConcat, 1}, {CompiledOpKind::kIdentity, 0}, {CompiledOpKind::kIdentity, 0}}}},
}};

struct TensorValueDescriptor {
  const OrtValueInfo* value_info = nullptr;
  std::string name;
  ONNXTensorElementDataType element_type = ONNX_TENSOR_ELEMENT_DATA_TYPE_UNDEFINED;
  std::vector<int64_t> dims;
  size_t element_count = 0;
};

struct SupportedNodeSpec {
  const OrtNode* node = nullptr;
  CompiledOpKind kind = CompiledOpKind::kIdentity;
  std::string node_name;
  std::vector<TensorValueDescriptor> inputs;
  std::vector<TensorValueDescriptor> outputs;
};

struct SupportedGraphSpec {
  CompiledOpKind kind = CompiledOpKind::kIdentity;
  std::string default_node_name;
  std::vector<const OrtNode*> fused_nodes;
  std::vector<std::string> logical_input_names;
};

struct CompiledComputeState {
  std::string node_name;
  CompiledOpKind op_kind = CompiledOpKind::kIdentity;
};

struct CompiledNodeComputeInfo {
  OrtNodeComputeInfo base{};
  ApiBindings bindings{};
  std::string node_name;
  CompiledOpKind op_kind = CompiledOpKind::kIdentity;
  std::array<size_t, kQuinaryInputCount> input_binding_indices{0, 1, 2, 3, 4};
  size_t input_binding_count = 0;
};

struct RuntimeTensorDescriptor {
  ONNXTensorElementDataType element_type = ONNX_TENSOR_ELEMENT_DATA_TYPE_UNDEFINED;
  std::vector<int64_t> dims;
  size_t element_count = 0;
};

CompiledNodeComputeInfo& ComputeInfoSelf(OrtNodeComputeInfo* this_ptr) {
  return *reinterpret_cast<CompiledNodeComputeInfo*>(this_ptr);
}

OrtStatus* MakeInvalidArgumentStatus(const OrtApi* api, const char* message) {
  return MakeStatus(api, ORT_INVALID_ARGUMENT, message);
}

OrtStatus* MakeInvalidGraphStatus(const OrtApi* api, const std::string& message) {
  return MakeStatus(api, ORT_INVALID_GRAPH, message.c_str());
}

OrtStatus* MakeNotImplementedStatus(const OrtApi* api, const std::string& message) {
  return MakeStatus(api, ORT_NOT_IMPLEMENTED, message.c_str());
}

const char* CompiledOpKindName(const CompiledOpKind kind) {
  const size_t idx = OpIndex(kind);
  return idx < kOpMetadata.size() ? kOpMetadata[idx].display_name : "unknown";
}

size_t ExpectedInputCountForKind(const CompiledOpKind kind) {
  const size_t idx = OpIndex(kind);
  return idx < kOpMetadata.size() ? kOpMetadata[idx].expected_inputs : 0;
}

bool LookupSingleNodeOp(const std::string_view operator_type, CompiledOpKind* kind_out, size_t* expected_inputs_out) {
  for (const OpKindMetadata& entry : kOpMetadata) {
    if (entry.single_node_op != nullptr && operator_type == entry.single_node_op) {
      *kind_out = entry.kind;
      *expected_inputs_out = entry.expected_inputs;
      return true;
    }
  }
  return false;
}

bool IsSupportedOnnxDomain(const char* domain) {
  if (domain == nullptr) {
    return true;
  }
  const std::string_view domain_view(domain);
  return domain_view == kOnnxDomain || domain_view == kOnnxAiDomain;
}

std::string ShapeString(const std::vector<int64_t>& dims) {
  std::ostringstream shape;
  shape << '[';
  for (size_t index = 0; index < dims.size(); ++index) {
    if (index != 0) {
      shape << ", ";
    }
    shape << dims[index];
  }
  shape << ']';
  return shape.str();
}

template <typename TensorDescriptor>
bool SameShape(const TensorDescriptor& lhs, const TensorDescriptor& rhs) {
  return lhs.dims == rhs.dims;
}

template <typename TensorDescriptor>
bool SameTypeAndShape(const TensorDescriptor& lhs, const TensorDescriptor& rhs) {
  return lhs.element_type == rhs.element_type && SameShape(lhs, rhs);
}

template <typename TensorDescriptor>
bool IsRank2Matrix(const TensorDescriptor& descriptor) {
  return descriptor.dims.size() == kMatrixRank;
}

template <typename TensorDescriptor>
bool IsStaticMatMulShape(
    const TensorDescriptor& lhs,
    const TensorDescriptor& rhs,
    const TensorDescriptor& output) {
  if (!IsRank2Matrix(lhs) || !IsRank2Matrix(rhs) || !IsRank2Matrix(output)) {
    return false;
  }
  if (lhs.element_type != rhs.element_type || lhs.element_type != output.element_type) {
    return false;
  }
  if (lhs.dims[1] != rhs.dims[0]) {
    return false;
  }
  return output.dims[0] == lhs.dims[0] && output.dims[1] == rhs.dims[1];
}

template <typename TensorDescriptor>
bool InferStaticMatMulOutput(
    const TensorDescriptor& lhs,
    const TensorDescriptor& rhs,
    TensorDescriptor* output_out) {
  if (output_out == nullptr) {
    return false;
  }
  if (!IsRank2Matrix(lhs) || !IsRank2Matrix(rhs) || lhs.element_type != rhs.element_type || lhs.dims[1] != rhs.dims[0]) {
    return false;
  }
  output_out->element_type = lhs.element_type;
  output_out->dims = {lhs.dims[0], rhs.dims[1]};
  output_out->element_count = static_cast<size_t>(lhs.dims[0] * rhs.dims[1]);
  return true;
}

}  // namespace
}  // namespace doe::ort_ep

#endif
