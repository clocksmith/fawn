/* SPDX-License-Identifier: MIT */
#include "doe_ort_ep_graph.h"
#include "doe_ort_ep_kernels.h"

namespace doe::ort_ep {

namespace {

std::atomic<uint64_t> g_get_capability_calls{0};
std::atomic<uint64_t> g_claimed_nodes{0};
std::atomic<uint64_t> g_compile_calls{0};
std::atomic<uint64_t> g_create_state_calls{0};
std::atomic<uint64_t> g_compute_calls{0};
std::atomic<uint64_t> g_release_state_calls{0};
std::array<std::atomic<uint64_t>, kCompiledOpKindCount> g_claimed_op_nodes{};
std::array<std::atomic<uint64_t>, kCompiledOpKindCount> g_compiled_op_groups{};
std::array<std::atomic<uint64_t>, kCompiledOpKindCount> g_compute_op_calls{};

void IncrementClaimCounters(const CompiledOpKind kind) {
  const size_t idx = OpIndex(kind);
  if (idx >= kOpMetadata.size()) {
    return;
  }
  const OpKindMetadata& meta = kOpMetadata[idx];
  g_claimed_nodes.fetch_add(meta.claimed_node_count, std::memory_order_relaxed);
  for (const ClaimIncrement& inc : meta.claim_breakdown) {
    if (inc.count != 0) {
      g_claimed_op_nodes[OpIndex(inc.kind)].fetch_add(inc.count, std::memory_order_relaxed);
    }
  }
}

void IncrementCompiledGroupCounters(const CompiledOpKind kind) {
  const size_t idx = OpIndex(kind);
  if (idx < g_compiled_op_groups.size()) {
    g_compiled_op_groups[idx].fetch_add(1, std::memory_order_relaxed);
  }
}

void IncrementComputeCounters(const CompiledOpKind kind) {
  const size_t idx = OpIndex(kind);
  if (idx < g_compute_op_calls.size()) {
    g_compute_op_calls[idx].fetch_add(1, std::memory_order_relaxed);
  }
}

OrtStatus* ORT_API_CALL CreateStateImpl(
    OrtNodeComputeInfo* this_ptr,
    OrtNodeComputeContext* compute_context,
    void** compute_state) {
  auto& info = ComputeInfoSelf(this_ptr);
  if (compute_state == nullptr) {
    return MakeInvalidArgumentStatus(info.bindings.api, "Doe ORT plugin EP requires a compute_state output pointer.");
  }

  g_create_state_calls.fetch_add(1, std::memory_order_relaxed);
  const char* context_node_name =
      info.bindings.ep_api != nullptr && compute_context != nullptr
          ? info.bindings.ep_api->NodeComputeContext_NodeName(compute_context)
          : nullptr;

  auto state = std::make_unique<CompiledComputeState>();
  state->node_name = context_node_name != nullptr ? context_node_name : info.node_name;
  state->op_kind = info.op_kind;
  *compute_state = state.release();
  return nullptr;
}

OrtStatus* ORT_API_CALL ComputeImpl(
    OrtNodeComputeInfo* this_ptr,
    void* compute_state,
    OrtKernelContext* kernel_context) {
  (void)compute_state;
  auto& info = ComputeInfoSelf(this_ptr);
  if (kernel_context == nullptr) {
    return MakeInvalidArgumentStatus(info.bindings.api, "Doe ORT plugin EP requires a kernel_context input.");
  }

  g_compute_calls.fetch_add(1, std::memory_order_relaxed);
  IncrementComputeCounters(info.op_kind);

  OrtStatus* status =
      ValidateRuntimeArity(info, kernel_context, ExpectedInputCountForKind(info.op_kind), kSingleOutputCount);
  if (status != nullptr) return status;

  switch (info.op_kind) {
    case CompiledOpKind::kIdentity:
      return ExecuteIdentity(info, kernel_context);
    case CompiledOpKind::kAdd:
      return ExecuteAddEpilogue(info, kernel_context, false);
    case CompiledOpKind::kRelu:
      return ExecuteUnaryElementwise<&ReluValue>(info, kernel_context);
    case CompiledOpKind::kSigmoid:
      return ExecuteUnaryElementwise<&SigmoidValue>(info, kernel_context);
    case CompiledOpKind::kTanh:
      return ExecuteUnaryElementwise<&TanhValue>(info, kernel_context);
    case CompiledOpKind::kGelu:
      return ExecuteUnaryElementwise<&GeluValue>(info, kernel_context);
    case CompiledOpKind::kMatMul:
      return ExecuteMatMul(info, kernel_context);
    case CompiledOpKind::kGemm:
      return ExecuteLinearWithBias(info, kernel_context, "gemm_bias", false);
    case CompiledOpKind::kGemmReluGemm:
      return ExecuteGemmReluGemm(info, kernel_context);
    case CompiledOpKind::kMatMulAdd:
      return ExecuteLinearWithBias(info, kernel_context, "add_input", false);
    case CompiledOpKind::kMatMulAddRelu:
      return ExecuteLinearWithBias(info, kernel_context, "add_input", true);
    case CompiledOpKind::kAddRelu:
      return ExecuteAddEpilogue(info, kernel_context, true);
    case CompiledOpKind::kSoftmax:
      return ExecuteSoftmax(info, kernel_context);
    case CompiledOpKind::kLayerNorm:
      return ExecuteLayerNorm(info, kernel_context);
    case CompiledOpKind::kConcat:
      return ExecuteConcat(info, kernel_context);
  }
  return MakeStatus(info.bindings.api, ORT_FAIL, "Doe ORT plugin EP reached an unknown compiled op kind.");
}

void ORT_API_CALL ReleaseStateImpl(OrtNodeComputeInfo* this_ptr, void* compute_state) {
  (void)this_ptr;
  g_release_state_calls.fetch_add(1, std::memory_order_relaxed);
  delete static_cast<CompiledComputeState*>(compute_state);
}

}  // namespace

DoeOrtEp::DoeOrtEp(std::string registration_name, ApiBindings bindings)
    : OrtEp{},
      registration_name_(registration_name.empty() ? "DoeExecutionProvider" : std::move(registration_name)),
      bindings_(bindings) {
  ort_version_supported = kOrtPluginEpRuntimeApiVersion;
  GetName = &GetNameImpl;
  GetCapability = &GetCapabilityImpl;
  Compile = &CompileImpl;
  ReleaseNodeComputeInfos = &ReleaseNodeComputeInfosImpl;
  GetPreferredDataLayout = &GetPreferredDataLayoutImpl;
  OnRunStart = &OnRunStartImpl;
  OnRunEnd = &OnRunEndImpl;
  GetCompiledModelCompatibilityInfo = &GetCompiledModelCompatibilityInfoImpl;
}

DoeOrtEp& DoeOrtEp::Self(OrtEp* this_ptr) {
  return *static_cast<DoeOrtEp*>(this_ptr);
}

const DoeOrtEp& DoeOrtEp::Self(const OrtEp* this_ptr) {
  return *static_cast<const DoeOrtEp*>(this_ptr);
}

const char* ORT_API_CALL DoeOrtEp::GetNameImpl(const OrtEp* this_ptr) NO_EXCEPTION {
  return Self(this_ptr).registration_name_.c_str();
}

void ResetDebugCounters() NO_EXCEPTION {
  g_get_capability_calls.store(0, std::memory_order_relaxed);
  g_claimed_nodes.store(0, std::memory_order_relaxed);
  g_compile_calls.store(0, std::memory_order_relaxed);
  g_create_state_calls.store(0, std::memory_order_relaxed);
  g_compute_calls.store(0, std::memory_order_relaxed);
  g_release_state_calls.store(0, std::memory_order_relaxed);
  for (size_t i = 0; i < kCompiledOpKindCount; ++i) {
    g_claimed_op_nodes[i].store(0, std::memory_order_relaxed);
    g_compiled_op_groups[i].store(0, std::memory_order_relaxed);
    g_compute_op_calls[i].store(0, std::memory_order_relaxed);
  }
}

DoeOrtEpDebugCounters SnapshotDebugCounters() NO_EXCEPTION {
  const auto claimed = [](CompiledOpKind k) {
    return g_claimed_op_nodes[OpIndex(k)].load(std::memory_order_relaxed);
  };
  const auto compiled = [](CompiledOpKind k) {
    return g_compiled_op_groups[OpIndex(k)].load(std::memory_order_relaxed);
  };
  const auto computed = [](CompiledOpKind k) {
    return g_compute_op_calls[OpIndex(k)].load(std::memory_order_relaxed);
  };
  return DoeOrtEpDebugCounters{
      .get_capability_calls = g_get_capability_calls.load(std::memory_order_relaxed),
      .claimed_nodes = g_claimed_nodes.load(std::memory_order_relaxed),
      .claimed_identity_nodes = claimed(CompiledOpKind::kIdentity),
      .claimed_add_nodes = claimed(CompiledOpKind::kAdd),
      .claimed_relu_nodes = claimed(CompiledOpKind::kRelu),
      .claimed_sigmoid_nodes = claimed(CompiledOpKind::kSigmoid),
      .claimed_tanh_nodes = claimed(CompiledOpKind::kTanh),
      .claimed_gelu_nodes = claimed(CompiledOpKind::kGelu),
      .claimed_matmul_nodes = claimed(CompiledOpKind::kMatMul),
      .claimed_gemm_nodes = claimed(CompiledOpKind::kGemm),
      .claimed_softmax_nodes = claimed(CompiledOpKind::kSoftmax),
      .claimed_layernorm_nodes = claimed(CompiledOpKind::kLayerNorm),
      .claimed_concat_nodes = claimed(CompiledOpKind::kConcat),
      .compile_calls = g_compile_calls.load(std::memory_order_relaxed),
      .compiled_identity_groups = compiled(CompiledOpKind::kIdentity),
      .compiled_add_groups = compiled(CompiledOpKind::kAdd),
      .compiled_relu_groups = compiled(CompiledOpKind::kRelu),
      .compiled_sigmoid_groups = compiled(CompiledOpKind::kSigmoid),
      .compiled_tanh_groups = compiled(CompiledOpKind::kTanh),
      .compiled_gelu_groups = compiled(CompiledOpKind::kGelu),
      .compiled_matmul_groups = compiled(CompiledOpKind::kMatMul),
      .compiled_gemm_groups = compiled(CompiledOpKind::kGemm),
      .compiled_gemm_relu_gemm_groups = compiled(CompiledOpKind::kGemmReluGemm),
      .compiled_matmul_add_groups = compiled(CompiledOpKind::kMatMulAdd),
      .compiled_matmul_add_relu_groups = compiled(CompiledOpKind::kMatMulAddRelu),
      .compiled_add_relu_groups = compiled(CompiledOpKind::kAddRelu),
      .compiled_softmax_groups = compiled(CompiledOpKind::kSoftmax),
      .compiled_layernorm_groups = compiled(CompiledOpKind::kLayerNorm),
      .compiled_concat_groups = compiled(CompiledOpKind::kConcat),
      .create_state_calls = g_create_state_calls.load(std::memory_order_relaxed),
      .compute_calls = g_compute_calls.load(std::memory_order_relaxed),
      .compute_identity_calls = computed(CompiledOpKind::kIdentity),
      .compute_add_calls = computed(CompiledOpKind::kAdd),
      .compute_relu_calls = computed(CompiledOpKind::kRelu),
      .compute_sigmoid_calls = computed(CompiledOpKind::kSigmoid),
      .compute_tanh_calls = computed(CompiledOpKind::kTanh),
      .compute_gelu_calls = computed(CompiledOpKind::kGelu),
      .compute_matmul_calls = computed(CompiledOpKind::kMatMul),
      .compute_gemm_calls = computed(CompiledOpKind::kGemm),
      .compute_gemm_relu_gemm_calls = computed(CompiledOpKind::kGemmReluGemm),
      .compute_matmul_add_calls = computed(CompiledOpKind::kMatMulAdd),
      .compute_matmul_add_relu_calls = computed(CompiledOpKind::kMatMulAddRelu),
      .compute_add_relu_calls = computed(CompiledOpKind::kAddRelu),
      .compute_softmax_calls = computed(CompiledOpKind::kSoftmax),
      .compute_layernorm_calls = computed(CompiledOpKind::kLayerNorm),
      .compute_concat_calls = computed(CompiledOpKind::kConcat),
      .release_state_calls = g_release_state_calls.load(std::memory_order_relaxed),
  };
}

OrtStatus* ORT_API_CALL DoeOrtEp::GetCapabilityImpl(
    OrtEp* this_ptr,
    const OrtGraph* graph,
    OrtEpGraphSupportInfo* graph_support_info) NO_EXCEPTION {
  auto& self = Self(this_ptr);
  if (graph == nullptr || graph_support_info == nullptr) {
    return MakeStatus(
        self.bindings_.api,
        ORT_INVALID_ARGUMENT,
        "Doe ORT plugin EP requires non-null graph and graph_support_info inputs.");
  }
  if (self.bindings_.ep_api == nullptr) {
    return MakeStatus(self.bindings_.api, ORT_NOT_IMPLEMENTED, "Doe ORT plugin EP requires OrtEpApi to report graph support.");
  }

  g_get_capability_calls.fetch_add(1, std::memory_order_relaxed);

  std::vector<const OrtNode*> nodes;
  OrtStatus* status = GetGraphNodes(self.bindings_.api, graph, &nodes);
  if (status != nullptr) return status;

  std::unordered_set<const OrtNode*> claimed_nodes;
  for (const OrtNode* node : nodes) {
    if (node == nullptr || claimed_nodes.find(node) != claimed_nodes.end()) {
      continue;
    }

    SupportedNodeSpec node_spec;
    bool node_supported = false;
    status = GetSupportedNodeSpec(self.bindings_.api, node, &node_spec, &node_supported);
    if (status != nullptr) return status;
    if (!node_supported) {
      continue;
    }

    SupportedGraphSpec graph_spec{
        .kind = node_spec.kind,
        .default_node_name = node_spec.node_name.empty() ? CompiledOpKindName(node_spec.kind) : node_spec.node_name,
        .fused_nodes = {node},
        .logical_input_names = {},
    };

    if (node_spec.kind == CompiledOpKind::kMatMul) {
      SupportedNodeSpec add_spec;
      size_t matmul_output_input_index = 0;
      bool found_add = false;
      status = FindSupportedAddConsumer(
          self.bindings_.api, node_spec, claimed_nodes, &add_spec, &matmul_output_input_index, &found_add);
      if (status != nullptr) return status;
      if (found_add) {
        SupportedNodeSpec relu_spec;
        bool found_relu = false;
        status = FindSupportedReluConsumer(self.bindings_.api, add_spec, claimed_nodes, &relu_spec, &found_relu);
        if (status != nullptr) return status;
        graph_spec = found_relu
            ? BuildMatMulAddReluGraphSpec(node_spec, add_spec, matmul_output_input_index, relu_spec)
            : BuildMatMulAddGraphSpec(node_spec, add_spec, matmul_output_input_index);
      }
    } else if (node_spec.kind == CompiledOpKind::kGemm) {
      SupportedNodeSpec relu_spec;
      bool found_relu = false;
      status = FindSupportedReluConsumer(self.bindings_.api, node_spec, claimed_nodes, &relu_spec, &found_relu);
      if (status != nullptr) return status;
      if (found_relu) {
        SupportedNodeSpec second_gemm_spec;
        bool found_second_gemm = false;
        status = FindSupportedGemmConsumer(
            self.bindings_.api, relu_spec, claimed_nodes, &second_gemm_spec, &found_second_gemm);
        if (status != nullptr) return status;
        if (found_second_gemm) {
          graph_spec = BuildGemmReluGemmGraphSpec(node_spec, relu_spec, second_gemm_spec);
        }
      }
    } else if (node_spec.kind == CompiledOpKind::kAdd) {
      SupportedNodeSpec relu_spec;
      bool found_relu = false;
      status = FindSupportedReluConsumer(self.bindings_.api, node_spec, claimed_nodes, &relu_spec, &found_relu);
      if (status != nullptr) return status;
      if (found_relu) {
        graph_spec = BuildAddReluGraphSpec(node_spec, relu_spec);
      }
    }

    status = self.bindings_.ep_api->EpGraphSupportInfo_AddNodesToFuse(
        graph_support_info,
        graph_spec.fused_nodes.data(),
        graph_spec.fused_nodes.size(),
        nullptr);
    if (status != nullptr) return status;

    for (const OrtNode* claimed_node : graph_spec.fused_nodes) {
      claimed_nodes.insert(claimed_node);
    }
    IncrementClaimCounters(graph_spec.kind);
  }

  return nullptr;
}

OrtStatus* ORT_API_CALL DoeOrtEp::CompileImpl(
    OrtEp* this_ptr,
    const OrtGraph** graphs,
    const OrtNode** fused_nodes,
    const size_t count,
    OrtNodeComputeInfo** node_compute_infos,
    OrtNode** ep_context_nodes) NO_EXCEPTION {
  auto& self = Self(this_ptr);
  g_compile_calls.fetch_add(1, std::memory_order_relaxed);

  if (count != 0 && graphs == nullptr) {
    return MakeStatus(
        self.bindings_.api, ORT_INVALID_ARGUMENT, "Doe ORT plugin EP requires graphs when compiling assigned nodes.");
  }
  if (count != 0 && node_compute_infos == nullptr) {
    return MakeStatus(
        self.bindings_.api,
        ORT_INVALID_ARGUMENT,
        "Doe ORT plugin EP requires node_compute_infos when compiling graphs.");
  }
  if (node_compute_infos != nullptr) {
    for (size_t index = 0; index < count; ++index) {
      node_compute_infos[index] = nullptr;
    }
  }
  if (ep_context_nodes != nullptr) {
    for (size_t index = 0; index < count; ++index) {
      ep_context_nodes[index] = nullptr;
    }
  }

  for (size_t index = 0; index < count; ++index) {
    SupportedGraphSpec graph_spec;
    bool graph_supported = false;
    OrtStatus* status = AnalyzeSupportedGraph(self.bindings_.api, graphs[index], &graph_spec, &graph_supported);
    if (status != nullptr) {
      ReleaseNodeComputeInfosImpl(this_ptr, node_compute_infos, index);
      return status;
    }
    if (!graph_supported) {
      ReleaseNodeComputeInfosImpl(this_ptr, node_compute_infos, index);
      return MakeStatus(
          self.bindings_.api,
          ORT_NOT_IMPLEMENTED,
          "Doe ORT plugin EP was asked to compile a graph outside its narrow float32 Identity/Add/Relu/MatMul/Gemm/Gemm->Relu->Gemm/MatMul->Add/MatMul->Add->Relu/Add->Relu slice.");
    }

    auto info = std::make_unique<CompiledNodeComputeInfo>();
    info->base.ort_version_supported = ORT_API_VERSION;
    info->base.CreateState = &CreateStateImpl;
    info->base.Compute = &ComputeImpl;
    info->base.ReleaseState = &ReleaseStateImpl;
    info->bindings = self.bindings_;
    info->op_kind = graph_spec.kind;
    status = ResolveGraphInputBindings(
        self.bindings_.api,
        graphs[index],
        graph_spec,
        &info->input_binding_indices,
        &info->input_binding_count);
    if (status != nullptr) {
      ReleaseNodeComputeInfosImpl(this_ptr, node_compute_infos, index);
      return status;
    }

    const OrtNode* name_source =
        fused_nodes != nullptr && fused_nodes[index] != nullptr ? fused_nodes[index] : graph_spec.fused_nodes.front();
    const char* node_name = nullptr;
    status = self.bindings_.api->Node_GetName(name_source, &node_name);
    if (status != nullptr) {
      ReleaseNodeComputeInfosImpl(this_ptr, node_compute_infos, index);
      return status;
    }
    info->node_name = node_name != nullptr && node_name[0] != '\0' ? node_name : graph_spec.default_node_name;

    IncrementCompiledGroupCounters(info->op_kind);
    node_compute_infos[index] = &info.release()->base;
  }

  return nullptr;
}

void ORT_API_CALL DoeOrtEp::ReleaseNodeComputeInfosImpl(
    OrtEp* this_ptr,
    OrtNodeComputeInfo** node_compute_infos,
    const size_t num_node_compute_infos) NO_EXCEPTION {
  (void)this_ptr;
  if (node_compute_infos == nullptr) {
    return;
  }
  for (size_t index = 0; index < num_node_compute_infos; ++index) {
    if (node_compute_infos[index] != nullptr) {
      delete &ComputeInfoSelf(node_compute_infos[index]);
      node_compute_infos[index] = nullptr;
    }
  }
}

OrtStatus* ORT_API_CALL DoeOrtEp::GetPreferredDataLayoutImpl(
    OrtEp* this_ptr,
    OrtEpDataLayout* preferred_data_layout) NO_EXCEPTION {
  if (preferred_data_layout == nullptr) {
    return MakeStatus(
        Self(this_ptr).bindings_.api,
        ORT_INVALID_ARGUMENT,
        "Doe ORT plugin EP requires a preferred_data_layout output pointer.");
  }
  *preferred_data_layout = OrtEpDataLayout_NCHW;
  return nullptr;
}

OrtStatus* ORT_API_CALL DoeOrtEp::OnRunStartImpl(
    OrtEp* this_ptr,
    const OrtRunOptions* run_options) NO_EXCEPTION {
  (void)this_ptr;
  (void)run_options;
  return nullptr;
}

OrtStatus* ORT_API_CALL DoeOrtEp::OnRunEndImpl(
    OrtEp* this_ptr,
    const OrtRunOptions* run_options,
    const bool sync_stream) NO_EXCEPTION {
  (void)this_ptr;
  (void)run_options;
  (void)sync_stream;
  return nullptr;
}

const char* ORT_API_CALL DoeOrtEp::GetCompiledModelCompatibilityInfoImpl(
    OrtEp* this_ptr,
    const OrtGraph* graph) NO_EXCEPTION {
  (void)this_ptr;
  (void)graph;
  return kCompatibilityInfo;
}

}  // namespace doe::ort_ep
