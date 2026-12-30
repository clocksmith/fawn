/* SPDX-License-Identifier: MIT */
#ifndef DOE_SESSION_MODELS_H
#define DOE_SESSION_MODELS_H

#include "doe_session_cases.h"

namespace {

OrtStatus* CreateFloatValueInfo(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const char* name,
    const std::vector<int64_t>& dims,
    OrtValueInfo** value_info_out) {
  if (value_info_out == nullptr) {
    return api->CreateStatus(ORT_INVALID_ARGUMENT, "Doe ORT plugin EP smoke requires a value_info_out pointer.");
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

OrtStatus* CreateModelShellAtOpset(
    const OrtModelEditorApi* model_editor_api,
    int opset_version,
    OrtModel** model_out,
    OrtGraph** graph_out) {
  const char* const domains[] = {""};
  const int opsets[] = {opset_version};
  OrtStatus* status = model_editor_api->CreateModel(domains, opsets, 1, model_out);
  if (status != nullptr) return status;
  return model_editor_api->CreateGraph(graph_out);
}

OrtStatus* CreateModelShell(const OrtModelEditorApi* model_editor_api, OrtModel** model_out, OrtGraph** graph_out) {
  return CreateModelShellAtOpset(model_editor_api, 13, model_out, graph_out);
}

OrtStatus* CreateAddModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& lhs_dims,
    const std::vector<int64_t>& rhs_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* lhs = nullptr;
  OrtValueInfo* rhs = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* add_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", lhs_dims, &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", rhs_dims, &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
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

OrtStatus* CreateIdentityModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& input_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* input = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* identity_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "input", input_dims, &input);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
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
    status =
        model_editor_api->CreateNode("Identity", "", "identity0", input_names, 1, output_names, 1, nullptr, 0, &identity_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, identity_node);
  if (status != nullptr) goto cleanup;
  identity_node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (identity_node != nullptr) api->ReleaseNode(identity_node);
  if (input != nullptr) api->ReleaseValueInfo(input);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateUnaryModelAtOpset(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const char* op_type,
    const char* node_name,
    int opset_version,
    const std::vector<int64_t>& input_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* input = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* node = nullptr;
  OrtStatus* status = CreateModelShellAtOpset(model_editor_api, opset_version, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "input", input_dims, &input);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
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
    status = model_editor_api->CreateNode(op_type, "", node_name, input_names, 1, output_names, 1, nullptr, 0, &node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, node);
  if (status != nullptr) goto cleanup;
  node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (node != nullptr) api->ReleaseNode(node);
  if (input != nullptr) api->ReleaseValueInfo(input);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateUnaryModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const char* op_type,
    const char* node_name,
    const std::vector<int64_t>& input_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  return CreateUnaryModelAtOpset(api, model_editor_api, op_type, node_name, 13, input_dims, output_dims, out_model);
}

OrtStatus* CreateReluModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& input_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  return CreateUnaryModel(api, model_editor_api, "Relu", "relu0", input_dims, output_dims, out_model);
}

OrtStatus* CreateAddReluModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& lhs_dims,
    const std::vector<int64_t>& rhs_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* lhs = nullptr;
  OrtValueInfo* rhs = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* add_node = nullptr;
  OrtNode* relu_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", lhs_dims, &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", rhs_dims, &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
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

OrtStatus* CreateMatMulModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& lhs_dims,
    const std::vector<int64_t>& rhs_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* lhs = nullptr;
  OrtValueInfo* rhs = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* matmul_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", lhs_dims, &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", rhs_dims, &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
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
    status =
        model_editor_api->CreateNode("MatMul", "", "matmul0", input_names, 2, output_names, 1, nullptr, 0, &matmul_node);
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

OrtStatus* CreateGemmModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& lhs_dims,
    const std::vector<int64_t>& rhs_dims,
    const std::vector<int64_t>& bias_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* lhs = nullptr;
  OrtValueInfo* rhs = nullptr;
  OrtValueInfo* bias = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* gemm_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", lhs_dims, &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", rhs_dims, &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "bias", bias_dims, &bias);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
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
    const char* const input_names[] = {"lhs", "rhs", "bias"};
    const char* const output_names[] = {"output"};
    status = model_editor_api->CreateNode("Gemm", "", "gemm0", input_names, 3, output_names, 1, nullptr, 0, &gemm_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, gemm_node);
  if (status != nullptr) goto cleanup;
  gemm_node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (gemm_node != nullptr) api->ReleaseNode(gemm_node);
  if (lhs != nullptr) api->ReleaseValueInfo(lhs);
  if (rhs != nullptr) api->ReleaseValueInfo(rhs);
  if (bias != nullptr) api->ReleaseValueInfo(bias);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateGemmReluGemmModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& input_dims,
    const std::vector<int64_t>& hidden_weight_dims,
    const std::vector<int64_t>& hidden_bias_dims,
    const std::vector<int64_t>& output_weight_dims,
    const std::vector<int64_t>& output_bias_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* input = nullptr;
  OrtValueInfo* hidden_weight = nullptr;
  OrtValueInfo* hidden_bias = nullptr;
  OrtValueInfo* output_weight = nullptr;
  OrtValueInfo* output_bias = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* hidden_gemm_node = nullptr;
  OrtNode* relu_node = nullptr;
  OrtNode* output_gemm_node = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "input", input_dims, &input);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "hidden_w", hidden_weight_dims, &hidden_weight);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "hidden_bias", hidden_bias_dims, &hidden_bias);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output_w", output_weight_dims, &output_weight);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output_bias", output_bias_dims, &output_bias);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
  if (status != nullptr) goto cleanup;

  {
    OrtValueInfo* inputs[] = {input, hidden_weight, hidden_bias, output_weight, output_bias};
    status = model_editor_api->SetGraphInputs(graph, inputs, 5);
    if (status != nullptr) goto cleanup;
    input = nullptr;
    hidden_weight = nullptr;
    hidden_bias = nullptr;
    output_weight = nullptr;
    output_bias = nullptr;
  }
  {
    OrtValueInfo* outputs[] = {output};
    status = model_editor_api->SetGraphOutputs(graph, outputs, 1);
    if (status != nullptr) goto cleanup;
    output = nullptr;
  }
  {
    const char* const input_names[] = {"input", "hidden_w", "hidden_bias"};
    const char* const output_names[] = {"hidden_linear"};
    status =
        model_editor_api->CreateNode("Gemm", "", "hidden_gemm0", input_names, 3, output_names, 1, nullptr, 0, &hidden_gemm_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, hidden_gemm_node);
  if (status != nullptr) goto cleanup;
  hidden_gemm_node = nullptr;
  {
    const char* const input_names[] = {"hidden_linear"};
    const char* const output_names[] = {"hidden_relu"};
    status = model_editor_api->CreateNode("Relu", "", "relu0", input_names, 1, output_names, 1, nullptr, 0, &relu_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, relu_node);
  if (status != nullptr) goto cleanup;
  relu_node = nullptr;
  {
    const char* const input_names[] = {"hidden_relu", "output_w", "output_bias"};
    const char* const output_names[] = {"output"};
    status =
        model_editor_api->CreateNode("Gemm", "", "output_gemm0", input_names, 3, output_names, 1, nullptr, 0, &output_gemm_node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, output_gemm_node);
  if (status != nullptr) goto cleanup;
  output_gemm_node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (hidden_gemm_node != nullptr) api->ReleaseNode(hidden_gemm_node);
  if (relu_node != nullptr) api->ReleaseNode(relu_node);
  if (output_gemm_node != nullptr) api->ReleaseNode(output_gemm_node);
  if (input != nullptr) api->ReleaseValueInfo(input);
  if (hidden_weight != nullptr) api->ReleaseValueInfo(hidden_weight);
  if (hidden_bias != nullptr) api->ReleaseValueInfo(hidden_bias);
  if (output_weight != nullptr) api->ReleaseValueInfo(output_weight);
  if (output_bias != nullptr) api->ReleaseValueInfo(output_bias);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateMatMulAddModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& lhs_dims,
    const std::vector<int64_t>& rhs_dims,
    const std::vector<int64_t>& bias_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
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

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", lhs_dims, &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", rhs_dims, &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "bias", bias_dims, &bias);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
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
    status =
        model_editor_api->CreateNode("MatMul", "", "matmul0", input_names, 2, output_names, 1, nullptr, 0, &matmul_node);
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

OrtStatus* CreateMatMulAddReluModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& lhs_dims,
    const std::vector<int64_t>& rhs_dims,
    const std::vector<int64_t>& bias_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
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

  status = CreateFloatValueInfo(api, model_editor_api, "lhs", lhs_dims, &lhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "rhs", rhs_dims, &rhs);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "bias", bias_dims, &bias);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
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
    status =
        model_editor_api->CreateNode("MatMul", "", "matmul0", input_names, 2, output_names, 1, nullptr, 0, &matmul_node);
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

// LayerNormalization was added in ONNX opset 17. The 2-input form (X, Scale)
// with no Bias is what the Doe EP claims today; default axis=-1 and
// epsilon=1e-5 match the EP's CPU kernel.
OrtStatus* CreateLayerNormModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const std::vector<int64_t>& x_dims,
    const std::vector<int64_t>& scale_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* x = nullptr;
  OrtValueInfo* scale = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* node = nullptr;
  OrtStatus* status = CreateModelShellAtOpset(model_editor_api, 17, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "X", x_dims, &x);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "Scale", scale_dims, &scale);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
  if (status != nullptr) goto cleanup;

  {
    OrtValueInfo* inputs[] = {x, scale};
    status = model_editor_api->SetGraphInputs(graph, inputs, 2);
    if (status != nullptr) goto cleanup;
    x = nullptr;
    scale = nullptr;
  }
  {
    OrtValueInfo* outputs[] = {output};
    status = model_editor_api->SetGraphOutputs(graph, outputs, 1);
    if (status != nullptr) goto cleanup;
    output = nullptr;
  }
  {
    const char* const input_names[] = {"X", "Scale"};
    const char* const output_names[] = {"output"};
    status = model_editor_api->CreateNode(
        "LayerNormalization", "", "layernorm0", input_names, 2, output_names, 1, nullptr, 0, &node);
    if (status != nullptr) goto cleanup;
  }
  status = model_editor_api->AddNodeToGraph(graph, node);
  if (status != nullptr) goto cleanup;
  node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (node != nullptr) api->ReleaseNode(node);
  if (x != nullptr) api->ReleaseValueInfo(x);
  if (scale != nullptr) api->ReleaseValueInfo(scale);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

