/* SPDX-License-Identifier: MIT */
#ifndef ORT_INCUMBENT_MODELS_H
#define ORT_INCUMBENT_MODELS_H

#include "ort_incumbent_cases.h"

namespace {

OrtStatus* CreateFloatValueInfo(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const char* name,
    const std::vector<int64_t>& dims,
    OrtValueInfo** value_info_out) {
  if (value_info_out == nullptr) {
    return api->CreateStatus(ORT_INVALID_ARGUMENT, "incumbent session smoke requires a value_info_out pointer.");
  }

  OrtTensorTypeAndShapeInfo* tensor_info = nullptr;
  OrtTypeInfo* type_info = nullptr;
  OrtStatus* status = api->CreateTensorTypeAndShapeInfo(&tensor_info);
  if (status != nullptr) goto cleanup;
  status = api->SetTensorElementType(tensor_info, kSmokeElementType);
  if (status != nullptr) goto cleanup;
  status = api->SetDimensions(tensor_info, dims.empty() ? nullptr : dims.data(), dims.size());
  if (status != nullptr) goto cleanup;
  status = model_editor_api->CreateTensorTypeInfo(tensor_info, &type_info);
  if (status != nullptr) goto cleanup;
  status = model_editor_api->CreateValueInfo(name, type_info, value_info_out);

cleanup:
  if (type_info != nullptr) api->ReleaseTypeInfo(type_info);
  if (tensor_info != nullptr) api->ReleaseTensorTypeAndShapeInfo(tensor_info);
  return status;
}

OrtStatus* CreateModelShell(const OrtModelEditorApi* model_editor_api, OrtModel** model_out, OrtGraph** graph_out) {
  const char* const domains[] = {""};
  const int opsets[] = {13};
  OrtStatus* status = model_editor_api->CreateModel(domains, opsets, 1, model_out);
  if (status != nullptr) return status;
  return model_editor_api->CreateGraph(graph_out);
}

OrtStatus* CreateAddModel(const OrtApi* api, const OrtModelEditorApi* model_editor_api, const SmokeCaseSpec& spec, OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* lhs = nullptr;
  OrtValueInfo* rhs = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* add_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", spec.input_dims[0], &lhs);
  status = CreateFloatValueInfo(api, model_editor_api, "lhs", spec.input_dims[0], &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", spec.input_dims[1], &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", spec.output_dims, &output);
  if (status != nullptr) goto cleanup;

  {
    OrtValueInfo* inputs[] = {lhs, rhs};
    status = model_editor_api->SetGraphInputs(graph, inputs, 2);
    if (status != nullptr) goto cleanup;
    lhs = nullptr;
    rhs = nullptr;
  }
  {
    OrtValueInfo* outputs[] = {output};
    status = model_editor_api->SetGraphOutputs(graph, outputs, 1);
    if (status != nullptr) goto cleanup;
    output = nullptr;
  }
  {
    const char* const input_names[] = {"lhs", "rhs"};
    const char* const output_names[] = {"output"};
    status = model_editor_api->CreateNode("Add", "", "add0", input_names, 2, output_names, 1, nullptr, 0, &add_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, add_node);
  if (status != nullptr) goto cleanup;
  add_node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (add_node != nullptr) api->ReleaseNode(add_node);
  if (lhs != nullptr) api->ReleaseValueInfo(lhs);
  if (rhs != nullptr) api->ReleaseValueInfo(rhs);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateReluModel(const OrtApi* api, const OrtModelEditorApi* model_editor_api, const SmokeCaseSpec& spec, OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* input = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* relu_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "input", spec.input_dims[0], &input);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", spec.output_dims, &output);
  if (status != nullptr) goto cleanup;

  {
    OrtValueInfo* inputs[] = {input};
    status = model_editor_api->SetGraphInputs(graph, inputs, 1);
    if (status != nullptr) goto cleanup;
    input = nullptr;
  }
  {
    OrtValueInfo* outputs[] = {output};
    status = model_editor_api->SetGraphOutputs(graph, outputs, 1);
    if (status != nullptr) goto cleanup;
    output = nullptr;
  }
  {
    const char* const input_names[] = {"input"};
    const char* const output_names[] = {"output"};
    status = model_editor_api->CreateNode("Relu", "", "relu0", input_names, 1, output_names, 1, nullptr, 0, &relu_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, relu_node);
  if (status != nullptr) goto cleanup;
  relu_node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (relu_node != nullptr) api->ReleaseNode(relu_node);
  if (input != nullptr) api->ReleaseValueInfo(input);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateMatMulModel(const OrtApi* api, const OrtModelEditorApi* model_editor_api, const SmokeCaseSpec& spec, OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* lhs = nullptr;
  OrtValueInfo* rhs = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* matmul_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", spec.input_dims[0], &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", spec.input_dims[1], &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", spec.output_dims, &output);
  if (status != nullptr) goto cleanup;

  {
    OrtValueInfo* inputs[] = {lhs, rhs};
    status = model_editor_api->SetGraphInputs(graph, inputs, 2);
    if (status != nullptr) goto cleanup;
    lhs = nullptr;
    rhs = nullptr;
  }
  {
    OrtValueInfo* outputs[] = {output};
    status = model_editor_api->SetGraphOutputs(graph, outputs, 1);
    if (status != nullptr) goto cleanup;
    output = nullptr;
  }
  {
    const char* const input_names[] = {"lhs", "rhs"};
    const char* const output_names[] = {"output"};
    status = model_editor_api->CreateNode("MatMul", "", "matmul0", input_names, 2, output_names, 1, nullptr, 0, &matmul_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, matmul_node);
  if (status != nullptr) goto cleanup;
  matmul_node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (matmul_node != nullptr) api->ReleaseNode(matmul_node);
  if (lhs != nullptr) api->ReleaseValueInfo(lhs);
  if (rhs != nullptr) api->ReleaseValueInfo(rhs);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateAddReluModel(const OrtApi* api, const OrtModelEditorApi* model_editor_api, const SmokeCaseSpec& spec, OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* lhs = nullptr;
  OrtValueInfo* rhs = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* add_node = nullptr;
  OrtNode* relu_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", spec.input_dims[0], &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", spec.input_dims[1], &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", spec.output_dims, &output);
  if (status != nullptr) goto cleanup;

  {
    OrtValueInfo* inputs[] = {lhs, rhs};
    status = model_editor_api->SetGraphInputs(graph, inputs, 2);
    if (status != nullptr) goto cleanup;
    lhs = nullptr;
    rhs = nullptr;
  }
  {
    OrtValueInfo* outputs[] = {output};
    status = model_editor_api->SetGraphOutputs(graph, outputs, 1);
    if (status != nullptr) goto cleanup;
    output = nullptr;
  }
  {
    const char* const input_names[] = {"lhs", "rhs"};
    const char* const output_names[] = {"sum"};
    status = model_editor_api->CreateNode("Add", "", "add0", input_names, 2, output_names, 1, nullptr, 0, &add_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, add_node);
  if (status != nullptr) goto cleanup;
  add_node = nullptr;
  {
    const char* const input_names[] = {"sum"};
    const char* const output_names[] = {"output"};
    status = model_editor_api->CreateNode("Relu", "", "relu0", input_names, 1, output_names, 1, nullptr, 0, &relu_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, relu_node);
  if (status != nullptr) goto cleanup;
  relu_node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (add_node != nullptr) api->ReleaseNode(add_node);
  if (relu_node != nullptr) api->ReleaseNode(relu_node);
  if (lhs != nullptr) api->ReleaseValueInfo(lhs);
  if (rhs != nullptr) api->ReleaseValueInfo(rhs);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateMatMulAddModel(const OrtApi* api, const OrtModelEditorApi* model_editor_api, const SmokeCaseSpec& spec, OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* lhs = nullptr;
  OrtValueInfo* rhs = nullptr;
  OrtValueInfo* bias = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* matmul_node = nullptr;
  OrtNode* add_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", spec.input_dims[0], &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", spec.input_dims[1], &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "bias", spec.input_dims[2], &bias);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", spec.output_dims, &output);
  if (status != nullptr) goto cleanup;

  {
    OrtValueInfo* inputs[] = {lhs, rhs, bias};
    status = model_editor_api->SetGraphInputs(graph, inputs, 3);
    if (status != nullptr) goto cleanup;
    lhs = nullptr;
    rhs = nullptr;
    bias = nullptr;
  }
  {
    OrtValueInfo* outputs[] = {output};
    status = model_editor_api->SetGraphOutputs(graph, outputs, 1);
    if (status != nullptr) goto cleanup;
    output = nullptr;
  }
  {
    const char* const input_names[] = {"lhs", "rhs"};
    const char* const output_names[] = {"product"};
    status = model_editor_api->CreateNode("MatMul", "", "matmul0", input_names, 2, output_names, 1, nullptr, 0, &matmul_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, matmul_node);
  if (status != nullptr) goto cleanup;
  matmul_node = nullptr;
  {
    const char* const input_names[] = {"product", "bias"};
    const char* const output_names[] = {"output"};
    status = model_editor_api->CreateNode("Add", "", "add0", input_names, 2, output_names, 1, nullptr, 0, &add_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, add_node);
  if (status != nullptr) goto cleanup;
  add_node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (matmul_node != nullptr) api->ReleaseNode(matmul_node);
  if (add_node != nullptr) api->ReleaseNode(add_node);
  if (lhs != nullptr) api->ReleaseValueInfo(lhs);
  if (rhs != nullptr) api->ReleaseValueInfo(rhs);
  if (bias != nullptr) api->ReleaseValueInfo(bias);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateMatMulAddReluModel(const OrtApi* api, const OrtModelEditorApi* model_editor_api, const SmokeCaseSpec& spec, OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* lhs = nullptr;
  OrtValueInfo* rhs = nullptr;
  OrtValueInfo* bias = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* matmul_node = nullptr;
  OrtNode* add_node = nullptr;
  OrtNode* relu_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", spec.input_dims[0], &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", spec.input_dims[1], &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "bias", spec.input_dims[2], &bias);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", spec.output_dims, &output);
  if (status != nullptr) goto cleanup;

  {
    OrtValueInfo* inputs[] = {lhs, rhs, bias};
    status = model_editor_api->SetGraphInputs(graph, inputs, 3);
    if (status != nullptr) goto cleanup;
    lhs = nullptr;
    rhs = nullptr;
    bias = nullptr;
  }
  {
    OrtValueInfo* outputs[] = {output};
    status = model_editor_api->SetGraphOutputs(graph, outputs, 1);
    if (status != nullptr) goto cleanup;
    output = nullptr;
  }
  {
    const char* const input_names[] = {"lhs", "rhs"};
    const char* const output_names[] = {"product"};
    status = model_editor_api->CreateNode("MatMul", "", "matmul0", input_names, 2, output_names, 1, nullptr, 0, &matmul_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, matmul_node);
  if (status != nullptr) goto cleanup;
  matmul_node = nullptr;
  {
    const char* const input_names[] = {"product", "bias"};
    const char* const output_names[] = {"sum"};
    status = model_editor_api->CreateNode("Add", "", "add0", input_names, 2, output_names, 1, nullptr, 0, &add_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, add_node);
  if (status != nullptr) goto cleanup;
  add_node = nullptr;
  {
    const char* const input_names[] = {"sum"};
    const char* const output_names[] = {"output"};
    status = model_editor_api->CreateNode("Relu", "", "relu0", input_names, 1, output_names, 1, nullptr, 0, &relu_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, relu_node);
  if (status != nullptr) goto cleanup;
  relu_node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (matmul_node != nullptr) api->ReleaseNode(matmul_node);
  if (add_node != nullptr) api->ReleaseNode(add_node);
  if (relu_node != nullptr) api->ReleaseNode(relu_node);
  if (lhs != nullptr) api->ReleaseValueInfo(lhs);
  if (rhs != nullptr) api->ReleaseValueInfo(rhs);
  if (bias != nullptr) api->ReleaseValueInfo(bias);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateSmokeModel(const OrtApi* api, const OrtModelEditorApi* model_editor_api, const SmokeCaseSpec& spec, OrtModel** out_model) {
  switch (spec.model_kind) {
    case SmokeModelKind::kAdd:
      return CreateAddModel(api, model_editor_api, spec, out_model);
    case SmokeModelKind::kRelu:
      return CreateReluModel(api, model_editor_api, spec, out_model);
    case SmokeModelKind::kMatMul:
      return CreateMatMulModel(api, model_editor_api, spec, out_model);
    case SmokeModelKind::kMatMulAdd:
      return CreateMatMulAddModel(api, model_editor_api, spec, out_model);
    case SmokeModelKind::kMatMulAddRelu:
      return CreateMatMulAddReluModel(api, model_editor_api, spec, out_model);
    case SmokeModelKind::kAddRelu:
      return CreateAddReluModel(api, model_editor_api, spec, out_model);
  }
  return api->CreateStatus(ORT_FAIL, "incumbent session smoke reached an unknown model kind.");
}

}  // namespace

#endif
