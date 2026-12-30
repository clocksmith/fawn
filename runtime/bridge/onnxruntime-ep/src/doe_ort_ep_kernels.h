/* SPDX-License-Identifier: MIT */
#ifndef DOE_ORT_EP_KERNELS_H
#define DOE_ORT_EP_KERNELS_H

#include "doe_ort_ep_tensor.h"

namespace doe::ort_ep {
namespace {

OrtStatus* GetRuntimeTensorDescriptor(
    const OrtApi* api,
    const OrtValue* value,
    RuntimeTensorDescriptor* descriptor_out) {
  if (descriptor_out == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP requires a descriptor_out output pointer.");
  }
  *descriptor_out = RuntimeTensorDescriptor{};
  if (value == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP received a null tensor value.");
  }

  OrtTensorTypeAndShapeInfo* tensor_info = nullptr;
  OrtStatus* status = api->GetTensorTypeAndShape(value, &tensor_info);
  if (status != nullptr) return status;

  status = api->GetTensorElementType(tensor_info, &descriptor_out->element_type);
  if (status != nullptr) {
    api->ReleaseTensorTypeAndShapeInfo(tensor_info);
    return status;
  }
  if (descriptor_out->element_type != kSupportedElementType) {
    api->ReleaseTensorTypeAndShapeInfo(tensor_info);
    return MakeNotImplementedStatus(api, "Doe ORT plugin EP currently supports float32 tensors only.");
  }

  size_t rank = 0;
  status = api->GetDimensionsCount(tensor_info, &rank);
  if (status != nullptr) {
    api->ReleaseTensorTypeAndShapeInfo(tensor_info);
    return status;
  }

  descriptor_out->dims.assign(rank, 0);
  if (rank != 0) {
    status = api->GetDimensions(tensor_info, descriptor_out->dims.data(), descriptor_out->dims.size());
    if (status != nullptr) {
      api->ReleaseTensorTypeAndShapeInfo(tensor_info);
      return status;
    }
  }

  for (const int64_t dim : descriptor_out->dims) {
    if (dim < 0) {
      api->ReleaseTensorTypeAndShapeInfo(tensor_info);
      return MakeInvalidGraphStatus(api, "Doe ORT plugin EP requires concrete runtime tensor shapes.");
    }
  }

  status = api->GetTensorShapeElementCount(tensor_info, &descriptor_out->element_count);
  api->ReleaseTensorTypeAndShapeInfo(tensor_info);
  return status;
}

OrtStatus* ValidateRuntimeArity(
    const CompiledNodeComputeInfo& info,
    OrtKernelContext* kernel_context,
    const size_t expected_inputs,
    const size_t expected_outputs) {
  size_t input_count = 0;
  OrtStatus* status = info.bindings.api->KernelContext_GetInputCount(kernel_context, &input_count);
  if (status != nullptr) return status;
  if (input_count != expected_inputs) {
    std::ostringstream message;
    message << "Doe ORT plugin EP " << CompiledOpKindName(info.op_kind) << " slice expects exactly " << expected_inputs
            << " inputs but received " << input_count << '.';
    return MakeInvalidGraphStatus(info.bindings.api, message.str());
  }

  size_t output_count = 0;
  status = info.bindings.api->KernelContext_GetOutputCount(kernel_context, &output_count);
  if (status != nullptr) return status;
  if (output_count != expected_outputs) {
    std::ostringstream message;
    message << "Doe ORT plugin EP " << CompiledOpKindName(info.op_kind) << " slice expects exactly "
            << expected_outputs << " outputs but received " << output_count << '.';
    return MakeInvalidGraphStatus(info.bindings.api, message.str());
  }
  return nullptr;
}

OrtStatus* GetKernelInputData(
    const CompiledNodeComputeInfo& info,
    OrtKernelContext* kernel_context,
    const size_t logical_input_index,
    RuntimeTensorDescriptor* descriptor_out,
    const float** data_out) {
  if (logical_input_index >= info.input_binding_count || logical_input_index >= info.input_binding_indices.size()) {
    std::ostringstream message;
    message << "Doe ORT plugin EP " << CompiledOpKindName(info.op_kind)
            << " slice does not have a bound graph input at logical index " << logical_input_index << '.';
    return MakeInvalidGraphStatus(info.bindings.api, message.str());
  }

  const size_t input_index = info.input_binding_indices[logical_input_index];
  if (input_index >= info.input_binding_count) {
    std::ostringstream message;
    message << "Doe ORT plugin EP " << CompiledOpKindName(info.op_kind)
            << " slice resolved logical input " << logical_input_index << " to invalid kernel input index "
            << input_index << '.';
    return MakeInvalidGraphStatus(info.bindings.api, message.str());
  }

  if (descriptor_out == nullptr || data_out == nullptr) {
    return MakeInvalidArgumentStatus(
        info.bindings.api,
        "Doe ORT plugin EP requires descriptor_out and data_out output pointers when reading kernel inputs.");
  }

  const OrtValue* input = nullptr;
  OrtStatus* status = info.bindings.api->KernelContext_GetInput(kernel_context, input_index, &input);
  if (status != nullptr) return status;
  if (input == nullptr) {
    std::ostringstream message;
    message << "Doe ORT plugin EP received a null input tensor at index " << input_index << '.';
    return MakeInvalidGraphStatus(info.bindings.api, message.str());
  }

  status = GetRuntimeTensorDescriptor(info.bindings.api, input, descriptor_out);
  if (status != nullptr) return status;

  const void* data = nullptr;
  status = info.bindings.api->GetTensorData(input, &data);
  if (status != nullptr) return status;
  if (data == nullptr) {
    std::ostringstream message;
    message << "Doe ORT plugin EP received null tensor data for input " << input_index << '.';
    return MakeInvalidGraphStatus(info.bindings.api, message.str());
  }

  *data_out = static_cast<const float*>(data);
  return nullptr;
}

OrtStatus* CreateKernelOutput(
    const CompiledNodeComputeInfo& info,
    OrtKernelContext* kernel_context,
    const RuntimeTensorDescriptor& shape_source,
    float** output_data_out) {
  if (output_data_out == nullptr) {
    return MakeInvalidArgumentStatus(info.bindings.api, "Doe ORT plugin EP requires an output_data_out pointer.");
  }

  OrtValue* output = nullptr;
  OrtStatus* status = info.bindings.api->KernelContext_GetOutput(
      kernel_context,
      0,
      shape_source.dims.empty() ? nullptr : shape_source.dims.data(),
      shape_source.dims.size(),
      &output);
  if (status != nullptr) return status;
  if (output == nullptr) {
    return MakeStatus(info.bindings.api, ORT_FAIL, "Doe ORT plugin EP failed to allocate an output tensor.");
  }

  void* output_data = nullptr;
  status = info.bindings.api->GetTensorMutableData(output, &output_data);
  if (status != nullptr) return status;
  if (output_data == nullptr) {
    return MakeStatus(info.bindings.api, ORT_FAIL, "Doe ORT plugin EP received null output storage from ORT.");
  }

  *output_data_out = static_cast<float*>(output_data);
  return nullptr;
}

OrtStatus* ValidateSameRuntimeShape(
    const CompiledNodeComputeInfo& info,
    const char* lhs_label,
    const RuntimeTensorDescriptor& lhs,
    const char* rhs_label,
    const RuntimeTensorDescriptor& rhs) {
  if (SameTypeAndShape(lhs, rhs)) {
    return nullptr;
  }

  std::ostringstream message;
  message << "Doe ORT plugin EP " << CompiledOpKindName(info.op_kind) << " slice requires exact-shape float32 tensors; "
          << lhs_label << " has shape " << ShapeString(lhs.dims) << " while " << rhs_label << " has shape "
          << ShapeString(rhs.dims) << '.';
  return MakeInvalidGraphStatus(info.bindings.api, message.str());
}

OrtStatus* ValidateRuntimeMatMulShape(
    const CompiledNodeComputeInfo& info,
    const RuntimeTensorDescriptor& lhs,
    const RuntimeTensorDescriptor& rhs,
    RuntimeTensorDescriptor* output_descriptor_out) {
  if (output_descriptor_out == nullptr) {
    return MakeInvalidArgumentStatus(
        info.bindings.api,
        "Doe ORT plugin EP requires an output_descriptor_out pointer when validating MatMul.");
  }

  if (!IsRank2Matrix(lhs) || !IsRank2Matrix(rhs)) {
    std::ostringstream message;
    message << "Doe ORT plugin EP MatMul slice requires rank-2 float32 inputs; input0 has shape "
            << ShapeString(lhs.dims) << " and input1 has shape " << ShapeString(rhs.dims) << '.';
    return MakeInvalidGraphStatus(info.bindings.api, message.str());
  }
  if (lhs.element_type != rhs.element_type) {
    return MakeInvalidGraphStatus(info.bindings.api, "Doe ORT plugin EP MatMul slice requires matching float32 inputs.");
  }
  if (lhs.dims[1] != rhs.dims[0]) {
    std::ostringstream message;
    message << "Doe ORT plugin EP MatMul slice requires exact matrix inner dimensions; input0 has shape "
            << ShapeString(lhs.dims) << " and input1 has shape " << ShapeString(rhs.dims) << '.';
    return MakeInvalidGraphStatus(info.bindings.api, message.str());
  }

  *output_descriptor_out = RuntimeTensorDescriptor{
      .element_type = lhs.element_type,
      .dims = {lhs.dims[0], rhs.dims[1]},
      .element_count = static_cast<size_t>(lhs.dims[0] * rhs.dims[1]),
  };
  return nullptr;
}

float ReluValue(const float value) {
  return value < 0.0f ? 0.0f : value;
}

float SigmoidValue(const float value) {
  return 1.0f / (1.0f + std::exp(-value));
}

float TanhValue(const float value) {
  return std::tanh(value);
}

// GeLU using the exact erf formulation: 0.5 * x * (1 + erf(x / sqrt(2))).
// This matches the ONNX reference implementation. The "approximate=tanh"
// attribute variant is not supported in this slice.
float GeluValue(const float value) {
  constexpr float kInvSqrt2 = 0.70710678118654752440f;
  return 0.5f * value * (1.0f + std::erf(value * kInvSqrt2));
}

void ComputeDenseMatMulEpilogue(
    const float* lhs_data,
    const float* rhs_data,
    const float* bias_data,
    const bool apply_relu,
    const size_t m_dim,
    const size_t k_dim,
    const size_t n_dim,
    float* output_data) {
  for (size_t row = 0; row < m_dim; ++row) {
    for (size_t col = 0; col < n_dim; ++col) {
      float sum = 0.0f;
      for (size_t k_index = 0; k_index < k_dim; ++k_index) {
        sum += lhs_data[row * k_dim + k_index] * rhs_data[k_index * n_dim + col];
      }
      const size_t out_index = row * n_dim + col;
      float result = bias_data != nullptr ? sum + bias_data[out_index] : sum;
      output_data[out_index] = apply_relu ? ReluValue(result) : result;
    }
  }
}

OrtStatus* ExecuteIdentity(const CompiledNodeComputeInfo& info, OrtKernelContext* kernel_context) {
  RuntimeTensorDescriptor input_descriptor;
  const float* input_data = nullptr;
  OrtStatus* status = GetKernelInputData(info, kernel_context, 0, &input_descriptor, &input_data);
  if (status != nullptr) return status;

  float* output_data = nullptr;
  status = CreateKernelOutput(info, kernel_context, input_descriptor, &output_data);
  if (status != nullptr) return status;

  std::memmove(output_data, input_data, input_descriptor.element_count * sizeof(float));
  return nullptr;
}

template <float (*Fn)(float)>
OrtStatus* ExecuteUnaryElementwise(const CompiledNodeComputeInfo& info, OrtKernelContext* kernel_context) {
  RuntimeTensorDescriptor input_descriptor;
  const float* input_data = nullptr;
  OrtStatus* status = GetKernelInputData(info, kernel_context, 0, &input_descriptor, &input_data);
  if (status != nullptr) return status;

  float* output_data = nullptr;
  status = CreateKernelOutput(info, kernel_context, input_descriptor, &output_data);
  if (status != nullptr) return status;

  for (size_t index = 0; index < input_descriptor.element_count; ++index) {
    output_data[index] = Fn(input_data[index]);
  }
  return nullptr;
}

OrtStatus* ExecuteAddEpilogue(
    const CompiledNodeComputeInfo& info,
    OrtKernelContext* kernel_context,
    const bool apply_relu) {
  RuntimeTensorDescriptor lhs_descriptor;
  RuntimeTensorDescriptor rhs_descriptor;
  const float* lhs_data = nullptr;
  const float* rhs_data = nullptr;
  OrtStatus* status = GetKernelInputData(info, kernel_context, 0, &lhs_descriptor, &lhs_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 1, &rhs_descriptor, &rhs_data);
  if (status != nullptr) return status;
  status = ValidateSameRuntimeShape(info, "input0", lhs_descriptor, "input1", rhs_descriptor);
  if (status != nullptr) return status;

  float* output_data = nullptr;
  status = CreateKernelOutput(info, kernel_context, lhs_descriptor, &output_data);
  if (status != nullptr) return status;

  for (size_t index = 0; index < lhs_descriptor.element_count; ++index) {
    const float sum = lhs_data[index] + rhs_data[index];
    output_data[index] = apply_relu ? ReluValue(sum) : sum;
  }
  return nullptr;
}

// Softmax along the last axis, following ONNX opset 13+ semantics.
// Uses the numerically stable subtract-max trick: exp(x - max) / sum(exp(x - max)).
OrtStatus* ExecuteSoftmax(const CompiledNodeComputeInfo& info, OrtKernelContext* kernel_context) {
  RuntimeTensorDescriptor input_descriptor;
  const float* input_data = nullptr;
  OrtStatus* status = GetKernelInputData(info, kernel_context, 0, &input_descriptor, &input_data);
  if (status != nullptr) return status;

  float* output_data = nullptr;
  status = CreateKernelOutput(info, kernel_context, input_descriptor, &output_data);
  if (status != nullptr) return status;

  if (input_descriptor.dims.empty()) {
    return MakeInvalidGraphStatus(info.bindings.api, "Doe ORT plugin EP Softmax requires a tensor with rank >= 1.");
  }
  const size_t reduce_dim = static_cast<size_t>(input_descriptor.dims.back());
  if (reduce_dim == 0) {
    return nullptr;
  }
  const size_t outer = input_descriptor.element_count / reduce_dim;
  for (size_t row = 0; row < outer; ++row) {
    const size_t base = row * reduce_dim;
    float row_max = input_data[base];
    for (size_t i = 1; i < reduce_dim; ++i) {
      if (input_data[base + i] > row_max) row_max = input_data[base + i];
    }
    float row_sum = 0.0f;
    for (size_t i = 0; i < reduce_dim; ++i) {
      const float shifted = std::exp(input_data[base + i] - row_max);
      output_data[base + i] = shifted;
      row_sum += shifted;
    }
    const float inv = row_sum != 0.0f ? 1.0f / row_sum : 0.0f;
    for (size_t i = 0; i < reduce_dim; ++i) {
      output_data[base + i] *= inv;
    }
  }
  return nullptr;
}

// LayerNormalization along the last axis with scale only (no bias), ONNX opset 17.
// Matches the reference: y = (x - mean) / sqrt(var + epsilon) * scale.
OrtStatus* ExecuteLayerNorm(const CompiledNodeComputeInfo& info, OrtKernelContext* kernel_context) {
  RuntimeTensorDescriptor input_descriptor;
  RuntimeTensorDescriptor scale_descriptor;
  const float* input_data = nullptr;
  const float* scale_data = nullptr;
  OrtStatus* status = GetKernelInputData(info, kernel_context, 0, &input_descriptor, &input_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 1, &scale_descriptor, &scale_data);
  if (status != nullptr) return status;
  if (input_descriptor.dims.empty()) {
    return MakeInvalidGraphStatus(
        info.bindings.api,
        "Doe ORT plugin EP LayerNormalization requires a tensor with rank >= 1.");
  }
  const size_t last = static_cast<size_t>(input_descriptor.dims.back());
  if (scale_descriptor.element_count != last) {
    return MakeInvalidGraphStatus(
        info.bindings.api,
        "Doe ORT plugin EP LayerNormalization scale length must match the last input dimension.");
  }

  float* output_data = nullptr;
  status = CreateKernelOutput(info, kernel_context, input_descriptor, &output_data);
  if (status != nullptr) return status;
  if (last == 0) return nullptr;

  const size_t outer = input_descriptor.element_count / last;
  const float inv_last = 1.0f / static_cast<float>(last);
  for (size_t row = 0; row < outer; ++row) {
    const size_t base = row * last;
    float mean = 0.0f;
    for (size_t i = 0; i < last; ++i) mean += input_data[base + i];
    mean *= inv_last;
    float var = 0.0f;
    for (size_t i = 0; i < last; ++i) {
      const float diff = input_data[base + i] - mean;
      var += diff * diff;
    }
    var *= inv_last;
    const float inv_std = 1.0f / std::sqrt(var + kDefaultLayerNormEpsilon);
    for (size_t i = 0; i < last; ++i) {
      output_data[base + i] = (input_data[base + i] - mean) * inv_std * scale_data[i];
    }
  }
  return nullptr;
}

// Concat along a non-negative, in-range axis. Inputs must match in every
// non-axis dim; the output carries input0 then input1 along the concat axis.
OrtStatus* ExecuteConcat(const CompiledNodeComputeInfo& info, OrtKernelContext* kernel_context) {
  RuntimeTensorDescriptor a_descriptor;
  RuntimeTensorDescriptor b_descriptor;
  const float* a_data = nullptr;
  const float* b_data = nullptr;
  OrtStatus* status = GetKernelInputData(info, kernel_context, 0, &a_descriptor, &a_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 1, &b_descriptor, &b_data);
  if (status != nullptr) return status;
  if (a_descriptor.dims.empty() || a_descriptor.dims.size() != b_descriptor.dims.size()) {
    return MakeInvalidGraphStatus(info.bindings.api, "Doe ORT plugin EP Concat inputs must share rank.");
  }

  RuntimeTensorDescriptor output_descriptor = a_descriptor;
  // The node reference is gone at compute time, so recover axis from the two
  // input shapes: for a binary concat, the one dim that differs is the concat
  // axis. If the shapes are identical the axis default (0) applies.
  size_t axis = 0;
  for (size_t i = 0; i < a_descriptor.dims.size(); ++i) {
    if (a_descriptor.dims[i] != b_descriptor.dims[i]) {
      axis = i;
      break;
    }
  }
  output_descriptor.dims[axis] = a_descriptor.dims[axis] + b_descriptor.dims[axis];
  output_descriptor.element_count = a_descriptor.element_count + b_descriptor.element_count;

  float* output_data = nullptr;
  status = CreateKernelOutput(info, kernel_context, output_descriptor, &output_data);
  if (status != nullptr) return status;

  size_t outer = 1;
  for (size_t i = 0; i < axis; ++i) outer *= static_cast<size_t>(a_descriptor.dims[i]);
  size_t inner = 1;
  for (size_t i = axis + 1; i < a_descriptor.dims.size(); ++i) inner *= static_cast<size_t>(a_descriptor.dims[i]);
  const size_t a_axis = static_cast<size_t>(a_descriptor.dims[axis]);
  const size_t b_axis = static_cast<size_t>(b_descriptor.dims[axis]);
  const size_t out_axis = a_axis + b_axis;
  for (size_t o = 0; o < outer; ++o) {
    const size_t out_base = o * out_axis * inner;
    std::memmove(output_data + out_base, a_data + o * a_axis * inner, a_axis * inner * sizeof(float));
    std::memmove(output_data + out_base + a_axis * inner, b_data + o * b_axis * inner, b_axis * inner * sizeof(float));
  }
  return nullptr;
}

OrtStatus* ExecuteMatMul(const CompiledNodeComputeInfo& info, OrtKernelContext* kernel_context) {
  RuntimeTensorDescriptor lhs_descriptor;
  RuntimeTensorDescriptor rhs_descriptor;
  RuntimeTensorDescriptor output_descriptor;
  const float* lhs_data = nullptr;
  const float* rhs_data = nullptr;
  OrtStatus* status = GetKernelInputData(info, kernel_context, 0, &lhs_descriptor, &lhs_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 1, &rhs_descriptor, &rhs_data);
  if (status != nullptr) return status;
  status = ValidateRuntimeMatMulShape(info, lhs_descriptor, rhs_descriptor, &output_descriptor);
  if (status != nullptr) return status;

  float* output_data = nullptr;
  status = CreateKernelOutput(info, kernel_context, output_descriptor, &output_data);
  if (status != nullptr) return status;

  ComputeDenseMatMulEpilogue(
      lhs_data,
      rhs_data,
      nullptr,
      false,
      static_cast<size_t>(lhs_descriptor.dims[0]),
      static_cast<size_t>(lhs_descriptor.dims[1]),
      static_cast<size_t>(rhs_descriptor.dims[1]),
      output_data);
  return nullptr;
}

OrtStatus* ExecuteLinearWithBias(
    const CompiledNodeComputeInfo& info,
    OrtKernelContext* kernel_context,
    const char* bias_label,
    const bool apply_relu) {
  RuntimeTensorDescriptor lhs_descriptor;
  RuntimeTensorDescriptor rhs_descriptor;
  RuntimeTensorDescriptor addend_descriptor;
  RuntimeTensorDescriptor output_descriptor;
  const float* lhs_data = nullptr;
  const float* rhs_data = nullptr;
  const float* addend_data = nullptr;
  OrtStatus* status = GetKernelInputData(info, kernel_context, 0, &lhs_descriptor, &lhs_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 1, &rhs_descriptor, &rhs_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 2, &addend_descriptor, &addend_data);
  if (status != nullptr) return status;
  status = ValidateRuntimeMatMulShape(info, lhs_descriptor, rhs_descriptor, &output_descriptor);
  if (status != nullptr) return status;
  status = ValidateSameRuntimeShape(info, "matmul_output", output_descriptor, bias_label, addend_descriptor);
  if (status != nullptr) return status;

  float* output_data = nullptr;
  status = CreateKernelOutput(info, kernel_context, output_descriptor, &output_data);
  if (status != nullptr) return status;

  ComputeDenseMatMulEpilogue(
      lhs_data,
      rhs_data,
      addend_data,
      apply_relu,
      static_cast<size_t>(lhs_descriptor.dims[0]),
      static_cast<size_t>(lhs_descriptor.dims[1]),
      static_cast<size_t>(rhs_descriptor.dims[1]),
      output_data);
  return nullptr;
}

OrtStatus* ExecuteGemmReluGemm(const CompiledNodeComputeInfo& info, OrtKernelContext* kernel_context) {
  RuntimeTensorDescriptor input_descriptor;
  RuntimeTensorDescriptor hidden_weight_descriptor;
  RuntimeTensorDescriptor hidden_bias_descriptor;
  RuntimeTensorDescriptor output_weight_descriptor;
  RuntimeTensorDescriptor output_bias_descriptor;
  RuntimeTensorDescriptor hidden_descriptor;
  RuntimeTensorDescriptor output_descriptor;
  const float* input_data = nullptr;
  const float* hidden_weight_data = nullptr;
  const float* hidden_bias_data = nullptr;
  const float* output_weight_data = nullptr;
  const float* output_bias_data = nullptr;
  OrtStatus* status = GetKernelInputData(info, kernel_context, 0, &input_descriptor, &input_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 1, &hidden_weight_descriptor, &hidden_weight_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 2, &hidden_bias_descriptor, &hidden_bias_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 3, &output_weight_descriptor, &output_weight_data);
  if (status != nullptr) return status;
  status = GetKernelInputData(info, kernel_context, 4, &output_bias_descriptor, &output_bias_data);
  if (status != nullptr) return status;

  status = ValidateRuntimeMatMulShape(info, input_descriptor, hidden_weight_descriptor, &hidden_descriptor);
  if (status != nullptr) return status;
  status = ValidateSameRuntimeShape(info, "hidden_gemm_output", hidden_descriptor, "hidden_bias", hidden_bias_descriptor);
  if (status != nullptr) return status;
  status = ValidateRuntimeMatMulShape(info, hidden_descriptor, output_weight_descriptor, &output_descriptor);
  if (status != nullptr) return status;
  status = ValidateSameRuntimeShape(info, "output_gemm_output", output_descriptor, "output_bias", output_bias_descriptor);
  if (status != nullptr) return status;

  std::vector<float> hidden_activations(hidden_descriptor.element_count, 0.0f);
  const size_t batch_dim = static_cast<size_t>(input_descriptor.dims[0]);
  const size_t input_dim = static_cast<size_t>(input_descriptor.dims[1]);
  const size_t hidden_dim = static_cast<size_t>(hidden_weight_descriptor.dims[1]);
  ComputeDenseMatMulEpilogue(
      input_data, hidden_weight_data, hidden_bias_data, true, batch_dim, input_dim, hidden_dim, hidden_activations.data());

  float* output_data = nullptr;
  status = CreateKernelOutput(info, kernel_context, output_descriptor, &output_data);
  if (status != nullptr) return status;

  ComputeDenseMatMulEpilogue(
      hidden_activations.data(),
      output_weight_data,
      output_bias_data,
      false,
      batch_dim,
      hidden_dim,
      static_cast<size_t>(output_weight_descriptor.dims[1]),
      output_data);
  return nullptr;
}

}  // namespace
}  // namespace doe::ort_ep

#endif
