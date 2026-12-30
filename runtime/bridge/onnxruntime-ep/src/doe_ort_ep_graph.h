/* SPDX-License-Identifier: MIT */
#ifndef DOE_ORT_EP_GRAPH_H
#define DOE_ORT_EP_GRAPH_H

#include "doe_ort_ep_tensor.h"

namespace doe::ort_ep {
namespace {

template <typename Scalar>
OrtStatus* ReadOptionalScalarAttribute(
    const OrtApi* api,
    const OrtNode* node,
    const char* attribute_name,
    const OrtOpAttrType expected_type,
    const char* type_label,
    const char* missing_out_message,
    const Scalar default_value,
    Scalar* value_out) {
  if (value_out == nullptr) {
    return MakeInvalidArgumentStatus(api, missing_out_message);
  }
  *value_out = default_value;

  const OrtOpAttr* attribute = nullptr;
  OrtStatus* status = api->Node_GetAttributeByName(node, attribute_name, &attribute);
  if (status != nullptr || attribute == nullptr) {
    return status;
  }

  OrtOpAttrType attribute_type = ORT_OP_ATTR_UNDEFINED;
  status = api->OpAttr_GetType(attribute, &attribute_type);
  if (status != nullptr) return status;
  if (attribute_type != expected_type) {
    std::ostringstream message;
    message << "Doe ORT plugin EP Gemm slice expected " << type_label << " attribute '" << attribute_name << "'.";
    return MakeInvalidGraphStatus(api, message.str());
  }

  size_t values_read = 0;
  status = api->ReadOpAttr(attribute, expected_type, value_out, sizeof(*value_out), &values_read);
  if (status != nullptr) return status;
  if (values_read == 0) {
    std::ostringstream message;
    message << "Doe ORT plugin EP Gemm slice could not read " << type_label << " attribute '" << attribute_name << "'.";
    return MakeInvalidGraphStatus(api, message.str());
  }
  return nullptr;
}

OrtStatus* ReadOptionalFloatAttribute(
    const OrtApi* api,
    const OrtNode* node,
    const char* attribute_name,
    const float default_value,
    float* value_out) {
  return ReadOptionalScalarAttribute(
      api,
      node,
      attribute_name,
      ORT_OP_ATTR_FLOAT,
      "float",
      "Doe ORT plugin EP requires a value_out pointer when reading float node attributes.",
      default_value,
      value_out);
}

OrtStatus* ReadOptionalIntAttribute(
    const OrtApi* api,
    const OrtNode* node,
    const char* attribute_name,
    const int64_t default_value,
    int64_t* value_out) {
  return ReadOptionalScalarAttribute(
      api,
      node,
      attribute_name,
      ORT_OP_ATTR_INT,
      "int",
      "Doe ORT plugin EP requires a value_out pointer when reading int node attributes.",
      default_value,
      value_out);
}

OrtStatus* HasSupportedGemmAttributes(const OrtApi* api, const OrtNode* node, bool* is_supported) {
  if (is_supported == nullptr) {
    return MakeInvalidArgumentStatus(
        api,
        "Doe ORT plugin EP requires an is_supported output pointer when validating Gemm attributes.");
  }
  *is_supported = false;

  float alpha = kSupportedGemmAlpha;
  float beta = kSupportedGemmBeta;
  int64_t trans_a = kSupportedGemmTransA;
  int64_t trans_b = kSupportedGemmTransB;
  OrtStatus* status = ReadOptionalFloatAttribute(api, node, kGemmAlphaAttribute, kSupportedGemmAlpha, &alpha);
  if (status != nullptr) return status;
  status = ReadOptionalFloatAttribute(api, node, kGemmBetaAttribute, kSupportedGemmBeta, &beta);
  if (status != nullptr) return status;
  status = ReadOptionalIntAttribute(api, node, kGemmTransAAttribute, kSupportedGemmTransA, &trans_a);
  if (status != nullptr) return status;
  status = ReadOptionalIntAttribute(api, node, kGemmTransBAttribute, kSupportedGemmTransB, &trans_b);
  if (status != nullptr) return status;

  *is_supported = alpha == kSupportedGemmAlpha && beta == kSupportedGemmBeta && trans_a == kSupportedGemmTransA &&
                  trans_b == kSupportedGemmTransB;
  return nullptr;
}

OrtStatus* GetGraphNodes(const OrtApi* api, const OrtGraph* graph, std::vector<const OrtNode*>* nodes_out) {
  if (graph == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP cannot inspect a null OrtGraph.");
  }
  if (nodes_out == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP requires a nodes_out output vector.");
  }

  size_t num_nodes = 0;
  OrtStatus* status = api->Graph_GetNumNodes(graph, &num_nodes);
  if (status != nullptr) return status;

  nodes_out->assign(num_nodes, nullptr);
  return num_nodes == 0 ? nullptr : api->Graph_GetNodes(graph, nodes_out->data(), nodes_out->size());
}

OrtStatus* GetGraphInputs(const OrtApi* api, const OrtGraph* graph, std::vector<const OrtValueInfo*>* inputs_out) {
  if (graph == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP cannot inspect graph inputs for a null OrtGraph.");
  }
  if (inputs_out == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP requires an inputs_out output vector.");
  }

  size_t num_inputs = 0;
  OrtStatus* status = api->Graph_GetNumInputs(graph, &num_inputs);
  if (status != nullptr) return status;

  inputs_out->assign(num_inputs, nullptr);
  return num_inputs == 0 ? nullptr : api->Graph_GetInputs(graph, inputs_out->data(), inputs_out->size());
}

OrtStatus* GetValueInfoNameString(const OrtApi* api, const OrtValueInfo* value_info, std::string* name_out) {
  if (name_out == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP requires a name_out output pointer.");
  }
  name_out->clear();
  if (value_info == nullptr) {
    return nullptr;
  }

  const char* value_name = nullptr;
  OrtStatus* status = api->GetValueInfoName(value_info, &value_name);
  if (status != nullptr) return status;
  *name_out = value_name != nullptr ? value_name : "";
  return nullptr;
}

OrtStatus* GetNodeValueInfos(
    const OrtApi* api,
    const OrtNode* node,
    const bool want_inputs,
    std::vector<const OrtValueInfo*>* values_out) {
  if (node == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP cannot inspect a null OrtNode.");
  }
  if (values_out == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP requires a values_out output vector.");
  }

  size_t value_count = 0;
  OrtStatus* status =
      want_inputs ? api->Node_GetNumInputs(node, &value_count) : api->Node_GetNumOutputs(node, &value_count);
  if (status != nullptr) return status;

  values_out->assign(value_count, nullptr);
  if (value_count == 0) {
    return nullptr;
  }
  return want_inputs ? api->Node_GetInputs(node, values_out->data(), values_out->size())
                     : api->Node_GetOutputs(node, values_out->data(), values_out->size());
}

OrtStatus* DescribeSupportedTensorValue(
    const OrtApi* api,
    const OrtValueInfo* value_info,
    TensorValueDescriptor* descriptor_out,
    bool* is_supported) {
  if (descriptor_out == nullptr || is_supported == nullptr) {
    return MakeInvalidArgumentStatus(
        api,
        "Doe ORT plugin EP requires descriptor and is_supported output pointers when validating tensor values.");
  }
  *descriptor_out = TensorValueDescriptor{};
  *is_supported = false;
  if (value_info == nullptr) {
    return nullptr;
  }

  descriptor_out->value_info = value_info;
  OrtStatus* status = GetValueInfoNameString(api, value_info, &descriptor_out->name);
  if (status != nullptr) return status;

  const OrtTypeInfo* type_info = nullptr;
  status = api->GetValueInfoTypeInfo(value_info, &type_info);
  if (status != nullptr || type_info == nullptr) return status;

  ONNXType onnx_type = ONNX_TYPE_UNKNOWN;
  status = api->GetOnnxTypeFromTypeInfo(type_info, &onnx_type);
  if (status != nullptr || onnx_type != ONNX_TYPE_TENSOR) return status;

  const OrtTensorTypeAndShapeInfo* tensor_info = nullptr;
  status = api->CastTypeInfoToTensorInfo(type_info, &tensor_info);
  if (status != nullptr || tensor_info == nullptr) return status;

  status = api->GetTensorElementType(tensor_info, &descriptor_out->element_type);
  if (status != nullptr || descriptor_out->element_type != kSupportedElementType) return status;

  size_t rank = 0;
  status = api->GetDimensionsCount(tensor_info, &rank);
  if (status != nullptr) return status;

  descriptor_out->dims.assign(rank, 0);
  if (rank != 0) {
    status = api->GetDimensions(tensor_info, descriptor_out->dims.data(), descriptor_out->dims.size());
    if (status != nullptr) return status;
  }
  for (const int64_t dim : descriptor_out->dims) {
    if (dim < 0) {
      return nullptr;
    }
  }

  status = api->GetTensorShapeElementCount(tensor_info, &descriptor_out->element_count);
  if (status != nullptr) return status;

  *is_supported = true;
  return nullptr;
}

OrtStatus* InspectSupportedNodeWithOptionalInput(
    const OrtApi* api,
    const OrtNode* node,
    const size_t inferred_input_index,
    const TensorValueDescriptor* inferred_input,
    SupportedNodeSpec* spec_out,
    bool* is_supported) {
  if (spec_out == nullptr || is_supported == nullptr) {
    return MakeInvalidArgumentStatus(
        api,
        "Doe ORT plugin EP requires spec_out and is_supported output pointers when validating nodes.");
  }
  *spec_out = SupportedNodeSpec{};
  *is_supported = false;
  if (node == nullptr) {
    return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP cannot inspect a null OrtNode.");
  }

  spec_out->node = node;
  const char* node_name = nullptr;
  OrtStatus* status = api->Node_GetName(node, &node_name);
  if (status != nullptr) return status;
  spec_out->node_name = node_name != nullptr ? node_name : "";

  const char* operator_type = nullptr;
  status = api->Node_GetOperatorType(node, &operator_type);
  if (status != nullptr || operator_type == nullptr) return status;

  const char* domain = nullptr;
  status = api->Node_GetDomain(node, &domain);
  if (status != nullptr) return status;
  if (!IsSupportedOnnxDomain(domain)) {
    return nullptr;
  }

  size_t expected_inputs = 0;
  if (!LookupSingleNodeOp(operator_type, &spec_out->kind, &expected_inputs)) {
    return nullptr;
  }

  std::vector<const OrtValueInfo*> inputs;
  status = GetNodeValueInfos(api, node, true, &inputs);
  if (status != nullptr || inputs.size() != expected_inputs) return status;

  std::vector<const OrtValueInfo*> outputs;
  status = GetNodeValueInfos(api, node, false, &outputs);
  if (status != nullptr || outputs.size() != kSingleOutputCount) return status;

  spec_out->inputs.reserve(inputs.size());
  for (size_t input_index = 0; input_index < inputs.size(); ++input_index) {
    TensorValueDescriptor descriptor;
    bool tensor_supported = false;
    status = DescribeSupportedTensorValue(api, inputs[input_index], &descriptor, &tensor_supported);
    if (status != nullptr) return status;
    if (inferred_input != nullptr && input_index == inferred_input_index) {
      if (!tensor_supported) {
        descriptor.element_type = inferred_input->element_type;
        descriptor.dims = inferred_input->dims;
        descriptor.element_count = inferred_input->element_count;
      } else if (!SameTypeAndShape(descriptor, *inferred_input)) {
        return nullptr;
      }
    } else if (!tensor_supported) {
      return nullptr;
    }
    spec_out->inputs.push_back(std::move(descriptor));
  }

  spec_out->outputs.reserve(outputs.size());
  for (const OrtValueInfo* output_info : outputs) {
    TensorValueDescriptor descriptor;
    bool tensor_supported = false;
    status = DescribeSupportedTensorValue(api, output_info, &descriptor, &tensor_supported);
    if (status != nullptr) return status;
    // Allow ORT to omit concrete output shape info for MatMul/Gemm and infer it below.
    if (!tensor_supported && spec_out->kind != CompiledOpKind::kMatMul && spec_out->kind != CompiledOpKind::kGemm) {
      return nullptr;
    }
    spec_out->outputs.push_back(std::move(descriptor));
  }

  switch (spec_out->kind) {
    case CompiledOpKind::kIdentity:
    case CompiledOpKind::kRelu:
    case CompiledOpKind::kSigmoid:
    case CompiledOpKind::kTanh:
    case CompiledOpKind::kGelu:
    case CompiledOpKind::kSoftmax:
      if (!SameTypeAndShape(spec_out->inputs[0], spec_out->outputs[0])) {
        return nullptr;
      }
      break;
    case CompiledOpKind::kLayerNorm: {
      if (spec_out->inputs[0].dims.empty() || !SameTypeAndShape(spec_out->inputs[0], spec_out->outputs[0]) ||
          spec_out->inputs[1].element_type != kSupportedElementType) {
        return nullptr;
      }
      const int64_t last_dim = spec_out->inputs[0].dims.back();
      if (spec_out->inputs[1].dims.size() != 1 || spec_out->inputs[1].dims[0] != last_dim) {
        return nullptr;
      }
      break;
    }
    case CompiledOpKind::kConcat: {
      const auto& a = spec_out->inputs[0];
      const auto& b = spec_out->inputs[1];
      const auto& y = spec_out->outputs[0];
      if (a.element_type != kSupportedElementType || b.element_type != kSupportedElementType ||
          y.element_type != kSupportedElementType) {
        return nullptr;
      }
      if (a.dims.empty() || a.dims.size() != b.dims.size() || a.dims.size() != y.dims.size()) {
        return nullptr;
      }
      int64_t axis_attr = 0;
      OrtStatus* axis_status = ReadOptionalIntAttribute(api, node, kAxisAttribute, 0, &axis_attr);
      if (axis_status != nullptr) return axis_status;
      const int64_t rank = static_cast<int64_t>(a.dims.size());
      const int64_t axis = axis_attr < 0 ? axis_attr + rank : axis_attr;
      if (axis < 0 || axis >= rank) {
        return nullptr;
      }
      for (size_t i = 0; i < a.dims.size(); ++i) {
        if (static_cast<int64_t>(i) == axis) continue;
        if (a.dims[i] != b.dims[i] || a.dims[i] != y.dims[i]) {
          return nullptr;
        }
      }
      const size_t axis_index = static_cast<size_t>(axis);
      if (y.dims[axis_index] != a.dims[axis_index] + b.dims[axis_index]) {
        return nullptr;
      }
      break;
    }
    case CompiledOpKind::kAdd:
      if (!SameTypeAndShape(spec_out->inputs[0], spec_out->inputs[1]) ||
          !SameTypeAndShape(spec_out->inputs[0], spec_out->outputs[0])) {
        return nullptr;
      }
      break;
    case CompiledOpKind::kMatMul:
    case CompiledOpKind::kGemm: {
      if (spec_out->kind == CompiledOpKind::kGemm) {
        bool gemm_attributes_supported = false;
        status = HasSupportedGemmAttributes(api, node, &gemm_attributes_supported);
        if (status != nullptr || !gemm_attributes_supported) return status;
      }
      TensorValueDescriptor inferred_output;
      if (!InferStaticMatMulOutput(spec_out->inputs[0], spec_out->inputs[1], &inferred_output)) {
        return nullptr;
      }
      if (spec_out->kind == CompiledOpKind::kGemm && !SameTypeAndShape(inferred_output, spec_out->inputs[2])) {
        return nullptr;
      }
      const bool output_has_supported_shape =
          spec_out->outputs[0].element_type == kSupportedElementType && IsRank2Matrix(spec_out->outputs[0]);
      if (output_has_supported_shape &&
          !IsStaticMatMulShape(spec_out->inputs[0], spec_out->inputs[1], spec_out->outputs[0])) {
        return nullptr;
      }
      if (!output_has_supported_shape) {
        spec_out->outputs[0].element_type = inferred_output.element_type;
        spec_out->outputs[0].dims = inferred_output.dims;
        spec_out->outputs[0].element_count = inferred_output.element_count;
      }
      break;
    }
    default:
      return MakeInvalidArgumentStatus(api, "Doe ORT plugin EP does not validate fused groups as a single OrtNode.");
  }

  *is_supported = true;
  return nullptr;
}

OrtStatus* GetSupportedNodeSpec(
    const OrtApi* api,
    const OrtNode* node,
    SupportedNodeSpec* spec_out,
    bool* is_supported) {
  return InspectSupportedNodeWithOptionalInput(api, node, kNoInferredInput, nullptr, spec_out, is_supported);
}

OrtStatus* FindSingleUnclaimedConsumer(
    const OrtApi* api,
    const SupportedNodeSpec& producer_spec,
    const std::unordered_set<const OrtNode*>& already_claimed,
    const size_t max_consumer_input_index_exclusive,
    const OrtNode** consumer_node_out,
    size_t* consumer_input_index_out) {
  *consumer_node_out = nullptr;
  *consumer_input_index_out = 0;
  if (producer_spec.outputs.size() != 1 || producer_spec.outputs[0].value_info == nullptr) {
    return nullptr;
  }

  bool is_graph_output = false;
  OrtStatus* status = api->ValueInfo_IsGraphOutput(producer_spec.outputs[0].value_info, &is_graph_output);
  if (status != nullptr || is_graph_output) return status;

  size_t num_consumers = 0;
  status = api->ValueInfo_GetValueNumConsumers(producer_spec.outputs[0].value_info, &num_consumers);
  if (status != nullptr || num_consumers != 1) return status;

  const OrtNode* consumer_node = nullptr;
  int64_t consumer_input_index = -1;
  status = api->ValueInfo_GetValueConsumers(
      producer_spec.outputs[0].value_info,
      &consumer_node,
      &consumer_input_index,
      1);
  if (status != nullptr) return status;
  if (consumer_node == nullptr || consumer_input_index < 0 ||
      static_cast<size_t>(consumer_input_index) >= max_consumer_input_index_exclusive ||
      already_claimed.find(consumer_node) != already_claimed.end()) {
    return nullptr;
  }

  *consumer_node_out = consumer_node;
  *consumer_input_index_out = static_cast<size_t>(consumer_input_index);
  return nullptr;
}

OrtStatus* FindSupportedReluConsumer(
    const OrtApi* api,
    const SupportedNodeSpec& producer_spec,
    const std::unordered_set<const OrtNode*>& already_claimed,
    SupportedNodeSpec* relu_spec_out,
    bool* found) {
  if (relu_spec_out == nullptr || found == nullptr) {
    return MakeInvalidArgumentStatus(
        api,
        "Doe ORT plugin EP requires relu_spec_out and found output pointers when searching for Relu fusion.");
  }
  *relu_spec_out = SupportedNodeSpec{};
  *found = false;
  if (producer_spec.kind != CompiledOpKind::kAdd && producer_spec.kind != CompiledOpKind::kGemm) {
    return nullptr;
  }

  const OrtNode* consumer_node = nullptr;
  size_t consumer_input_index = 0;
  OrtStatus* status =
      FindSingleUnclaimedConsumer(api, producer_spec, already_claimed, kUnaryInputCount, &consumer_node, &consumer_input_index);
  if (status != nullptr || consumer_node == nullptr) return status;

  SupportedNodeSpec relu_spec;
  bool relu_supported = false;
  status = GetSupportedNodeSpec(api, consumer_node, &relu_spec, &relu_supported);
  if (status != nullptr) return status;
  if (!relu_supported || relu_spec.kind != CompiledOpKind::kRelu) {
    return nullptr;
  }

  *relu_spec_out = std::move(relu_spec);
  *found = true;
  return nullptr;
}

OrtStatus* FindSupportedAddConsumer(
    const OrtApi* api,
    const SupportedNodeSpec& matmul_spec,
    const std::unordered_set<const OrtNode*>& already_claimed,
    SupportedNodeSpec* add_spec_out,
    size_t* add_input_index_out,
    bool* found) {
  if (add_spec_out == nullptr || add_input_index_out == nullptr || found == nullptr) {
    return MakeInvalidArgumentStatus(
        api,
        "Doe ORT plugin EP requires add_spec_out, add_input_index_out, and found pointers for MatMul->Add fusion.");
  }
  *add_spec_out = SupportedNodeSpec{};
  *add_input_index_out = 0;
  *found = false;
  if (matmul_spec.kind != CompiledOpKind::kMatMul) {
    return nullptr;
  }

  const OrtNode* consumer_node = nullptr;
  size_t consumer_input_index = 0;
  OrtStatus* status = FindSingleUnclaimedConsumer(
      api, matmul_spec, already_claimed, kBinaryInputCount, &consumer_node, &consumer_input_index);
  if (status != nullptr || consumer_node == nullptr) return status;

  TensorValueDescriptor inferred_matmul_output;
  if (!InferStaticMatMulOutput(matmul_spec.inputs[0], matmul_spec.inputs[1], &inferred_matmul_output)) {
    return nullptr;
  }

  SupportedNodeSpec add_spec;
  bool add_supported = false;
  status = InspectSupportedNodeWithOptionalInput(
      api, consumer_node, consumer_input_index, &inferred_matmul_output, &add_spec, &add_supported);
  if (status != nullptr) return status;
  if (!add_supported || add_spec.kind != CompiledOpKind::kAdd) {
    return nullptr;
  }

  *add_input_index_out = consumer_input_index;
  *add_spec_out = std::move(add_spec);
  *found = true;
  return nullptr;
}

OrtStatus* FindSupportedGemmConsumer(
    const OrtApi* api,
    const SupportedNodeSpec& relu_spec,
    const std::unordered_set<const OrtNode*>& already_claimed,
    SupportedNodeSpec* gemm_spec_out,
    bool* found) {
  if (gemm_spec_out == nullptr || found == nullptr) {
    return MakeInvalidArgumentStatus(
        api,
        "Doe ORT plugin EP requires gemm_spec_out and found output pointers when searching for Gemm->Relu->Gemm fusion.");
  }
  *gemm_spec_out = SupportedNodeSpec{};
  *found = false;
  if (relu_spec.kind != CompiledOpKind::kRelu) {
    return nullptr;
  }

  const OrtNode* consumer_node = nullptr;
  size_t consumer_input_index = 0;
  OrtStatus* status =
      FindSingleUnclaimedConsumer(api, relu_spec, already_claimed, kUnaryInputCount, &consumer_node, &consumer_input_index);
  if (status != nullptr || consumer_node == nullptr) return status;

  SupportedNodeSpec gemm_spec;
  bool gemm_supported = false;
  status = InspectSupportedNodeWithOptionalInput(
      api, consumer_node, 0, &relu_spec.outputs[0], &gemm_spec, &gemm_supported);
  if (status != nullptr) return status;
  if (!gemm_supported || gemm_spec.kind != CompiledOpKind::kGemm) {
    return nullptr;
  }

  *gemm_spec_out = std::move(gemm_spec);
  *found = true;
  return nullptr;
}

SupportedGraphSpec BuildAddReluGraphSpec(const SupportedNodeSpec& add_spec, const SupportedNodeSpec& relu_spec) {
  return SupportedGraphSpec{
      .kind = CompiledOpKind::kAddRelu,
      .default_node_name = "doe_add_relu",
      .fused_nodes = {add_spec.node, relu_spec.node},
      .logical_input_names = {add_spec.inputs[0].name, add_spec.inputs[1].name},
  };
}

SupportedGraphSpec BuildMatMulAddGraphSpec(
    const SupportedNodeSpec& matmul_spec,
    const SupportedNodeSpec& add_spec,
    const size_t matmul_output_input_index) {
  const size_t addend_input_index = matmul_output_input_index == 0 ? 1 : 0;
  return SupportedGraphSpec{
      .kind = CompiledOpKind::kMatMulAdd,
      .default_node_name = "doe_matmul_add",
      .fused_nodes = {matmul_spec.node, add_spec.node},
      .logical_input_names = {
          matmul_spec.inputs[0].name,
          matmul_spec.inputs[1].name,
          add_spec.inputs[addend_input_index].name},
  };
}

SupportedGraphSpec BuildMatMulAddReluGraphSpec(
    const SupportedNodeSpec& matmul_spec,
    const SupportedNodeSpec& add_spec,
    const size_t matmul_output_input_index,
    const SupportedNodeSpec& relu_spec) {
  SupportedGraphSpec graph_spec = BuildMatMulAddGraphSpec(matmul_spec, add_spec, matmul_output_input_index);
  graph_spec.kind = CompiledOpKind::kMatMulAddRelu;
  graph_spec.default_node_name = "doe_matmul_add_relu";
  graph_spec.fused_nodes = {matmul_spec.node, add_spec.node, relu_spec.node};
  return graph_spec;
}

SupportedGraphSpec BuildGemmReluGemmGraphSpec(
    const SupportedNodeSpec& first_gemm_spec,
    const SupportedNodeSpec& relu_spec,
    const SupportedNodeSpec& second_gemm_spec) {
  return SupportedGraphSpec{
      .kind = CompiledOpKind::kGemmReluGemm,
      .default_node_name = "doe_gemm_relu_gemm",
      .fused_nodes = {first_gemm_spec.node, relu_spec.node, second_gemm_spec.node},
      .logical_input_names = {
          first_gemm_spec.inputs[0].name,
          first_gemm_spec.inputs[1].name,
          first_gemm_spec.inputs[2].name,
          second_gemm_spec.inputs[1].name,
          second_gemm_spec.inputs[2].name},
  };
}

OrtStatus* ResolveGraphInputBindings(
    const OrtApi* api,
    const OrtGraph* graph,
    const SupportedGraphSpec& graph_spec,
    std::array<size_t, kQuinaryInputCount>* indices_out,
    size_t* input_count_out) {
  if (indices_out == nullptr || input_count_out == nullptr) {
    return MakeInvalidArgumentStatus(
        api,
        "Doe ORT plugin EP requires indices_out and input_count_out when resolving graph input bindings.");
  }

  indices_out->fill(0);
  *input_count_out = 0;
  if (graph_spec.logical_input_names.size() > indices_out->size()) {
    return MakeInvalidGraphStatus(api, "Doe ORT plugin EP fused graph exceeded its supported external input count.");
  }

  std::vector<const OrtValueInfo*> graph_inputs;
  OrtStatus* status = GetGraphInputs(api, graph, &graph_inputs);
  if (status != nullptr) return status;
  if (graph_inputs.size() != graph_spec.logical_input_names.size()) {
    std::ostringstream message;
    message << "Doe ORT plugin EP " << CompiledOpKindName(graph_spec.kind) << " slice expects exactly "
            << graph_spec.logical_input_names.size() << " external graph inputs but received " << graph_inputs.size()
            << '.';
    return MakeInvalidGraphStatus(api, message.str());
  }

  for (size_t logical_index = 0; logical_index < graph_spec.logical_input_names.size(); ++logical_index) {
    const std::string& logical_name = graph_spec.logical_input_names[logical_index];
    bool matched = false;
    for (size_t graph_index = 0; graph_index < graph_inputs.size(); ++graph_index) {
      std::string graph_input_name;
      status = GetValueInfoNameString(api, graph_inputs[graph_index], &graph_input_name);
      if (status != nullptr) return status;
      if (graph_input_name == logical_name) {
        (*indices_out)[logical_index] = graph_index;
        matched = true;
        break;
      }
    }
    if (!matched) {
      std::ostringstream message;
      message << "Doe ORT plugin EP " << CompiledOpKindName(graph_spec.kind)
              << " slice could not resolve fused graph input '" << logical_name << "'.";
      return MakeInvalidGraphStatus(api, message.str());
    }
  }

  *input_count_out = graph_spec.logical_input_names.size();
  return nullptr;
}

OrtStatus* AnalyzeSupportedGraph(
    const OrtApi* api,
    const OrtGraph* graph,
    SupportedGraphSpec* spec_out,
    bool* is_supported) {
  if (spec_out == nullptr || is_supported == nullptr) {
    return MakeInvalidArgumentStatus(
        api,
        "Doe ORT plugin EP requires spec_out and is_supported output pointers when validating graphs.");
  }
  *spec_out = SupportedGraphSpec{};
  *is_supported = false;

  std::vector<const OrtNode*> nodes;
  OrtStatus* status = GetGraphNodes(api, graph, &nodes);
  if (status != nullptr || nodes.empty()) return status;

  if (nodes.size() == 1) {
    SupportedNodeSpec node_spec;
    bool node_supported = false;
    status = GetSupportedNodeSpec(api, nodes[0], &node_spec, &node_supported);
    if (status != nullptr || !node_supported) return status;

    spec_out->kind = node_spec.kind;
    spec_out->default_node_name = node_spec.node_name.empty() ? CompiledOpKindName(node_spec.kind) : node_spec.node_name;
    spec_out->fused_nodes = {nodes[0]};
    spec_out->logical_input_names.reserve(node_spec.inputs.size());
    for (const TensorValueDescriptor& input : node_spec.inputs) {
      spec_out->logical_input_names.push_back(input.name);
    }
    *is_supported = true;
    return nullptr;
  }

  if (nodes.size() == 2) {
    SupportedNodeSpec first_spec;
    SupportedNodeSpec second_spec;
    bool first_supported = false;
    bool second_supported = false;
    status = GetSupportedNodeSpec(api, nodes[0], &first_spec, &first_supported);
    if (status != nullptr) return status;
    status = GetSupportedNodeSpec(api, nodes[1], &second_spec, &second_supported);
    if (status != nullptr || !first_supported || !second_supported) return status;

    const auto match_pair = [&](CompiledOpKind a, CompiledOpKind b,
                                const SupportedNodeSpec** out_a, const SupportedNodeSpec** out_b) {
      if (first_spec.kind == a && second_spec.kind == b) {
        *out_a = &first_spec;
        *out_b = &second_spec;
        return true;
      }
      if (first_spec.kind == b && second_spec.kind == a) {
        *out_a = &second_spec;
        *out_b = &first_spec;
        return true;
      }
      return false;
    };

    const SupportedNodeSpec* producer_spec = nullptr;
    const SupportedNodeSpec* consumer_spec = nullptr;
    if (match_pair(CompiledOpKind::kAdd, CompiledOpKind::kRelu, &producer_spec, &consumer_spec)) {
      SupportedNodeSpec fused_relu_spec;
      bool fused = false;
      status = FindSupportedReluConsumer(api, *producer_spec, {}, &fused_relu_spec, &fused);
      if (status != nullptr) return status;
      if (fused && fused_relu_spec.node == consumer_spec->node) {
        *spec_out = BuildAddReluGraphSpec(*producer_spec, fused_relu_spec);
        *is_supported = true;
      }
      return nullptr;
    }

    if (match_pair(CompiledOpKind::kMatMul, CompiledOpKind::kAdd, &producer_spec, &consumer_spec)) {
      SupportedNodeSpec fused_add_spec;
      size_t matmul_output_input_index = 0;
      bool fused = false;
      status = FindSupportedAddConsumer(api, *producer_spec, {}, &fused_add_spec, &matmul_output_input_index, &fused);
      if (status != nullptr) return status;
      if (fused && fused_add_spec.node == consumer_spec->node) {
        *spec_out = BuildMatMulAddGraphSpec(*producer_spec, fused_add_spec, matmul_output_input_index);
        *is_supported = true;
      }
      return nullptr;
    }
    return nullptr;
  }

  if (nodes.size() == 3) {
    std::vector<SupportedNodeSpec> supported_specs(nodes.size());
    size_t matmul_index = nodes.size();
    size_t first_gemm_index = nodes.size();
    size_t second_gemm_index = nodes.size();
    size_t add_index = nodes.size();
    size_t relu_index = nodes.size();
    for (size_t index = 0; index < nodes.size(); ++index) {
      bool node_supported = false;
      status = GetSupportedNodeSpec(api, nodes[index], &supported_specs[index], &node_supported);
      if (status != nullptr || !node_supported) return status;
      switch (supported_specs[index].kind) {
        case CompiledOpKind::kMatMul:
          if (matmul_index != nodes.size()) return nullptr;
          matmul_index = index;
          break;
        case CompiledOpKind::kGemm:
          if (first_gemm_index == nodes.size()) {
            first_gemm_index = index;
          } else if (second_gemm_index == nodes.size()) {
            second_gemm_index = index;
          } else {
            return nullptr;
          }
          break;
        case CompiledOpKind::kAdd:
          if (add_index != nodes.size()) return nullptr;
          add_index = index;
          break;
        case CompiledOpKind::kRelu:
          if (relu_index != nodes.size()) return nullptr;
          relu_index = index;
          break;
        default:
          return nullptr;
      }
    }

    if (first_gemm_index != nodes.size() && second_gemm_index != nodes.size() && relu_index != nodes.size() &&
        matmul_index == nodes.size() && add_index == nodes.size()) {
      const SupportedNodeSpec& relu_spec = supported_specs[relu_index];
      const SupportedNodeSpec* first_gemm_spec = nullptr;
      const SupportedNodeSpec* second_gemm_spec = nullptr;
      for (const size_t gemm_index : {first_gemm_index, second_gemm_index}) {
        const SupportedNodeSpec& candidate = supported_specs[gemm_index];
        SupportedNodeSpec fused_relu_spec;
        bool fused_relu = false;
        status = FindSupportedReluConsumer(api, candidate, {}, &fused_relu_spec, &fused_relu);
        if (status != nullptr) return status;
        if (fused_relu && fused_relu_spec.node == relu_spec.node) {
          first_gemm_spec = &candidate;
          second_gemm_spec = &supported_specs[gemm_index == first_gemm_index ? second_gemm_index : first_gemm_index];
          break;
        }
      }
      if (first_gemm_spec == nullptr || second_gemm_spec == nullptr) {
        return nullptr;
      }

      SupportedNodeSpec fused_second_gemm_spec;
      bool fused_second_gemm = false;
      status = FindSupportedGemmConsumer(api, relu_spec, {}, &fused_second_gemm_spec, &fused_second_gemm);
      if (status != nullptr) return status;
      if (!fused_second_gemm || fused_second_gemm_spec.node != second_gemm_spec->node) {
        return nullptr;
      }

      *spec_out = BuildGemmReluGemmGraphSpec(*first_gemm_spec, relu_spec, fused_second_gemm_spec);
      *is_supported = true;
      return nullptr;
    }

    if (matmul_index == nodes.size() || add_index == nodes.size() || relu_index == nodes.size() ||
        first_gemm_index != nodes.size() || second_gemm_index != nodes.size()) {
      return nullptr;
    }

    const SupportedNodeSpec& matmul_spec = supported_specs[matmul_index];
    const SupportedNodeSpec& add_spec = supported_specs[add_index];
    const SupportedNodeSpec& relu_spec = supported_specs[relu_index];

    SupportedNodeSpec fused_add_spec;
    size_t matmul_output_input_index = 0;
    bool fused_add = false;
    status = FindSupportedAddConsumer(api, matmul_spec, {}, &fused_add_spec, &matmul_output_input_index, &fused_add);
    if (status != nullptr) return status;
    if (!fused_add || fused_add_spec.node != add_spec.node) {
      return nullptr;
    }

    SupportedNodeSpec fused_relu_spec;
    bool fused_relu = false;
    status = FindSupportedReluConsumer(api, fused_add_spec, {}, &fused_relu_spec, &fused_relu);
    if (status != nullptr) return status;
    if (!fused_relu || fused_relu_spec.node != relu_spec.node) {
      return nullptr;
    }

    *spec_out = BuildMatMulAddReluGraphSpec(matmul_spec, fused_add_spec, matmul_output_input_index, fused_relu_spec);
    *is_supported = true;
  }

  return nullptr;
}

}  // namespace
}  // namespace doe::ort_ep

#endif
