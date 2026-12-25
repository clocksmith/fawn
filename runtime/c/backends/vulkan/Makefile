CC ?= cc
CXX ?= c++
AR ?= ar
include $(dir $(lastword $(MAKEFILE_LIST)))../../build-root.mk
OUT ?= $(DOE_C_TMP)/vulkan
REPO ?= ../../../..
CFLAGS ?= -O2 -g
STRICT = -std=c11 -Wall -Wextra -Werror -Wpedantic -Wconversion
SOURCES = src/external.c src/immediates.c src/driver_cache.c src/cache_file.c src/timeline.c src/surface.c src/surface_frames.c src/extensions.c src/surface_loader.c src/loader.c src/device_selection.c src/device_features.c src/resources.c src/memory.c src/pipeline.c src/descriptors.c src/commands.c src/writes.c src/textures.c src/image_formats.c src/texture_commands.c src/point_shader.c src/render_pipeline.c src/render_commands.c src/render_attachments.c src/render_initialization.c src/queries.c src/timestamp.c src/indirect.c src/draw_indirect.c src/render_vertices.c
OBJECTS = $(patsubst src/%.c,$(OUT)/%.o,$(SOURCES))
HEADERS = $(wildcard src/*.h include/*.h) $(wildcard $(REPO)/runtime/c/common/include/*.h)
.PHONY: all check abi surface-probe native native-descriptors native-storage native-render native-queries native-texture probe sanitize clean
all: $(OUT)/libdoe_vk.a
$(OUT):
	mkdir -p $(OUT)
$(OUT)/%.o: src/%.c $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) -c $< -o $@
$(OUT)/libdoe_vk.a: $(OBJECTS)
	$(AR) rcs $@ $^
$(OUT)/surface_features: tests/surface_features.c tests/feature_stub.h $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/surface_contract: tests/surface_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/surface_probe: tests/surface_probe.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/draw_indirect_contract: tests/draw_indirect_contract.c tests/render_draws.h $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/depth_copy_contract: tests/depth_copy_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/block_copy_contract: tests/block_copy_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/indexed_contract: tests/indexed_contract.c tests/render_draws.h $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/color_targets_contract: tests/color_targets_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/indirect_contract: tests/indirect_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/indirect_lifetime: tests/indirect_lifetime.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/depth_pipeline_contract: tests/depth_pipeline_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/image_format_contract: tests/image_format_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/depth_contract: tests/depth_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/attachment_subresources_contract: tests/attachment_subresources_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/feature_contract: tests/feature_contract.c tests/feature_stub.h $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/external_import: tests/external_import.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) -D_POSIX_C_SOURCE=200809L $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
.PHONY: external-import
# Physical two-device OPAQUE_FD/SYNC_FD round trip; exit 77 when unavailable.
external-import: $(OUT)/external_import
	$(OUT)/external_import
	$(OUT)/external_import --opaque
$(OUT)/native_features: tests/native_features.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
.PHONY: native-features
native-features: $(OUT)/native_features
	$(OUT)/native_features $(NATIVE_ARGS)
$(OUT)/ownership: tests/ownership.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/pipeline_sharing: tests/pipeline_sharing.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/descriptor_reuse: tests/descriptor_reuse.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
# The same descriptor clients under the AMD resource profile (see doe_vk.h).
$(OUT)/%_amd: tests/%.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) -DDOE_VK_TEST_PROFILE_AMD $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/%_candidate: tests/%.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) -DDOE_VK_TEST_PROFILE_CANDIDATE $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/command_spares: tests/command_spares.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/waiting_writes: tests/waiting_writes.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/native_compute: tests/native_compute.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/native_queries: tests/native_queries.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/native_render: tests/native_render.c tests/render_draws.h $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/native_storage: tests/native_storage.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/native_descriptors: tests/native_descriptors.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/native_texture: tests/native_texture.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/probe: tests/probe.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
abi:
	python3 tools/check_timestamp_source.py --repo $(REPO)
	python3 tools/check_abi.py --repo $(REPO) --cc $(CC)
$(OUT)/timestamp_lifetime: tests/timestamp_lifetime.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/timestamp_contract: tests/timestamp_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/query_contract: tests/query_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/pass_contract: tests/pass_contract.c tests/render_draws.h $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/render_contract: tests/render_contract.c tests/render_draws.h $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/loader_contract: tests/loader_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/adapter_identity: tests/adapter_identity.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
.PHONY: check-adapter-identity
check-adapter-identity: $(OUT)/adapter_identity
	$(OUT)/adapter_identity
.PHONY: sanitize-adapter-identity
sanitize-adapter-identity: | $(OUT)
	$(CC) $(STRICT) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(SOURCES) tests/adapter_identity.c -ldl -o $(OUT)/adapter_identity-sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 $(OUT)/adapter_identity-sanitize
$(OUT)/descriptor_contract: tests/descriptor_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
$(OUT)/texture_contract: tests/texture_contract.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
check: check-adapter-identity abi $(OUT)/color_targets_contract $(OUT)/surface_features $(OUT)/surface_contract $(OUT)/draw_indirect_contract $(OUT)/indexed_contract $(OUT)/depth_copy_contract $(OUT)/block_copy_contract $(OUT)/indirect_contract $(OUT)/indirect_lifetime $(OUT)/depth_pipeline_contract $(OUT)/image_format_contract $(OUT)/depth_contract $(OUT)/attachment_subresources_contract $(OUT)/feature_contract $(OUT)/pass_contract $(OUT)/timestamp_lifetime $(OUT)/timestamp_contract $(OUT)/ownership $(OUT)/texture_contract $(OUT)/descriptor_contract $(OUT)/loader_contract $(OUT)/render_contract $(OUT)/query_contract $(OUT)/pipeline_sharing $(OUT)/descriptor_reuse $(OUT)/command_spares $(OUT)/waiting_writes $(OUT)/descriptor_reuse_amd $(OUT)/descriptor_reuse_candidate $(OUT)/indirect_lifetime_amd $(OUT)/timestamp_lifetime_amd
	$(OUT)/color_targets_contract
	$(OUT)/surface_features
	$(OUT)/surface_contract
	$(OUT)/draw_indirect_contract
	$(OUT)/indexed_contract
	$(OUT)/depth_copy_contract
	$(OUT)/block_copy_contract
	$(OUT)/indirect_contract
	$(OUT)/indirect_lifetime
	$(OUT)/depth_pipeline_contract
	$(OUT)/image_format_contract
	$(OUT)/depth_contract
	$(OUT)/attachment_subresources_contract
	$(OUT)/feature_contract
	$(OUT)/ownership
	$(OUT)/loader_contract
	$(OUT)/render_contract
	$(OUT)/pass_contract
	$(OUT)/query_contract
	$(OUT)/timestamp_contract
	$(OUT)/timestamp_lifetime
	$(OUT)/texture_contract
	$(OUT)/descriptor_contract
	$(OUT)/pipeline_sharing
	$(OUT)/descriptor_reuse
	$(OUT)/command_spares
	$(OUT)/waiting_writes
	$(OUT)/descriptor_reuse_amd
	$(OUT)/descriptor_reuse_candidate
	$(OUT)/indirect_lifetime_amd
	$(OUT)/timestamp_lifetime_amd
	printf '#include "include/doe_vk.h"\n#include "include/doe_vk_texture.h"\n#include "include/doe_vk_bindings.h"\n#include "include/doe_vk_render.h"\n#include "include/doe_vk_queries.h"\n#include "include/doe_vk_timestamp.h"\n#include "include/doe_vk_indirect.h"\n#include "include/doe_vk_surface.h"\n' | $(CXX) -std=c++17 -Wall -Wextra -Werror -Wpedantic -I. -x c++ -c -o $(OUT)/header-cxx.o -
surface-probe: $(OUT)/surface_probe
	$(OUT)/surface_probe $(NATIVE_ARGS)
probe: $(OUT)/probe
	$(OUT)/probe $(PROBE_ARGS)
native: $(OUT)/native_compute
	test -n "$(SPIRV)"
	$(OUT)/native_compute $(SPIRV) $(NATIVE_ARGS)
native-queries: $(OUT)/native_queries
	$(OUT)/native_queries $(NATIVE_ARGS)
native-render: $(OUT)/native_render
	test -n "$(VERTEX_SPIRV)" && test -n "$(FRAGMENT_SPIRV)"
	$(OUT)/native_render $(VERTEX_SPIRV) $(FRAGMENT_SPIRV) $(NATIVE_ARGS)
native-storage: $(OUT)/native_storage
	test -n "$(SPIRV)"
	$(OUT)/native_storage $(SPIRV) $(NATIVE_ARGS)
native-descriptors: $(OUT)/native_descriptors
	test -n "$(SPIRV)"
	$(OUT)/native_descriptors $(SPIRV) $(NATIVE_ARGS)
native-texture: $(OUT)/native_texture
	$(OUT)/native_texture $(NATIVE_ARGS)
sanitize: | $(OUT)
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/surface_contract.c -ldl -o $(OUT)/surface_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/surface_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/surface_features.c -ldl -o $(OUT)/surface_features-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/surface_features-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/indexed_contract.c -ldl -o $(OUT)/indexed_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/indexed_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/depth_copy_contract.c -ldl -o $(OUT)/depth_copy_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/depth_copy_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/indirect_contract.c -ldl -o $(OUT)/indirect_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/indirect_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/indirect_lifetime.c -ldl -o $(OUT)/indirect_lifetime-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/indirect_lifetime-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/depth_pipeline_contract.c -ldl -o $(OUT)/depth_pipeline_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/depth_pipeline_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/image_format_contract.c -ldl -o $(OUT)/image_format_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/image_format_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/depth_contract.c -ldl -o $(OUT)/depth_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/depth_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/attachment_subresources_contract.c -ldl -o $(OUT)/attachment_subresources_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/attachment_subresources_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/pass_contract.c -ldl -o $(OUT)/pass_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/pass_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/timestamp_lifetime.c -ldl -o $(OUT)/timestamp_lifetime-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/timestamp_lifetime-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/timestamp_contract.c -ldl -o $(OUT)/timestamp_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/timestamp_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/query_contract.c -ldl -o $(OUT)/query_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/query_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/render_contract.c -ldl -o $(OUT)/render_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/render_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/loader_contract.c -ldl -o $(OUT)/loader_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/loader_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/ownership.c -ldl -o $(OUT)/ownership-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/ownership-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/texture_contract.c -ldl -o $(OUT)/texture_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/texture_contract-sanitize
	$(CC) $(STRICT) -O1 -g -fsanitize=address,undefined $(SOURCES) tests/descriptor_contract.c -ldl -o $(OUT)/descriptor_contract-sanitize
	ASAN_OPTIONS=detect_leaks=0 $(OUT)/descriptor_contract-sanitize
clean:
	rm -f $(OUT)/adapter_identity $(OUT)/adapter_identity-sanitize
	rm -f $(OUT)/indexed_contract $(OUT)/indexed_contract-sanitize $(OUT)/depth_copy_contract $(OUT)/depth_copy_contract-sanitize $(OUT)/block_copy_contract $(OUT)/surface_contract $(OUT)/surface_contract-sanitize $(OUT)/surface_features $(OUT)/surface_features-sanitize $(OUT)/surface_probe $(OUT)/indirect_contract $(OUT)/indirect_lifetime $(OUT)/indirect_contract-sanitize $(OUT)/indirect_lifetime-sanitize $(OUT)/depth_pipeline_contract $(OUT)/depth_pipeline_contract-sanitize $(OUT)/image_format_contract $(OUT)/image_format_contract-sanitize $(OBJECTS) $(OUT)/libdoe_vk.a $(OUT)/ownership $(OUT)/pipeline_sharing $(OUT)/descriptor_reuse $(OUT)/descriptor_reuse_amd $(OUT)/descriptor_reuse_candidate $(OUT)/indirect_lifetime_amd $(OUT)/timestamp_lifetime_amd $(OUT)/command_spares $(OUT)/waiting_writes $(OUT)/native_compute $(OUT)/probe $(OUT)/native_texture $(OUT)/native_descriptors $(OUT)/native_storage $(OUT)/native_render $(OUT)/texture_contract $(OUT)/descriptor_contract $(OUT)/descriptor_contract-sanitize $(OUT)/texture_contract-sanitize $(OUT)/ownership-sanitize $(OUT)/header-cxx.o $(OUT)/loader_contract $(OUT)/loader_contract-sanitize $(OUT)/render_contract $(OUT)/render_contract-sanitize $(OUT)/query_contract $(OUT)/query_contract-sanitize $(OUT)/native_queries $(OUT)/timestamp_contract $(OUT)/timestamp_contract-sanitize $(OUT)/timestamp_lifetime $(OUT)/timestamp_lifetime-sanitize $(OUT)/native_timestamp $(OUT)/pass_contract $(OUT)/pass_contract-sanitize $(OUT)/native_matrix $(OUT)/feature_contract $(OUT)/native_features $(OUT)/depth_contract $(OUT)/attachment_subresources_contract $(OUT)/depth_contract-sanitize $(OUT)/attachment_subresources_contract-sanitize

# Compiler/shader dependencies belong only to this optional integration test.
SHADER_ROOT ?= $(REPO)/runtime/c/shader
COMPILER_ROOT ?= $(REPO)/runtime/c/compiler
SHADER_LIBRARY ?= $(SHADER_ROOT)/build/libdoe_shader.a
COMPILER_LIBRARY ?= $(COMPILER_ROOT)/build/libdoe_compiler.so
$(OUT)/native_timestamp: tests/native_timestamp.c $(OUT)/libdoe_vk.a $(SHADER_LIBRARY) $(COMPILER_LIBRARY)
	$(CC) $(STRICT) $(CFLAGS) -I$(SHADER_ROOT)/include -I$(COMPILER_ROOT)/include $< $(OUT)/libdoe_vk.a $(SHADER_LIBRARY) $(COMPILER_LIBRARY) -Wl,-rpath,$(abspath $(dir $(COMPILER_LIBRARY))) -ldl -o $@
.PHONY: native-timestamp
native-timestamp: $(OUT)/native_timestamp
	$(OUT)/native_timestamp $(NATIVE_ARGS)

# Direct ABI8 matrix reflection is not projected through the older shader ABI.
$(OUT)/native_matrix: tests/native_matrix.c $(OUT)/libdoe_vk.a $(COMPILER_LIBRARY)
	$(CC) $(STRICT) $(CFLAGS) -Iinclude -I$(COMPILER_ROOT)/include $< $(OUT)/libdoe_vk.a $(COMPILER_LIBRARY) -Wl,-rpath,$(abspath $(dir $(COMPILER_LIBRARY))) -ldl -o $@
.PHONY: native-matrix
native-matrix: $(OUT)/native_matrix
	$(OUT)/native_matrix tests/matrix_tail.wgsl $(NATIVE_ARGS)

$(OUT)/timeline_contract: tests/timeline_contract.c $(OUT)/libdoe_vk.a
	$(CC) $(CFLAGS) $(STRICT) $< $(OUT)/libdoe_vk.a -ldl -o $@
.PHONY: check-timeline
check-timeline: $(OUT)/timeline_contract
	$(OUT)/timeline_contract
check: check-timeline

$(OUT)/driver_cache_contract: tests/driver_cache_contract.c $(OUT)/libdoe_vk.a
	$(CC) $(CFLAGS) $(STRICT) $< $(OUT)/libdoe_vk.a -ldl -o $@
.PHONY: check-driver-cache
check-driver-cache: $(OUT)/driver_cache_contract
	$(OUT)/driver_cache_contract
check: check-driver-cache

$(OUT)/immediate_contract: tests/immediate_contract.c $(OUT)/libdoe_vk.a
	$(CC) $(CFLAGS) $(STRICT) $< $(OUT)/libdoe_vk.a -ldl -o $@
.PHONY: check-immediates
check-immediates: $(OUT)/immediate_contract
	$(OUT)/immediate_contract
check: check-immediates

$(OUT)/memory_slices: tests/memory_slices.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
.PHONY: check-memory-slices
check-memory-slices: $(OUT)/memory_slices
	$(OUT)/memory_slices
check: check-memory-slices

$(OUT)/native_memory_slices: tests/native_memory_slices.c $(OUT)/libdoe_vk.a $(HEADERS) | $(OUT)
	$(CC) $(STRICT) $(CFLAGS) $< $(OUT)/libdoe_vk.a -ldl -o $@
.PHONY: native-memory-slices
native-memory-slices: $(OUT)/native_memory_slices
	@test -n "$(SOFTWARE_VULKAN_ICD)" && test -f "$(SOFTWARE_VULKAN_ICD)" || { echo "set SOFTWARE_VULKAN_ICD to an explicit CPU ICD manifest" >&2; exit 2; }
	VK_ICD_FILENAMES="$(abspath $(SOFTWARE_VULKAN_ICD))" $(OUT)/native_memory_slices --allow-software