// Concat takes an integer axis attribute; the Doe EP claims the binary
// float32 form where the non-axis dims match on both inputs and the output
// axis dim is the sum of the two input axis dims.
OrtStatus* CreateBinaryConcatModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    int64_t axis,
    const std::vector<int64_t>& a_dims,
    const std::vector<int64_t>& b_dims,
    const std::vector<int64_t>& output_dims,
    OrtModel** out_model) {
  OrtModel* model = nullptr;
  OrtGraph* graph = nullptr;
  OrtValueInfo* a = nullptr;
  OrtValueInfo* b = nullptr;
  OrtValueInfo* output = nullptr;
  OrtNode* node = nullptr;
  OrtOpAttr* axis_attr = nullptr;
  OrtStatus* status = CreateModelShell(model_editor_api, &model, &graph);
  if (status != nullptr) goto cleanup;

  status = CreateFloatValueInfo(api, model_editor_api, "a", a_dims, &a);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "b", b_dims, &b);
  if (status != nullptr) goto cleanup;
  status = CreateFloatValueInfo(api, model_editor_api, "output", output_dims, &output);
  if (status != nullptr) goto cleanup;

  {
    OrtValueInfo* inputs[] = {a, b};
    status = model_editor_api->SetGraphInputs(graph, inputs, 2);
    if (status != nullptr) goto cleanup;
    a = nullptr;
    b = nullptr;
  }
  {
    OrtValueInfo* outputs[] = {output};
    status = model_editor_api->SetGraphOutputs(graph, outputs, 1);
    if (status != nullptr) goto cleanup;
    output = nullptr;
  }
  status = api->CreateOpAttr("axis", &axis, 1, ORT_OP_ATTR_INT, &axis_attr);
  if (status != nullptr) goto cleanup;
  {
    const char* const input_names[] = {"a", "b"};
    const char* const output_names[] = {"output"};
    OrtOpAttr* attrs[] = {axis_attr};
    status = model_editor_api->CreateNode(
        "Concat", "", "concat0", input_names, 2, output_names, 1, attrs, 1, &node);
  }
  // Release the attr immediately after CreateNode returns. CreateNode copies
  // the attribute, and retaining the original past this point risks double
  // free when the graph later tears down its owned copies.
  api->ReleaseOpAttr(axis_attr);
  axis_attr = nullptr;
  if (status != nullptr) goto cleanup;
  status = model_editor_api->AddNodeToGraph(graph, node);
  if (status != nullptr) goto cleanup;
  node = nullptr;
  status = model_editor_api->AddGraphToModel(model, graph);
  if (status != nullptr) goto cleanup;
  graph = nullptr;
  *out_model = model;
  model = nullptr;

cleanup:
  if (node != nullptr) api->ReleaseNode(node);
  if (axis_attr != nullptr) api->ReleaseOpAttr(axis_attr);
  if (a != nullptr) api->ReleaseValueInfo(a);
  if (b != nullptr) api->ReleaseValueInfo(b);
  if (output != nullptr) api->ReleaseValueInfo(output);
  if (graph != nullptr) api->ReleaseGraph(graph);
  if (model != nullptr) api->ReleaseModel(model);
  return status;
}

OrtStatus* CreateSmokeModel(
    const OrtApi* api,
    const OrtModelEditorApi* model_editor_api,
    const SmokeCaseSpec& spec,
    OrtModel** out_model) {
  switch (spec.model_kind) {
    case SmokeModelKind::kIdentity:
      return CreateIdentityModel(api, model_editor_api, spec.input_dims[0], spec.output_dims, out_model);
    case SmokeModelKind::kAdd:
      return CreateAddModel(api, model_editor_api, spec.input_dims[0], spec.input_dims[1], spec.output_dims, out_model);
    case SmokeModelKind::kRelu:
      return CreateReluModel(api, model_editor_api, spec.input_dims[0], spec.output_dims, out_model);
    case SmokeModelKind::kSigmoid:
      return CreateUnaryModel(api, model_editor_api, "Sigmoid", "sigmoid0", spec.input_dims[0], spec.output_dims, out_model);
    case SmokeModelKind::kTanh:
      return CreateUnaryModel(api, model_editor_api, "Tanh", "tanh0", spec.input_dims[0], spec.output_dims, out_model);
    case SmokeModelKind::kGelu:
      // Gelu was added in ONNX opset 20; the default opset 13 model shell
      // would fail at session-creation time.
      return CreateUnaryModelAtOpset(api, model_editor_api, "Gelu", "gelu0", 20, spec.input_dims[0], spec.output_dims, out_model);
    case SmokeModelKind::kMatMul:
      return CreateMatMulModel(api, model_editor_api, spec.input_dims[0], spec.input_dims[1], spec.output_dims, out_model);
    case SmokeModelKind::kGemm:
      return CreateGemmModel(
          api,
          model_editor_api,
          spec.input_dims[0],
          spec.input_dims[1],
          spec.input_dims[2],
          spec.output_dims,
          out_model);
    case SmokeModelKind::kGemmReluGemm:
      return CreateGemmReluGemmModel(
          api,
          model_editor_api,
          spec.input_dims[0],
          spec.input_dims[1],
          spec.input_dims[2],
          spec.input_dims[3],
          spec.input_dims[4],
          spec.output_dims,
          out_model);
    case SmokeModelKind::kMatMulAdd:
      return CreateMatMulAddModel(
          api,
          model_editor_api,
          spec.input_dims[0],
          spec.input_dims[1],
          spec.input_dims[2],
          spec.output_dims,
          out_model);
    case SmokeModelKind::kMatMulAddRelu:
      return CreateMatMulAddReluModel(
          api,
          model_editor_api,
          spec.input_dims[0],
          spec.input_dims[1],
          spec.input_dims[2],
          spec.output_dims,
          out_model);
    case SmokeModelKind::kAddRelu:
      return CreateAddReluModel(api, model_editor_api, spec.input_dims[0], spec.input_dims[1], spec.output_dims, out_model);
    case SmokeModelKind::kSoftmax:
      // Softmax is in opset 13+; default axis=-1 matches the Doe EP kernel's
      // last-axis reduction. No attribute needed.
      return CreateUnaryModelAtOpset(api, model_editor_api, "Softmax", "softmax0", 13, spec.input_dims[0], spec.output_dims, out_model);
    case SmokeModelKind::kLayerNorm:
      return CreateLayerNormModel(api, model_editor_api, spec.input_dims[0], spec.input_dims[1], spec.output_dims, out_model);
    case SmokeModelKind::kConcat:
      return CreateBinaryConcatModel(api, model_editor_api, /*axis=*/0, spec.input_dims[0], spec.input_dims[1], spec.output_dims, out_model);
  }
  return api->CreateStatus(ORT_FAIL, "Doe ORT plugin EP smoke reached an unknown model kind.");
}

}  // namespace

#endif
