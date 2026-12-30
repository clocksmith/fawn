CC = gcc
CXX = g++
include $(dir $(lastword $(MAKEFILE_LIST)))../build-root.mk
BUILD ?= $(DOE_C_TMP)/native
include platform.mk
NATIVE_LIBRARY ?= $(BUILD)/$(NATIVE_LIBRARY_BASENAME)
COMPILER_LIBRARY ?= $(BUILD)/libdoe_compiler.$(SHARED_SUFFIX)
SANITIZE ?=
# Tests keep their shaders out of the user's folder.
export DOE_SHADER_CACHE_DIR ?= $(abspath $(BUILD))/shaders
# One owner list drives source and include discovery.
include sources.mk
OWNER_DIRS = $(NATIVE_OWNER_DIRS)
# The compute-program contract is the package schema's value, never a copied number.
PROGRAM_SCHEMA ?= ../../../config/compute-program.schema.json
PROGRAM_CONTRACT := $(shell python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["$$defs"]["nativeContractVersion"]["const"])' $(PROGRAM_SCHEMA) 2>/dev/null)
ifeq ($(PROGRAM_CONTRACT),)
$(error cannot read nativeContractVersion from $(PROGRAM_SCHEMA))
endif
VK_PROFILE_ADD ?= 0u
VK_PROFILE_CLEAR ?= 0u
CPPFLAGS += -D_POSIX_C_SOURCE=200809L -DWGPU_SHARED_LIBRARY -DWGPU_IMPLEMENTATION \
 -DDOE_COMPUTE_PROGRAM_CONTRACT=$(PROGRAM_CONTRACT)u \
 -DDOE_NATIVE_VK_PROFILE_ADD=$(VK_PROFILE_ADD) -DDOE_NATIVE_VK_PROFILE_CLEAR=$(VK_PROFILE_CLEAR) -Iinclude \
 -I../../vendor/webgpu-headers -I../compiler/include $(addprefix -I,$(addsuffix /include,$(OWNER_DIRS)))
CFLAGS ?= -O2 -g
CFLAGS += -std=c11 -Wall -Wextra -Wpedantic -Wconversion -Werror -fPIC -pthread $(SANITIZE)
# Debug records name the source tree relatively so the build directory does not
# change the library bytes.
CFLAGS += -ffile-prefix-map=$(CURDIR)=.
SOURCES = $(wildcard src/*.c) $(foreach owner,$(OWNER_DIRS),$(wildcard $(owner)/src/*.c))
OBJECTS = $(patsubst src/%.c,$(BUILD)/native/%.o,$(filter src/%,$(SOURCES))) \
 $(patsubst ../%.c,$(BUILD)/owners/%.o,$(filter ../%,$(SOURCES)))
# Standalone test executables compile several source files in one compiler call.
HEADERS = ../backends/d3d12/include/doe_d3d12_formats.inc sources.mk $(wildcard src/*.h include/*.h ../compiler/include/*.h ../common/include/*.h ../backends/d3d12/include/*.h) $(PROGRAM_SCHEMA) \
 $(foreach owner,$(OWNER_DIRS),$(wildcard $(owner)/include/*.h $(owner)/src/*.h)) \
 ../../vendor/webgpu-headers/webgpu.h
COMPILER_RUNPATH ?= $(abspath $(dir $(COMPILER_LIBRARY)))
COMPILER_LINK = -L$(abspath $(dir $(COMPILER_LIBRARY))) $(COMPILER_NAME_LINK) '-Wl,-rpath,$(COMPILER_RUNPATH)'
.PHONY: all check check-build-dependencies check-empty-module clean
all: $(NATIVE_LIBRARY)
-include $(OBJECTS:.o=.d)
NATIVE_FLAGS = '$(CC)' '$(CPPFLAGS)' '$(CFLAGS)'
FLAGS_CHANGED := $(shell printf '%s\n' $(NATIVE_FLAGS) | cmp -s - "$(BUILD)/native.flags" || printf flags-changed)
.PHONY: flags-changed
$(BUILD)/native.flags: $(FLAGS_CHANGED) | $(BUILD)
	@printf '%s\n' $(NATIVE_FLAGS) > "$@.$$$$.tmp" && mv "$@.$$$$.tmp" "$@"
SHADER_IDENTITY_SOURCES = src/shader_cache_identity.c $(wildcard src/shader_image_*.c)
SHADER_IDENTITY_HEADERS = src/shader_image.h src/shader_cache_identity.h ../common/include/doe_sha256.h
$(BUILD)/shader-cache: tests/shader_cache.c tests/disk_write_now.h src/disk_writer.h src/shader_cache.c src/shader_disk_cache.c $(SHADER_IDENTITY_SOURCES) $(SHADER_IDENTITY_HEADERS) src/shader_cache.h src/shader_disk_cache.h ../backends/vulkan/src/cache_file.c $(wildcard ../shader/src/*.c ../shader/src/*.h) ../shader/include/doe_shader.h $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/shader_cache.c src/shader_cache.c src/shader_disk_cache.c $(SHADER_IDENTITY_SOURCES) ../backends/vulkan/src/cache_file.c $(wildcard ../shader/src/*.c) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
$(BUILD)/shader-image-reuse: tests/shader_image_reuse.c $(SHADER_IDENTITY_SOURCES) $(SHADER_IDENTITY_HEADERS) $(wildcard ../shader/src/*.c ../shader/src/*.h) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/shader_image_reuse.c $(wildcard ../shader/src/*.c) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
.PHONY: check-shader-image-reuse
check-shader-image-reuse: $(BUILD)/shader-image-reuse
	$(BUILD)/shader-image-reuse
check: check-shader-image-reuse
$(BUILD)/shader-image-memory: tests/shader_image_memory.c $(SHADER_IDENTITY_SOURCES) $(SHADER_IDENTITY_HEADERS) $(wildcard ../shader/src/*.c ../shader/src/*.h) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/shader_image_memory.c $(wildcard ../shader/src/*.c) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
.PHONY: check-shader-image-memory
check-shader-image-memory: $(BUILD)/shader-image-memory
	$(BUILD)/shader-image-memory
check: check-shader-image-memory
.PHONY: check-shader-cache
check-shader-cache: $(BUILD)/shader-cache
	@directory=$$(mktemp -d); trap 'rm -f "$$directory"/*.bin; rmdir "$$directory"' 0; DOE_SHADER_CACHE_DIR="$$directory" $(BUILD)/shader-cache
check: check-shader-cache
.PHONY: check-shader-cache-reload
check-shader-cache-reload: $(BUILD)/shader-cache
	@directory=$$(mktemp -d); trap 'rm -f "$$directory"/*.bin; rmdir "$$directory"' 0; \
	DOE_SHADER_CACHE_DIR="$$directory" $(BUILD)/shader-cache warm && DOE_SHADER_CACHE_DIR="$$directory" $(BUILD)/shader-cache reload
$(BUILD)/shader-cache-changed-image: tests/shader_cache.c tests/disk_write_now.h src/disk_writer.h src/shader_cache.c src/shader_disk_cache.c $(SHADER_IDENTITY_SOURCES) $(SHADER_IDENTITY_HEADERS) $(wildcard ../shader/src/*.c ../shader/src/*.h ../shader/include/*.h) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -DDOE_CACHE_IDENTITY_VARIANT=1 tests/shader_cache.c src/shader_cache.c src/shader_disk_cache.c $(SHADER_IDENTITY_SOURCES) ../backends/vulkan/src/cache_file.c $(wildcard ../shader/src/*.c) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
SHADER_DISK_LIMIT_SOURCES = tests/shader_disk_limit.c src/shader_disk_limit.c src/shader_disk_cache.c src/disk_entry.c src/jobs.c src/provider_pin.c ../backends/vulkan/src/cache_file.c ../backends/vulkan/src/cache_trim.c $(wildcard ../shader/src/*.c)
$(BUILD)/shader-disk-limit: $(SHADER_DISK_LIMIT_SOURCES) tests/disk_write_now.h src/disk_writer.h src/jobs.h src/shader_disk_cache.h src/disk_entry.h src/provider_pin.h ../backends/vulkan/src/cache_file.h ../backends/vulkan/src/cache_trim.h $(wildcard ../shader/src/*.h ../shader/include/*.h) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $(SHADER_DISK_LIMIT_SOURCES) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
# No adapter: only files in a folder of its own.
.PHONY: check-shader-disk-limit
check-shader-disk-limit: $(BUILD)/shader-disk-limit
	@directory=$$(mktemp -d); trap 'rm -f "$$directory"/*.bin; rmdir "$$directory"' 0; DOE_SHADER_CACHE_DIR="$$directory" $(BUILD)/shader-disk-limit
check: check-shader-disk-limit
DISK_WRITER_SOURCES = tests/disk_writer.c src/disk_writer.c src/jobs.c src/provider_pin.c ../backends/vulkan/src/cache_file.c
$(BUILD)/disk-writer: $(DISK_WRITER_SOURCES) src/disk_writer.h src/jobs.h src/provider_pin.h src/shader_disk_cache.h ../backends/vulkan/src/cache_file.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $(DISK_WRITER_SOURCES) $(PLATFORM_LIBS) -o $@
.PHONY: check-disk-writer
check-disk-writer: $(BUILD)/disk-writer
	DOE_SHADER_CACHE_DIR="$$(mktemp -d $(BUILD)/disk-writer-entries.XXXXXX)" $(BUILD)/disk-writer
check: check-disk-writer
ifeq ($(SHARED_PLATFORM),Darwin)
.PHONY: check-shader-cache-macho
check-shader-cache-macho: $(BUILD)/shader-cache $(BUILD)/shader-cache-changed-image
	python3 tests/mac_shader_cache_identity.py --binary "$(BUILD)/shader-cache" --changed-binary "$(BUILD)/shader-cache-changed-image"
check: check-shader-cache-macho
endif
ifeq ($(SHARED_PLATFORM),Linux)
$(BUILD)/shader-cache-no-build-id: tests/shader_cache.c tests/disk_write_now.h src/disk_writer.h src/shader_cache.c src/shader_disk_cache.c $(SHADER_IDENTITY_SOURCES) $(SHADER_IDENTITY_HEADERS) $(wildcard ../shader/src/*.c ../shader/src/*.h ../shader/include/*.h) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/shader_cache.c src/shader_cache.c src/shader_disk_cache.c $(SHADER_IDENTITY_SOURCES) ../backends/vulkan/src/cache_file.c $(wildcard ../shader/src/*.c) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--build-id=none -o $@
.PHONY: check-shader-cache-no-build-id
check-shader-cache-no-build-id: $(BUILD)/shader-cache-no-build-id
	$(BUILD)/shader-cache-no-build-id identity-absent
.PHONY: check-shader-cache-image-change
check-shader-cache-image-change: $(BUILD)/shader-cache $(BUILD)/shader-cache-changed-image
	@directory=$$(mktemp -d); trap 'rm -f "$$directory"/*.bin; rmdir "$$directory"' 0; \
	DOE_SHADER_CACHE_DIR="$$directory" $(BUILD)/shader-cache warm && DOE_SHADER_CACHE_DIR="$$directory" $(BUILD)/shader-cache-changed-image reload-miss
check: check-shader-cache-reload check-shader-cache-no-build-id check-shader-cache-image-change
endif
# The receipt writer alone: no adapter, so it runs on every host.
$(BUILD)/runtime-receipt: tests/runtime_receipt.c src/runtime_receipt.c src/runtime_receipt.h src/append_file.c src/append_file.h ../../vendor/webgpu-headers/webgpu.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/runtime_receipt.c src/runtime_receipt.c src/append_file.c -o $@
.PHONY: check-runtime-receipt
check-runtime-receipt: $(BUILD)/runtime-receipt
	@directory=$$(mktemp -d); trap 'rm -f "$$directory"/*.jsonl; rmdir "$$directory"' 0; $(BUILD)/runtime-receipt "$$directory"
check check-portable: check-runtime-receipt
# Deferred blob publisher lifetime controls: no adapter or GPU, runs on every host.
$(BUILD)/pipeline-blob-lifetime: tests/pipeline_blob_lifetime.c src/pipeline_blob_publisher.c src/pipeline_blob_publisher.h src/internal.h include/doe_native_pipeline_cache.h ../backends/vulkan/include/doe_vk_cache.h ../backends/d3d12/include/doe_d3d12_cache.h ../platform/include/doe_platform.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -Isrc tests/pipeline_blob_lifetime.c src/pipeline_blob_publisher.c -o $@
.PHONY: check-pipeline-blob-lifetime
check-pipeline-blob-lifetime: $(BUILD)/pipeline-blob-lifetime
	$(BUILD)/pipeline-blob-lifetime
check check-portable: check-pipeline-blob-lifetime
.PHONY: native-library-name
native-library-name:
	@printf '%s\n' '$(notdir $(NATIVE_LIBRARY))'
$(BUILD):
	mkdir -p $@
.PHONY: compiler-shared
compiler-shared:
$(BUILD)/libdoe_compiler.$(SHARED_SUFFIX): compiler-shared | $(BUILD)
	$(MAKE) -C ../compiler shared SHARED_LIBRARY="$(abspath $@)" \
	  SHARED_PLATFORM="$(SHARED_PLATFORM)" TMPDIR="$(abspath $(BUILD))/tmp" EXTRA_CFLAGS="$(SANITIZE)"
$(BUILD)/native/%.o: src/%.c sources.mk Makefile platform.mk $(BUILD)/native.flags $(FLAGS_CHANGED)
	mkdir -p $(@D)
	$(CC) $(CPPFLAGS) $(CFLAGS) -MMD -MP -fvisibility=hidden -c $< -o $@
$(BUILD)/owners/%.o: ../%.c sources.mk Makefile platform.mk $(BUILD)/native.flags $(FLAGS_CHANGED)
	mkdir -p $(@D)
	$(CC) $(CPPFLAGS) $(CFLAGS) -MMD -MP -fvisibility=hidden -c $< -o $@
$(NATIVE_LIBRARY): $(OBJECTS) $(COMPILER_LIBRARY) $(NATIVE_EXPORTS) | $(BUILD)
	$(CC) $(CFLAGS) $(NATIVE_SHARED_FLAGS) $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
$(BUILD)/native.exports: EXPORTED_SYMBOLS.txt EXTENSION_SYMBOLS.txt LEGACY_SYMBOLS.txt SHARED_MEMORY_SYMBOLS.txt | $(BUILD)
	cat $^ | sed 's/^/_/' > $@.tmp
	mv $@.tmp $@
$(BUILD)/backend-selection: tests/backend_selection.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/metal-bridge: tests/metal_bridge.c tests/metal_early_compile_off.h tests/metal_async_diagnostics.h tests/metal_async_driver.h tests/metal_import_cases.h tests/metal_external_cases.h tests/metal_copy_cases.h tests/metal_view_cases.h tests/metal_f16_cases.h tests/sampling_pair_cases.h tests/pipeline_cache_cases.h tests/shader_fixture.h tests/metal_storage_cases.h tests/metal_draw_cases.h tests/metal_depth_cases.h tests/metal_indirect_cases.h tests/metal_vertex_cases.h tests/metal_vertex_span_cases.h tests/metal_graphics_cases.h tests/mixed_resource_cases.h tests/metal_mixed_host.h tests/consumer.h tests/lost_device.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/metal_bridge.c ../backends/metal/tests/mock_native.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=doe_mtl_context_create -Wl,--wrap=native_metal_meet_compiler -Wl,--wrap=doe_mtl_context_device -Wl,--wrap=doe_mtl_commands_create \
	  -Wl,--wrap=doe_mtl_commands_wait -Wl,--wrap=doe_mtl_buffer_create \
	  -Wl,--wrap=doe_vk_texture_format_caps -o $@
# Instrument allocation only in the real immutable-cache owner, on every host.
$(BUILD)/metal-render-bindings-owner.o: src/metal_render_bindings.c $(HEADERS) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -Dcalloc=metal_test_calloc -Drealloc=metal_test_realloc -c $< -o $@
$(BUILD)/metal-render-bindings: tests/metal_render_bindings.c $(BUILD)/metal-render-bindings-owner.o $(filter-out $(BUILD)/native/metal_render_bindings.o,$(OBJECTS)) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(BUILD)/metal-render-bindings-owner.o $(filter-out $(BUILD)/native/metal_render_bindings.o,$(OBJECTS)) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
.PHONY: check-metal-render-bindings
check-metal-render-bindings: $(BUILD)/metal-render-bindings
	$(BUILD)/metal-render-bindings
check: check-metal-render-bindings
# Exercise the real Metal Shared allocation/range path; inject only public submit/error delivery.
$(BUILD)/metal-texture-write-owner.o: src/metal_texture_write.c $(HEADERS) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -Dnative_error=metal_staging_error -DwgpuQueueSubmit=metal_staging_submit -c $< -o $@
$(BUILD)/metal-texture-staging: tests/metal_texture_staging.c ../backends/metal/tests/mock_native.c ../backends/metal/tests/mock_native.h $(BUILD)/metal-texture-write-owner.o $(filter-out $(BUILD)/native/metal_texture_write.o,$(OBJECTS)) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< ../backends/metal/tests/mock_native.c $(BUILD)/metal-texture-write-owner.o $(filter-out $(BUILD)/native/metal_texture_write.o,$(OBJECTS)) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
.PHONY: check-metal-texture-staging
check-metal-texture-staging: $(BUILD)/metal-texture-staging
	$(BUILD)/metal-texture-staging
check: check-metal-texture-staging
# Host-only admission control; staging allocation is injected, no GPU is opened.
$(BUILD)/queue-texture-admission: tests/queue_texture_admission.c ../resources/tests/fixture.h $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/queue_texture_admission.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=native_device_create_buffer -Wl,--wrap=native_error -Wl,--wrap=wgpuQueueSubmit -o $@
.PHONY: check-queue-texture-admission
check-queue-texture-admission: $(BUILD)/queue-texture-admission
	$(BUILD)/queue-texture-admission
check: check-queue-texture-admission
$(BUILD)/occlusion: tests/occlusion.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-occlusion
check-occlusion: $(BUILD)/occlusion
	$(BUILD)/occlusion
$(BUILD)/workgroups: tests/workgroups.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-workgroups
check-workgroups: $(BUILD)/workgroups
	$(BUILD)/workgroups
$(BUILD)/draw-budget: tests/draw_budget.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/indirect-render: tests/indirect_render.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/indexed-render: tests/indexed_render.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/depth-copies: tests/depth_copies.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/depth-sampling: tests/depth_sampling.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/readonly-depth-sampling: tests/readonly_depth_sampling.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/same-texture: tests/same_texture.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/cube-array: tests/cube_array.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lm -o $@
$(BUILD)/texture-offsets: tests/texture_offsets.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lm -o $@
$(BUILD)/subgroup-masks: tests/subgroup_masks.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lm -o $@
$(BUILD)/subgroup-size: tests/subgroup_size.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lm -o $@
$(BUILD)/sample-position: tests/sample_position.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lm -o $@
$(BUILD)/endless-loops: tests/endless_loops.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lm -o $@
$(BUILD)/view-formats: tests/view_formats.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lm -o $@
$(BUILD)/point-list: tests/point_list.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/color-discard: tests/color_discard.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/msaa-sampling: tests/msaa_sampling.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/format-features: tests/format_features.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/draw-features: tests/draw_features.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/copy-layouts: tests/copy_layouts.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/bc-compression: tests/bc_compression.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/component-swizzle: tests/component_swizzle.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/vulkan-creation-errors: tests/vulkan_creation_errors.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=doe_vk_render_pipeline_create_with_vertex_source,--wrap=doe_vk_occlusion_pool_create,--wrap=doe_vk_query_pool_create -o $@
$(BUILD)/compilation-diagnostics: tests/compilation_diagnostics.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=calloc -o $@
$(BUILD)/shader-spans: tests/shader_spans.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/switch-control: tests/switch_control.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/mapping-timing: tests/mapping_timing.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/encoder-errors: tests/encoder_errors.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/core-formats: tests/core_formats.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/indirect-compute: tests/indirect_compute.c tests/consumer.h tests/lost_device.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/indirect_compute.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=doe_vk_dispatch_validator_create -o $@
$(BUILD)/compute: tests/compute.c tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/atomics: tests/atomics.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/debug: tests/debug.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/msaa: tests/msaa.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/depth: tests/depth.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/demote: tests/demote.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/demote.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=doe_vk_context_create -o $@
$(BUILD)/graphics-admission: tests/graphics_admission.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/render-binding-minimums: tests/render_binding_minimums.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/half-interfaces: tests/half_interfaces.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/half-blocks: tests/half_blocks.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/graphics: tests/graphics.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/textures: tests/textures.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/admission: tests/admission.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/failures: tests/failures.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/failures.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=doe_vk_buffer_create -Wl,--wrap=doe_vk_pipeline_create_blob -Wl,--wrap=doe_vk_render_pipeline_create_with_vertex_source -Wl,--wrap=doe_vk_timestamp_normalizer_create -o $@
$(BUILD)/timestamps: tests/timestamps.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/timestamps.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
$(BUILD)/recovery: tests/recovery.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/recovery.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=doe_vk_commands_submit -Wl,--wrap=doe_vk_commands_poll -Wl,--wrap=doe_vk_commands_recover -Wl,--wrap=doe_vk_commands_release -Wl,--wrap=doe_vk_commands_wait -o $@
# A real loader control: code admission and dlclose lifetime, without a GPU.
ifeq ($(SHARED_PLATFORM),Darwin)
PIN_FIXTURE_FLAGS = -dynamiclib -Wl,-undefined,error
else
PIN_FIXTURE_FLAGS = -shared -Wl,-z,defs
endif
$(BUILD)/provider-pin-fixture.$(SHARED_SUFFIX): tests/provider_pin_fixture.c tests/provider_pin_fixture.h src/provider_pin.c src/provider_pin.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -fvisibility=hidden $(PIN_FIXTURE_FLAGS) tests/provider_pin_fixture.c src/provider_pin.c $(PLATFORM_LIBS) -o $@
$(BUILD)/provider-pin: tests/provider_pin.c tests/provider_pin_fixture.h src/provider_pin.c src/provider_pin.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/provider_pin.c src/provider_pin.c $(PLATFORM_LIBS) -o $@
.PHONY: check-provider-pin
check-provider-pin: $(BUILD)/provider-pin $(BUILD)/provider-pin-fixture.$(SHARED_SUFFIX)
	$(BUILD)/provider-pin $(abspath $(BUILD)/provider-pin-fixture.$(SHARED_SUFFIX))
$(BUILD)/backend-failure: tests/backend_failure.c ../backends/metal/tests/mock_native.c ../backends/metal/tests/mock_native.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/backend_failure.c ../backends/metal/tests/mock_native.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
$(BUILD)/vulkan-identity: tests/vulkan_identity.c ../backends/vulkan/tests/adapter_identity_fixture.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/vulkan_identity.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=doe_vk_context_create -Wl,--wrap=doe_vk_context_release -o $@
$(BUILD)/barrier-coverage: tests/barrier_coverage.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/barrier_coverage.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
$(BUILD)/async-submit: tests/async_submit.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/async_submit.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=native_buffer_close \
	  -Wl,--wrap=doe_vk_commands_submit -Wl,--wrap=doe_vk_commands_wait -Wl,--wrap=doe_vk_commands_poll -Wl,--wrap=doe_vk_commands_recover -Wl,--wrap=doe_vk_commands_release \
	  -Wl,--wrap=doe_vk_commands_block -o $@
$(BUILD)/queue-bundle: tests/queue_bundle.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/queue_bundle.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=native_buffer_close \
	  -Wl,--wrap=doe_vk_commands_poll -Wl,--wrap=doe_vk_commands_block -Wl,--wrap=doe_vk_commands_copy \
	  -Wl,--wrap=malloc -Wl,--wrap=calloc -Wl,--wrap=realloc -o $@
$(BUILD)/device-refusal: tests/device_refusal.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/device_refusal.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=native_command_submit -Wl,--wrap=native_command_create -o $@
$(BUILD)/exit-wait: tests/exit_wait.c tests/consumer.h tests/adapter_class.h include/doe_native_exit.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/exit_wait.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=doe_vk_commands_poll -Wl,--wrap=native_backend_close -o $@
$(BUILD)/queue-sync-info: tests/queue_sync_info.c tests/consumer.h tests/adapter_class.h include/doe_native_queue.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/queue_sync_info.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=doe_vk_commands_poll -o $@
$(BUILD)/fault-sweep: tests/fault_sweep.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/fault_sweep.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=malloc -Wl,--wrap=calloc -o $@
$(BUILD)/pending-progress: tests/pending_progress.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/pending_progress.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=pthread_create -Wl,--wrap=native_backend_close -Wl,--wrap=native_buffer_close \
	  -Wl,--wrap=doe_vk_commands_submit -Wl,--wrap=doe_vk_commands_poll -Wl,--wrap=doe_vk_commands_recover -Wl,--wrap=doe_vk_commands_release \
	  -Wl,--wrap=calloc -Wl,--wrap=free -Wl,--wrap=doe_vk_commands_create -Wl,--wrap=doe_vk_commands_block \
	  -Wl,--wrap=native_async_publish_ready -Wl,--wrap=pthread_cond_timedwait -o $@
$(BUILD)/encoder-finish-oom: tests/encoder_finish_oom.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=malloc -o $@
$(BUILD)/map-oom: tests/map_oom.c tests/consumer.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=native_buffer_host_writable -Wl,--wrap=malloc -Wl,--wrap=native_async_take_ready -Wl,--wrap=native_buffer_close -Wl,--wrap=native_backend_close -o $@
$(BUILD)/command-resources: tests/command_resources.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/binding-aliases: tests/binding_aliases.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/program-prepare: tests/program_prepare.c tests/consumer.h tests/lost_device.h tests/adapter_class.h include/doe_native_programs.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=doe_vk_commands_create_reusable -Wl,--wrap=doe_vk_commands_dispatch_resources -Wl,--wrap=doe_vk_commands_seal \
	  -Wl,--wrap=doe_vk_commands_submit -Wl,--wrap=doe_vk_commands_poll -Wl,--wrap=doe_vk_commands_recover \
	  -Wl,--wrap=doe_vk_commands_release -Wl,--wrap=native_backend_close -Wl,--wrap=calloc -o $@
$(BUILD)/vertex-formats: tests/vertex_formats.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/compute-programs: tests/compute_programs.c tests/consumer.h tests/adapter_class.h include/doe_native_programs.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/fused-commands: tests/fused_commands.c tests/consumer.h tests/adapter_class.h include/doe_native_commands.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/lost-objects: tests/lost_objects.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/concurrency: tests/concurrency.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/shader-check: tests/shader_check.c include/doe_native_shader_check.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/adapter-info: tests/adapter_info.c src/gpu_architecture.c src/gpu_architecture.h tests/consumer.h tests/adapter_class.h include/doe_native_adapter.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/shader-reflection: tests/shader_reflection.c tests/consumer.h tests/adapter_class.h include/doe_native_reflection.h include/doe_native_shader_check.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/uniform-standard: tests/uniform_standard.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/wgsl-language-features: tests/wgsl_language_features.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/texture-binding-view-dimension: tests/texture_binding_view_dimension.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/mrt: tests/mrt.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/large-write: tests/large_write.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/zero-reuse: tests/zero_reuse.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/dispatch-chain: tests/dispatch_chain.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/draw-repeat: tests/draw_repeat.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/write-order: tests/write_order.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/copy-order: tests/copy_order.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/small-submissions: tests/small_submissions.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/pipelines-at-once: tests/pipelines_at_once.c tests/consumer.h tests/adapter_class.h include/doe_native_exit.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/render-pipelines-at-once: tests/render_pipelines_at_once.c tests/consumer.h tests/adapter_class.h include/doe_native_exit.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/slice-render: tests/slice_render.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/large-storage-binding: tests/large_storage_binding.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/stage-buffer-budget: tests/stage_buffer_budget.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/limits: tests/limits.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
# GPU-state snapshot consumers (software Vulkan by default): one leak canary
# per write path, and the tracked-restore byte ledgers against the D3 copy.
SNAPSHOT_TEST_HEADERS = tests/snapshot_fixture.h tests/snapshot_scratch.h tests/consumer.h tests/adapter_class.h include/doe_native_snapshot.h
$(BUILD)/snapshot-canary: tests/snapshot_canary.c $(SNAPSHOT_TEST_HEADERS) $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/snapshot-ledger: tests/snapshot_ledger.c $(SNAPSHOT_TEST_HEADERS) $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-snapshot
check-snapshot: $(BUILD)/snapshot-canary $(BUILD)/snapshot-ledger
	$(BUILD)/snapshot-canary
	$(BUILD)/snapshot-ledger
check: check-snapshot
$(BUILD)/whole-object-pointers: tests/whole_object_pointers.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/storage-offsets: tests/storage_offsets.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/matrix-conversion: tests/matrix_conversion.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/aspect-initialization: tests/aspect_initialization.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/float-decomposition: tests/float_decomposition.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lm -o $@
$(BUILD)/storage-textures: tests/storage_textures.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lm -o $@
$(BUILD)/anisotropy: tests/anisotropy.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/empty-shader: tests/empty_shader.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/lifecycle: tests/lifecycle.c tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/lifecycle.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
$(BUILD)/webgpu-abi: tests/webgpu_abi.c include/doe_native_webgpu_abi.h include/doe_native_webgpu_abi_measure.h include/doe_native_webgpu_abi_manifest.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-webgpu-abi
# The manifest is generated from the pinned header; a stale one would measure the wrong surface.
check-webgpu-abi: $(BUILD)/webgpu-abi
	python3 tools/gen_webgpu_abi_manifest.py --check
	$(BUILD)/webgpu-abi
$(BUILD)/procedures-cxx: tests/procedures.cpp $(NATIVE_LIBRARY)
	$(CXX) $(CPPFLAGS) -std=c++17 -Wall -Wextra -Wpedantic -Werror $(SANITIZE) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
$(BUILD)/instance-devices: tests/instance_devices.c tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-instance-devices
check-instance-devices: $(BUILD)/instance-devices $(BUILD)/procedures-cxx
	$(BUILD)/procedures-cxx
	$(BUILD)/instance-devices
ifeq ($(SHARED_PLATFORM),Linux)
check: check-instance-devices check-webgpu-abi
check: $(BUILD)/vulkan-creation-errors $(BUILD)/half-blocks $(BUILD)/compilation-diagnostics $(BUILD)/shader-spans $(BUILD)/switch-control $(BUILD)/mapping-timing $(BUILD)/encoder-finish-oom $(BUILD)/device-policy $(BUILD)/pipeline-cache $(BUILD)/draw-guard $(BUILD)/implicit-sampling $(BUILD)/d3d12-graphics check-d3d12-graphics-layout $(BUILD)/depth-comparison $(BUILD)/all-any $(BUILD)/select $(BUILD)/pipeline-overrides check-d3d12-bindings $(BUILD)/texture-bindings $(BUILD)/atomic-operations $(BUILD)/d3d12-texture-desc $(BUILD)/texture-transfers check-d3d12-indirect-layout $(BUILD)/indirect-dispatch $(BUILD)/map-oom $(BUILD)/command-resources $(BUILD)/binding-aliases $(BUILD)/mixed-resources $(BUILD)/offscreen-triangle check-provider-pin $(BUILD)/backend-failure $(BUILD)/vulkan-identity $(BUILD)/draw-budget $(BUILD)/indirect-render $(BUILD)/indexed-render $(BUILD)/depth-sampling $(BUILD)/readonly-depth-sampling $(BUILD)/same-texture $(BUILD)/cube-array $(BUILD)/texture-offsets $(BUILD)/subgroup-masks $(BUILD)/subgroup-size $(BUILD)/sample-position $(BUILD)/endless-loops $(BUILD)/view-formats $(BUILD)/point-list $(BUILD)/color-discard $(BUILD)/msaa-sampling $(BUILD)/format-features $(BUILD)/draw-features $(BUILD)/copy-layouts $(BUILD)/bc-compression $(BUILD)/component-swizzle $(BUILD)/encoder-errors $(BUILD)/core-formats $(BUILD)/indirect-compute check-build-dependencies check-host-bridge $(BUILD)/atomics $(BUILD)/debug $(BUILD)/msaa $(BUILD)/depth $(BUILD)/demote $(BUILD)/graphics-admission $(BUILD)/render-binding-minimums $(BUILD)/empty-shader $(BUILD)/graphics $(BUILD)/compute $(BUILD)/procedures-cxx $(BUILD)/lifecycle $(BUILD)/textures $(BUILD)/admission $(BUILD)/failures $(BUILD)/timestamps $(BUILD)/recovery $(BUILD)/pending-progress $(BUILD)/barrier-coverage $(BUILD)/async-submit $(BUILD)/queue-bundle $(BUILD)/exit-wait $(BUILD)/device-refusal $(BUILD)/queue-sync-info $(BUILD)/fault-sweep $(BUILD)/concurrency $(BUILD)/lost-objects $(BUILD)/depth-copies $(BUILD)/uniform-standard $(BUILD)/wgsl-language-features $(BUILD)/texture-binding-view-dimension $(BUILD)/compute-programs $(BUILD)/fused-commands $(BUILD)/shader-check $(BUILD)/shader-reflection $(BUILD)/adapter-info $(BUILD)/program-prepare $(BUILD)/vertex-formats $(BUILD)/mrt $(BUILD)/anisotropy $(BUILD)/storage-textures $(BUILD)/whole-object-pointers $(BUILD)/storage-offsets $(BUILD)/matrix-conversion $(BUILD)/aspect-initialization $(BUILD)/float-decomposition $(BUILD)/limits $(BUILD)/stage-buffer-budget $(BUILD)/large-storage-binding $(BUILD)/large-write $(BUILD)/slice-render $(BUILD)/write-order $(BUILD)/copy-order $(BUILD)/small-submissions $(BUILD)/pipelines-at-once $(BUILD)/render-pipelines-at-once $(BUILD)/zero-reuse $(BUILD)/dispatch-chain $(BUILD)/draw-repeat
	$(BUILD)/vulkan-creation-errors
	$(BUILD)/compilation-diagnostics
	$(BUILD)/shader-spans
	$(BUILD)/switch-control
	$(BUILD)/mapping-timing
	$(BUILD)/encoder-finish-oom
	$(BUILD)/map-oom
	$(BUILD)/binding-aliases
	$(BUILD)/command-resources
	$(BUILD)/draw-budget
	$(BUILD)/indirect-render
	$(BUILD)/indexed-render
	$(BUILD)/depth-copies
	$(BUILD)/depth-sampling
	$(BUILD)/readonly-depth-sampling
	$(BUILD)/same-texture
	$(BUILD)/depth-comparison
	$(BUILD)/implicit-sampling
	$(BUILD)/draw-guard
	$(BUILD)/d3d12-graphics
	$(BUILD)/cube-array
	$(BUILD)/texture-offsets
	$(BUILD)/subgroup-masks
	$(BUILD)/subgroup-size
	$(BUILD)/sample-position
	$(BUILD)/endless-loops
	$(BUILD)/view-formats
	$(BUILD)/point-list
	$(BUILD)/color-discard
	$(BUILD)/msaa-sampling
	$(BUILD)/format-features
	$(BUILD)/draw-features
	$(BUILD)/copy-layouts
	$(BUILD)/bc-compression
	$(BUILD)/component-swizzle
	$(BUILD)/pipeline-cache
	$(BUILD)/device-policy
	$(BUILD)/encoder-errors
	$(BUILD)/core-formats
	$(BUILD)/indirect-compute
	$(BUILD)/indirect-dispatch
	$(BUILD)/d3d12-texture-desc
	$(BUILD)/texture-bindings
	$(BUILD)/pipeline-overrides
	$(BUILD)/select
	$(BUILD)/all-any
	$(BUILD)/texture-transfers
	$(BUILD)/atomics
	$(BUILD)/atomic-operations ../compiler/tests/atomic_operations.wgsl
	$(BUILD)/debug
	$(BUILD)/msaa
	$(BUILD)/depth
	$(BUILD)/demote
	$(BUILD)/graphics-admission
	$(BUILD)/render-binding-minimums
	$(BUILD)/offscreen-triangle
	$(BUILD)/mixed-resources
	$(BUILD)/empty-shader
	$(BUILD)/graphics
	$(BUILD)/compute
	$(BUILD)/procedures-cxx
	$(BUILD)/lifecycle
	$(BUILD)/textures
	$(BUILD)/admission
	$(BUILD)/failures
	$(BUILD)/timestamps
	$(BUILD)/recovery
	$(BUILD)/pending-progress
	$(BUILD)/barrier-coverage
	$(BUILD)/async-submit
	$(BUILD)/queue-bundle
	$(BUILD)/exit-wait
	$(BUILD)/half-blocks
	$(BUILD)/device-refusal
	$(BUILD)/queue-sync-info
	$(BUILD)/fault-sweep
	$(BUILD)/concurrency
	$(BUILD)/lost-objects
	$(BUILD)/vulkan-identity
	$(BUILD)/backend-failure
	$(BUILD)/uniform-standard
	$(BUILD)/wgsl-language-features
	$(BUILD)/compute-programs
	$(BUILD)/fused-commands
	$(BUILD)/shader-check
	$(BUILD)/shader-reflection
	$(BUILD)/adapter-info
	$(BUILD)/program-prepare
	$(BUILD)/vertex-formats
	$(BUILD)/texture-binding-view-dimension
	$(BUILD)/mrt
	$(BUILD)/anisotropy
	$(BUILD)/storage-textures
	$(BUILD)/whole-object-pointers
	$(BUILD)/storage-offsets
	$(BUILD)/matrix-conversion
	$(BUILD)/aspect-initialization
	$(BUILD)/float-decomposition
	$(BUILD)/limits
	$(BUILD)/stage-buffer-budget
	$(BUILD)/large-write
	$(BUILD)/slice-render
	$(BUILD)/write-order
	$(BUILD)/copy-order
	$(BUILD)/small-submissions
	$(BUILD)/pipelines-at-once
	$(BUILD)/render-pipelines-at-once
	$(BUILD)/zero-reuse
	$(BUILD)/dispatch-chain
	$(BUILD)/draw-repeat
	python3 tests/audit-exports.py $(NATIVE_LIBRARY) $(if $(SANITIZE),,--runtime)
# Stage-4 robustness under sanitizers: concurrency under TSan and ASan, the
# fault sweep under ASan with leak detection. Separate sanitized builds of the
# library; not part of `check`.
SANITIZER_BUILD = $(abspath $(BUILD))/sanitizers
.PHONY: check-sanitizers
check-sanitizers:
	$(MAKE) --no-print-directory BUILD='$(SANITIZER_BUILD)/address' SANITIZE='-fsanitize=address,undefined -fno-omit-frame-pointer' \
	  '$(SANITIZER_BUILD)/address/concurrency' '$(SANITIZER_BUILD)/address/fault-sweep' '$(SANITIZER_BUILD)/address/lost-objects'
	ASAN_OPTIONS=detect_leaks=1:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 '$(SANITIZER_BUILD)/address/concurrency'
	ASAN_OPTIONS=detect_leaks=1:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 '$(SANITIZER_BUILD)/address/fault-sweep'
	ASAN_OPTIONS=detect_leaks=1:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 '$(SANITIZER_BUILD)/address/lost-objects'
	$(MAKE) --no-print-directory BUILD='$(SANITIZER_BUILD)/thread' SANITIZE='-fsanitize=thread -fno-omit-frame-pointer' \
	  '$(SANITIZER_BUILD)/thread/concurrency'
	TSAN_OPTIONS='halt_on_error=1 suppressions=$(abspath tests/tsan.supp)' '$(SANITIZER_BUILD)/thread/concurrency'
# The same public clients on a nonfallback GPU adapter (DOE_C_TEST_ADAPTER=physical).
# Developer evidence on the printed adapter/driver only, not qualification. Uses the
# system ICDs: unset VK_ICD_FILENAMES. Never run on a host under a physical hold.
PHYSICAL_CLIENTS = shader-spans switch-control mapping-timing stage-extensions occlusion workgroups draw-guard implicit-sampling d3d12-graphics d3d12-vertex-inputs depth-comparison all-any select pipeline-overrides texture-bindings atomic-operations texture-transfers indirect-dispatch map-oom command-resources binding-aliases mixed-resources offscreen-triangle draw-budget indirect-render indexed-render depth-copies depth-sampling readonly-depth-sampling same-texture cube-array texture-offsets half-blocks subgroup-masks subgroup-size sample-position endless-loops view-formats point-list color-discard msaa-sampling format-features draw-features copy-layouts bc-compression component-swizzle encoder-errors core-formats indirect-compute atomics debug msaa depth \
	demote graphics-admission render-binding-minimums empty-shader graphics compute lifecycle instance-devices lost-objects textures admission \
	failures timestamps recovery uniform-standard wgsl-language-features texture-binding-view-dimension compute-programs fused-commands program-prepare vertex-formats half-interfaces mrt anisotropy storage-textures whole-object-pointers storage-offsets matrix-conversion aspect-initialization float-decomposition limits stage-buffer-budget large-storage-binding large-write slice-render write-order copy-order small-submissions pipelines-at-once render-pipelines-at-once zero-reuse dispatch-chain draw-repeat
# Real-window presentation (XCB on a reachable X server, e.g. Xwayland); not part
# of headless `check`. Exit 77 means skipped (no display), never a pass.
SURFACE_TEST_HEADERS = tests/surface_consumer.h tests/consumer.h tests/adapter_class.h
# Authorized healthy macOS only; no ordinary check or physical matrix inclusion.
$(BUILD)/metal-surface: tests/metal_surface.c $(SURFACE_TEST_HEADERS) ../runtime-cli/src/surface_metal.m ../runtime-cli/src/surface_platform.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) -D_DARWIN_C_SOURCE $(CFLAGS) tests/metal_surface.c ../runtime-cli/src/surface_metal.m \
	  -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -framework AppKit -framework QuartzCore -o $@
.PHONY: check-metal-present
check-metal-present: $(BUILD)/metal-surface
	@test "$$(uname -s)" = Darwin || { echo 'check-metal-present requires an authorized healthy Mac'; exit 1; }
	DOE_C_TEST_ADAPTER=physical DOE_C_TEST_BACKEND=metal python3 -c 'import subprocess; subprocess.run(["$(BUILD)/metal-surface"], check=True, timeout=20)'
$(BUILD)/surface-present: tests/surface_present.c $(SURFACE_TEST_HEADERS) $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lxcb -o $@
$(BUILD)/surface-platforms: tests/surface_platforms.c $(SURFACE_TEST_HEADERS) $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -lX11 -lwayland-client -o $@
$(BUILD)/surface-progress: tests/surface_progress.c $(SURFACE_TEST_HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=doe_vk_commands_release -Wl,--wrap=native_backend_close -Wl,--wrap=free -lxcb -o $@
$(BUILD)/surface-faults: tests/surface_faults.c $(SURFACE_TEST_HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=malloc -Wl,--wrap=calloc -lxcb -o $@
.PHONY: check-surface-progress
check-surface-progress: $(BUILD)/surface-progress
	$(BUILD)/surface-progress
.PHONY: check-present
check-present: $(BUILD)/surface-present $(BUILD)/surface-platforms $(BUILD)/surface-faults
	$(BUILD)/surface-present
	$(BUILD)/surface-platforms
	$(BUILD)/surface-faults
# The surface fault sweep and concurrency under ASan+UBSan (leaks) and TSan.
.PHONY: check-present-sanitizers
check-present-sanitizers:
	$(MAKE) --no-print-directory BUILD='$(SANITIZER_BUILD)/address' SANITIZE='-fsanitize=address,undefined -fno-omit-frame-pointer' \
	  '$(SANITIZER_BUILD)/address/surface-faults'
	ASAN_OPTIONS=detect_leaks=1:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 '$(SANITIZER_BUILD)/address/surface-faults'
	$(MAKE) --no-print-directory BUILD='$(SANITIZER_BUILD)/thread' SANITIZE='-fsanitize=thread -fno-omit-frame-pointer' \
	  '$(SANITIZER_BUILD)/thread/surface-faults'
	TSAN_OPTIONS='halt_on_error=1 suppressions=$(abspath tests/tsan.supp)' '$(SANITIZER_BUILD)/thread/surface-faults'
.PHONY: check-physical
check-physical:
	@set -e; for client in $(PHYSICAL_CLIENTS); do \
		env -u VK_ICD_FILENAMES DOE_C_TEST_ADAPTER=physical $(BUILD)/$$client; \
	done
else
check:
	@echo "The SwiftShader/fault-injection suite requires Linux; use check-portable for host ABI checks." >&2
	@exit 2
GNU_ONLY_TESTS = metal-early-compile exit-wait device-refusal encoder-finish-oom shared-memory metal-device-policy d3d12-device-policy map-oom fault-sweep metal-bridge demote failures recovery indirect-compute pending-progress vulkan-identity surface-progress program-prepare async-ready
$(addprefix $(BUILD)/,$(GNU_ONLY_TESTS)): | unavailable-gnu-tests
.PHONY: unavailable-gnu-tests
unavailable-gnu-tests:
	@echo "This control requires GNU linker --wrap and is not a Darwin qualification substitute." >&2
	@exit 2
endif
.PHONY: check-portable check-platform
check-portable: check-provider-pin check-webgpu-abi $(BUILD)/backend-failure check-build-dependencies $(BUILD)/backend-selection $(BUILD)/procedures-cxx
	$(BUILD)/backend-failure
	$(BUILD)/backend-selection
	$(BUILD)/procedures-cxx
	python3 tests/audit-exports.py $(NATIVE_LIBRARY) $(if $(SANITIZE),,--runtime)
check-platform:
	python3 tests/platform_build.py
check-build-dependencies:
	python3 tests/build_dependencies.py
.PHONY: check-host-bridge
check-host-bridge: $(BUILD)/backend-selection $(BUILD)/metal-bridge
	$(BUILD)/backend-selection
	$(BUILD)/metal-bridge
check-empty-module: $(BUILD)/empty-shader
	$(BUILD)/empty-shader
clean:
	rm -f $(BUILD)/d3d12-graphics-vertices $(BUILD)/d3d12-vertex-inputs $(BUILD)/draw-guard $(BUILD)/implicit-sampling $(BUILD)/d3d12-graphics-limits $(BUILD)/d3d12-graphics-layout $(BUILD)/d3d12-graphics $(BUILD)/depth-comparison $(BUILD)/all-any $(BUILD)/select $(BUILD)/pipeline-overrides $(BUILD)/texture-bindings $(BUILD)/command-resources $(BUILD)/indirect-dispatch $(BUILD)/texture-transfers $(BUILD)/d3d12-texture-desc $(BUILD)/atomic-operations
	rm -f $(OBJECTS)
	rm -f $(BUILD)/exit-wait $(BUILD)/half-blocks $(BUILD)/device-refusal $(BUILD)/vulkan-creation-errors $(BUILD)/compilation-diagnostics $(BUILD)/shader-spans $(BUILD)/switch-control $(BUILD)/mapping-timing $(BUILD)/encoder-finish-oom $(BUILD)/map-oom $(BUILD)/fault-sweep $(BUILD)/concurrency $(BUILD)/lost-objects $(BUILD)/binding-aliases $(BUILD)/native.exports $(BUILD)/native.exports.tmp $(BUILD)/draw-budget $(BUILD)/indirect-render $(BUILD)/indexed-render $(BUILD)/depth-sampling $(BUILD)/readonly-depth-sampling $(BUILD)/same-texture $(BUILD)/cube-array $(BUILD)/texture-offsets $(BUILD)/subgroup-masks $(BUILD)/subgroup-size $(BUILD)/sample-position $(BUILD)/endless-loops $(BUILD)/view-formats $(BUILD)/point-list $(BUILD)/color-discard $(BUILD)/msaa-sampling $(BUILD)/format-features $(BUILD)/draw-features $(BUILD)/copy-layouts $(BUILD)/bc-compression $(BUILD)/component-swizzle $(BUILD)/encoder-errors $(BUILD)/core-formats $(BUILD)/indirect-compute $(BUILD)/backend-selection $(BUILD)/metal-bridge $(BUILD)/atomics $(BUILD)/debug $(BUILD)/msaa $(BUILD)/depth $(BUILD)/demote $(BUILD)/graphics-admission $(BUILD)/render-binding-minimums $(BUILD)/graphics $(BUILD)/empty-shader $(NATIVE_LIBRARY) $(BUILD)/libdoe_compiler.$(SHARED_SUFFIX) $(BUILD)/compute $(BUILD)/procedures-cxx $(BUILD)/webgpu-abi $(BUILD)/lifecycle $(BUILD)/textures $(BUILD)/admission $(BUILD)/failures $(BUILD)/timestamps $(BUILD)/recovery $(BUILD)/pending-progress $(BUILD)/vulkan-identity $(BUILD)/provider-pin $(BUILD)/provider-pin-fixture.$(SHARED_SUFFIX) $(BUILD)/backend-failure $(BUILD)/depth-copies $(BUILD)/surface-present $(BUILD)/surface-platforms $(BUILD)/surface-faults $(BUILD)/uniform-standard $(BUILD)/wgsl-language-features $(BUILD)/texture-binding-view-dimension $(BUILD)/mrt $(BUILD)/anisotropy $(BUILD)/storage-textures $(BUILD)/whole-object-pointers $(BUILD)/storage-offsets $(BUILD)/matrix-conversion $(BUILD)/aspect-initialization $(BUILD)/float-decomposition $(BUILD)/compute-programs $(BUILD)/fused-commands $(BUILD)/shader-check $(BUILD)/shader-reflection $(BUILD)/adapter-info $(BUILD)/program-prepare $(BUILD)/surface-progress $(BUILD)/limits $(BUILD)/stage-buffer-budget $(BUILD)/large-storage-binding $(BUILD)/large-write $(BUILD)/slice-render $(BUILD)/mixed-resources $(BUILD)/offscreen-triangle $(BUILD)/runtime-receipt $(BUILD)/runtime-receipt-consumer

$(BUILD)/offscreen-triangle: tests/offscreen_triangle.c tests/metal_graphics_cases.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/mixed-resources: tests/mixed_resources.c tests/mixed_resource_cases.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/indirect-dispatch: tests/indirect_dispatch.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-d3d12-indirect-layout
check-d3d12-indirect-layout: $(COMPILER_LIBRARY)
	python3 tools/check_d3d12_indirect.py --compiler-library "$(abspath $(COMPILER_LIBRARY))" --build-root "$(abspath $(BUILD))"

$(BUILD)/d3d12-texture-desc: tests/d3d12_texture_desc.c src/d3d12_texture_desc.c src/d3d12_texture_desc.h $(HEADERS) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/d3d12_texture_desc.c src/d3d12_texture_desc.c -o $@
$(BUILD)/texture-transfers: tests/texture_transfers.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/atomic-operations: tests/atomic_operations.c tests/shader_fixture.h tests/consumer.h tests/adapter_class.h ../compiler/tests/atomic_operations.wgsl $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

.PHONY: check-d3d12-bindings
check-d3d12-bindings: $(COMPILER_LIBRARY)
	python3 tools/check_d3d12_bindings.py --compiler-library "$(abspath $(COMPILER_LIBRARY))" --build-root "$(abspath $(BUILD))"
$(BUILD)/texture-bindings: tests/texture_bindings.c tests/sampling_pair_cases.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/pipeline-overrides: tests/pipeline_overrides.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/all-any: tests/all_any.c tests/shader_fixture.h tests/consumer.h tests/adapter_class.h ../compiler/tests/all_any_retained.wgsl ../compiler/tests/all_any_cases.wgsl $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/select: tests/select.c tests/shader_fixture.h tests/consumer.h tests/adapter_class.h ../compiler/tests/select_retained.wgsl ../compiler/tests/select_cases.wgsl $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/float-math: tests/float_math.c tests/consumer.h tests/adapter_class.h ../compiler/tests/float_math_fixture.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-float-math
check-float-math: $(BUILD)/float-math
	$(BUILD)/float-math

$(BUILD)/depth-comparison: tests/depth_comparison.c tests/shader_fixture.h tests/consumer.h tests/adapter_class.h ../compiler/tests/depth_sampling.wgsl $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

# Independent VS/PS module ordinals are projected into the canonical binding union.
$(BUILD)/d3d12-graphics-layout: tests/d3d12_graphics_layout.c src/d3d12_graphics_bindings.c src/d3d12_stage_bindings.c $(wildcard ../shader/src/*.c) $(HEADERS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/d3d12_graphics_layout.c src/d3d12_graphics_bindings.c src/d3d12_stage_bindings.c $(wildcard ../shader/src/*.c) $(COMPILER_LINK) -o $@
.PHONY: check-d3d12-graphics-layout
check-d3d12-graphics-layout: $(BUILD)/d3d12-graphics-layout $(BUILD)/d3d12-graphics-limits
	$(BUILD)/d3d12-graphics-layout
	$(BUILD)/d3d12-graphics-limits

$(BUILD)/d3d12-graphics-limits: tests/d3d12_graphics_limits.c ../resources/tests/fixture.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@

$(BUILD)/d3d12-graphics: tests/d3d12_graphics.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/implicit-sampling: tests/implicit_sampling.c tests/shader_fixture.h tests/consumer.h tests/adapter_class.h ../compiler/tests/implicit_sampling.wgsl $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/draw-guard: tests/draw_guard.c tests/consumer.h tests/adapter_class.h ../common/include/doe_draw_guard.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/d3d12-graphics-vertices: tests/d3d12_graphics_vertices.c tests/d3d12_vertex_cases.h src/d3d12_graphics_vertices.c src/render_formats.c ../resources/src/formats.c ../resources/src/render_targets.c $(HEADERS) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/d3d12_graphics_vertices.c src/d3d12_graphics_vertices.c src/render_formats.c ../resources/src/formats.c ../resources/src/render_targets.c -lm -o $@

$(BUILD)/d3d12-code-cache: tests/d3d12_code_cache.c src/d3d12_code_cache.c src/d3d12_code_cache.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/d3d12_code_cache.c src/d3d12_code_cache.c -o $@
.PHONY: check-d3d12-code-cache
check-d3d12-code-cache: $(BUILD)/d3d12-code-cache
	$(BUILD)/d3d12-code-cache
check: check-d3d12-code-cache

.PHONY: check-d3d12-graphics-vertices
check-d3d12-graphics-vertices: $(BUILD)/d3d12-graphics-vertices
	$(BUILD)/d3d12-graphics-vertices
check: check-d3d12-graphics-vertices

$(BUILD)/d3d12-vertex-inputs: tests/d3d12_vertex_inputs.c tests/d3d12_vertex_cases.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/sample-mask: tests/sample_mask.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/bitfield: tests/bitfield.c tests/consumer.h tests/adapter_class.h ../compiler/tests/bitfield_fixture.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-bitfield
check-bitfield: $(BUILD)/bitfield
	$(BUILD)/bitfield

$(BUILD)/pipeline-cache: tests/pipeline_cache.c tests/pipeline_cache_cases.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/pipeline-blob: tests/pipeline_blob.c tests/consumer.h tests/adapter_class.h include/doe_native_pipeline_cache.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-pipeline-blob
check-pipeline-blob: $(BUILD)/pipeline-blob
	$(BUILD)/pipeline-blob
check: check-pipeline-blob

$(BUILD)/device-policy: tests/device_policy.c tests/consumer.h tests/adapter_class.h include/doe_native_device_policy.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/immediates: tests/immediates.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-immediates
check-immediates: $(BUILD)/immediates
	$(BUILD)/immediates

$(BUILD)/metal-device-policy: tests/metal_device_policy.c tests/metal_early_compile_off.h tests/consumer.h tests/adapter_class.h ../backends/metal/tests/mock_native.c ../backends/metal/tests/mock_native.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/metal_device_policy.c ../backends/metal/tests/mock_native.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=doe_mtl_context_create -Wl,--wrap=native_metal_meet_compiler -Wl,--wrap=doe_mtl_context_device -Wl,--wrap=doe_mtl_commands_wait -o $@
.PHONY: check-metal-device-policy
check-metal-device-policy: $(BUILD)/metal-device-policy
	$(BUILD)/metal-device-policy

$(BUILD)/d3d12-device-policy: tests/d3d12_device_policy.c $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/d3d12_device_policy.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=native_d3d12_reopen -o $@
.PHONY: check-d3d12-device-policy
check-d3d12-device-policy: $(BUILD)/d3d12-device-policy
	$(BUILD)/d3d12-device-policy

$(BUILD)/capability-admission: tests/capability_admission.c $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
.PHONY: check-capability-admission
check-capability-admission: $(BUILD)/capability-admission
	$(BUILD)/capability-admission

$(BUILD)/shader-source-span: tests/shader_source_span.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/clip-limits: tests/clip_limits.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-clip-limits
check-clip-limits: $(BUILD)/clip-limits
	$(BUILD)/clip-limits
check: check-clip-limits
PHYSICAL_CLIENTS += clip-limits

$(BUILD)/stage-extensions: tests/stage_extensions.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@

$(BUILD)/external-textures: tests/external_textures.c tests/consumer.h tests/adapter_class.h include/doe_native_external_texture.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-external-textures
check-external-textures: $(BUILD)/external-textures
	$(BUILD)/external-textures
check: check-external-textures
PHYSICAL_CLIENTS += external-textures

.PHONY: check-metal-external
check-metal-external: $(BUILD)/metal-bridge
	$(BUILD)/metal-bridge --external-only

$(BUILD)/shader-imports: tests/shader_imports.c tests/consumer.h tests/adapter_class.h ../compiler/tests/hlsl_fixture.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c $(COMPILER_LINK) -o $@
.PHONY: check-shader-imports
check-shader-imports: $(BUILD)/shader-imports
	$(BUILD)/shader-imports

$(BUILD)/optional-formats: tests/optional_formats.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-optional-formats
check-optional-formats: $(BUILD)/optional-formats
	$(BUILD)/optional-formats
check: check-optional-formats
PHYSICAL_CLIENTS += optional-formats

$(BUILD)/legacy-api: tests/legacy_api.c tests/consumer.h tests/adapter_class.h include/doe_native_legacy.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-legacy-api check-browser-procedures
check-legacy-api: $(BUILD)/legacy-api
	$(BUILD)/legacy-api
check-browser-procedures: $(NATIVE_LIBRARY)
	python3 tests/browser_required_procedures.py $(NATIVE_LIBRARY)
check: check-legacy-api check-browser-procedures
PHYSICAL_CLIENTS += legacy-api

$(BUILD)/indexed-guard-reuse: tests/indexed_guard_reuse.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-indexed-guard-reuse
check-indexed-guard-reuse: $(BUILD)/indexed-guard-reuse
	$(BUILD)/indexed-guard-reuse
check: check-indexed-guard-reuse
PHYSICAL_CLIENTS += indexed-guard-reuse

$(BUILD)/shared-memory: tests/shared_memory.c tests/metal_early_compile_off.h tests/consumer.h tests/lost_device.h tests/adapter_class.h $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/shared_memory.c ../backends/metal/tests/mock_native.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=doe_mtl_context_create -Wl,--wrap=native_metal_meet_compiler -Wl,--wrap=doe_mtl_context_device -Wl,--wrap=doe_mtl_commands_wait -Wl,--wrap=doe_mtl_commands_poll \
	  -Wl,--wrap=calloc -Wl,--wrap=native_record_resource_commands -o $@
.PHONY: check-shared-memory
check-shared-memory: $(BUILD)/shared-memory
	$(BUILD)/shared-memory
check: check-shared-memory

$(BUILD)/metal-pass-timestamps: tests/metal_pass_timestamps.c tests/metal_early_compile_off.h tests/consumer.h tests/lost_device.h tests/adapter_class.h $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/metal_pass_timestamps.c ../backends/metal/tests/mock_native.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=doe_mtl_context_create -Wl,--wrap=native_metal_meet_compiler -Wl,--wrap=doe_mtl_context_device \
	  -Wl,--wrap=doe_mtl_commands_poll -Wl,--wrap=doe_mtl_commands_wait -Wl,--wrap=calloc -o $@
.PHONY: check-metal-pass-timestamps
check-metal-pass-timestamps: $(BUILD)/metal-pass-timestamps
	$(BUILD)/metal-pass-timestamps
check: check-metal-pass-timestamps

# Opt-in paired-provider diagnostic. A pixel mismatch remains a failing exit;
# this target does not replace or change check's frozen MSAA consumer.
MSAA_DIAGNOSTIC_LIBRARY ?= $(NATIVE_LIBRARY)
$(BUILD)/msaa-scissor-diagnostic: tests/msaa_scissor_diagnostic.c tests/consumer.h tests/adapter_class.h $(MSAA_DIAGNOSTIC_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< "$(abspath $(MSAA_DIAGNOSTIC_LIBRARY))" \
	  -Wl,-rpath,$(abspath $(dir $(MSAA_DIAGNOSTIC_LIBRARY))) -o $@
.PHONY: check-msaa-scissor-diagnostic
check-msaa-scissor-diagnostic: $(BUILD)/msaa-scissor-diagnostic
	$(BUILD)/msaa-scissor-diagnostic

# The Linux control wraps the actual stage disk boundary while forwarding every
# admitted access to its real owner. The portable control uses the public API.
$(BUILD)/persistent-cache: tests/persistent_cache.c tests/consumer.h tests/adapter_class.h $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
ifeq ($(SHARED_PLATFORM),Linux)
$(BUILD)/persistent-cache-disk: tests/persistent_cache.c $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -DDOE_TEST_DISK_WRAPPERS $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=native_shader_disk_lookup,--wrap=native_shader_disk_store -o $@
.PHONY: check-persistent-cache-disk
check-persistent-cache-disk: $(BUILD)/persistent-cache-disk
	@directory=$$(mktemp -d); trap 'rm -f "$$directory"/*.bin; rmdir "$$directory"' 0; DOE_SHADER_CACHE_DIR="$$directory" $(BUILD)/persistent-cache-disk
check: check-persistent-cache-disk
endif
.PHONY: check-persistent-cache
check-persistent-cache: $(BUILD)/persistent-cache
	@directory=$$(mktemp -d); trap 'rm -f "$$directory"/*.bin; rmdir "$$directory"' 0; DOE_SHADER_CACHE_DIR="$$directory" $(BUILD)/persistent-cache
PHYSICAL_CLIENTS += persistent-cache

$(BUILD)/adapter-request: tests/backend_selection.c src/adapter_request.c src/adapter_request.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -DDOE_ADAPTER_REQUEST_UNIT_ONLY tests/backend_selection.c src/adapter_request.c -o $@
.PHONY: check-adapter-request
check-adapter-request: $(BUILD)/adapter-request
	$(BUILD)/adapter-request
check: check-adapter-request

ifeq ($(SHARED_PLATFORM),Linux)
$(BUILD)/adapter-request-api: tests/backend_selection.c src/adapter_request.h $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -DDOE_ADAPTER_REQUEST_API_CONTROL $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=native_backend_open_luid -o $@
.PHONY: check-adapter-request-api
check-adapter-request-api: $(BUILD)/adapter-request-api
	$(BUILD)/adapter-request-api
check: check-adapter-request-api
endif

$(BUILD)/singleton-layout: tests/singleton_layout.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-singleton-layout
check-singleton-layout: $(BUILD)/singleton-layout
	$(BUILD)/singleton-layout
check: check-singleton-layout
PHYSICAL_CLIENTS += singleton-layout

ifeq ($(SHARED_PLATFORM),Darwin)
$(BUILD)/iosurface-metadata: tests/iosurface_metadata.c tests/iosurface_fixture.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -framework IOSurface -framework CoreFoundation -o $@
.PHONY: check-iosurface-metadata
check-iosurface-metadata: $(BUILD)/iosurface-metadata
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/iosurface-metadata
PHYSICAL_CLIENTS += iosurface-metadata
endif

$(BUILD)/shared-features: tests/shared_features.c $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -o $@
.PHONY: check-shared-features
check-shared-features: $(BUILD)/shared-features
	$(BUILD)/shared-features
check: check-shared-features

ifeq ($(SHARED_PLATFORM),Linux)
$(BUILD)/feature-snapshot: tests/feature_snapshot.c $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=doe_vk_texture_format_caps -o $@
.PHONY: check-feature-snapshot
check-feature-snapshot: $(BUILD)/feature-snapshot
	$(BUILD)/feature-snapshot
check: check-feature-snapshot
endif

ifeq ($(SHARED_PLATFORM),Darwin)
$(BUILD)/iosurface-shared: tests/iosurface_shared.c tests/iosurface_fixture.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -framework IOSurface -framework CoreFoundation -o $@
.PHONY: check-iosurface-shared
check-iosurface-shared: $(BUILD)/iosurface-shared
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/iosurface-shared
PHYSICAL_CLIENTS += iosurface-shared
endif

# Native memory after destroy() with live handles (process footprint).
$(BUILD)/destroy-memory: tests/destroy_memory.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
ifeq ($(SHARED_PLATFORM),Linux)
.PHONY: check-destroy-memory
check-destroy-memory: $(BUILD)/destroy-memory
	$(BUILD)/destroy-memory
check: check-destroy-memory
endif

ifeq ($(SHARED_PLATFORM),Darwin)
# Zero initialization when Metal texture creation does not wait.
$(BUILD)/lazy-texture-init: tests/lazy_texture_init.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-destroy-memory check-lazy-texture-init
check-destroy-memory: $(BUILD)/destroy-memory
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/destroy-memory
check-lazy-texture-init: $(BUILD)/lazy-texture-init
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/lazy-texture-init
# Fresh buffers read zero after dirty same-size reuse, without creation writes.
$(BUILD)/buffer-zero-init: tests/buffer_zero_init.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-buffer-zero-init
check-buffer-zero-init: $(BUILD)/buffer-zero-init
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/buffer-zero-init
PHYSICAL_CLIENTS += destroy-memory lazy-texture-init buffer-zero-init

$(BUILD)/metal-snapshot-buffers: tests/metal_snapshot_buffers.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-metal-snapshot-buffers
check-metal-snapshot-buffers: $(BUILD)/metal-snapshot-buffers
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/metal-snapshot-buffers

$(BUILD)/metal-snapshot-restore-inplace: tests/metal_snapshot_restore_inplace.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-metal-snapshot-restore-inplace
check-metal-snapshot-restore-inplace: $(BUILD)/metal-snapshot-restore-inplace
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/metal-snapshot-restore-inplace

$(BUILD)/metal-snapshot-buffer-restore-inplace: tests/metal_snapshot_buffer_restore_inplace.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-metal-snapshot-buffer-restore-inplace
check-metal-snapshot-buffer-restore-inplace: $(BUILD)/metal-snapshot-buffer-restore-inplace
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/metal-snapshot-buffer-restore-inplace

$(BUILD)/metal-shared-weights: tests/metal_shared_weights.c tests/shared_weights_fixture.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-metal-shared-weights
check-metal-shared-weights: $(BUILD)/metal-shared-weights
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/metal-shared-weights

$(BUILD)/metal-adopt-shared-weights: tests/metal_adopt_shared_weights.c tests/shared_weights_fixture.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-metal-adopt-shared-weights
check-metal-adopt-shared-weights: $(BUILD)/metal-adopt-shared-weights
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/metal-adopt-shared-weights
$(BUILD)/metal-shared-weights-private-copy: tests/metal_shared_weights_private_copy.c tests/shared_weights_fixture.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-metal-shared-weights-private-copy
check-metal-shared-weights-private-copy: $(BUILD)/metal-shared-weights-private-copy
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/metal-shared-weights-private-copy
$(BUILD)/metal-shared-weights-private-copy-order: tests/metal_shared_weights_private_copy_order.c tests/shared_weights_fixture.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-metal-shared-weights-private-copy-order
check-metal-shared-weights-private-copy-order: $(BUILD)/metal-shared-weights-private-copy-order
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/metal-shared-weights-private-copy-order
$(BUILD)/metal-shared-uploads: tests/metal_shared_uploads.c tests/shared_weights_fixture.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-metal-shared-uploads
check-metal-shared-uploads: $(BUILD)/metal-shared-uploads
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/metal-shared-uploads
# Prints how long uploads and first writes take with and without another holder; asserts nothing about time.
$(BUILD)/metal-shared-uploads-timing: tests/metal_shared_uploads_timing.c tests/shared_weights_fixture.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: measure-metal-shared-uploads-timing
measure-metal-shared-uploads-timing: $(BUILD)/metal-shared-uploads-timing
	DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical $(BUILD)/metal-shared-uploads-timing
endif

# CPU call-ledger boundary; no hardware adapter or Metal GPU execution.
$(BUILD)/metal-async-submit: tests/metal_async_submit.c tests/metal_early_compile_off.h tests/consumer.h tests/adapter_class.h $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/metal_async_submit.c ../backends/metal/tests/mock_native.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) -Wl,--wrap=doe_mtl_context_create -Wl,--wrap=native_metal_meet_compiler -Wl,--wrap=doe_mtl_context_device -Wl,--wrap=native_record_resource_commands -Wl,--wrap=pthread_mutex_lock -Wl,--wrap=pthread_cond_timedwait -o $@
.PHONY: check-metal-async-submit
check-metal-async-submit: $(BUILD)/metal-async-submit
	$(BUILD)/metal-async-submit
check: check-metal-async-submit

$(BUILD)/async-ready: tests/async_ready.c tests/metal_early_compile_off.h tests/consumer.h tests/adapter_class.h $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/async_ready.c ../backends/metal/tests/mock_native.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=doe_mtl_context_create -Wl,--wrap=native_metal_meet_compiler -Wl,--wrap=doe_mtl_context_device -Wl,--wrap=native_lock -Wl,--wrap=native_unlock \
	  -Wl,--wrap=native_pending_progress_wake -Wl,--wrap=native_buffer_host_range -Wl,--wrap=native_buffer_host_writable -Wl,--wrap=native_buffer_read \
	  -Wl,--wrap=malloc -Wl,--wrap=native_callback_publish_admit -o $@
.PHONY: check-async-ready
check-async-ready: $(BUILD)/async-ready
	$(BUILD)/async-ready
check: check-async-ready

$(BUILD)/metal-early-compile: tests/metal_early_compile.c $(HEADERS) $(OBJECTS) $(COMPILER_LIBRARY) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/metal_early_compile.c ../backends/metal/tests/mock_native.c $(OBJECTS) $(COMPILER_LINK) $(PLATFORM_LIBS) \
	  -Wl,--wrap=doe_mtl_context_create -o $@
.PHONY: check-metal-early-compile
check-metal-early-compile: $(BUILD)/metal-early-compile
	$(BUILD)/metal-early-compile compiles
	$(BUILD)/metal-early-compile no-context
check: check-metal-early-compile

# Explicit physical Metal developer gate; never part of ordinary check.
ifeq ($(SHARED_PLATFORM),Darwin)
$(BUILD)/metal-async-physical: tests/metal_async_physical.c tests/consumer.h tests/adapter_class.h $(HEADERS) $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-metal-async-physical
check-metal-async-physical: $(BUILD)/metal-async-physical
	@test "$(SHARED_PLATFORM)" = Darwin || { echo 'physical Metal gate requires macOS' >&2; exit 2; }
	@test "$(DOE_MTL_ALLOW_HARDWARE)" = 1 || { echo 'explicit DOE_MTL_ALLOW_HARDWARE=1 authorization required' >&2; exit 2; }
	@test -f '$(PHYSICAL_SOURCE_INPUTS)' && test -n '$(PHYSICAL_OUT)' || { echo 'set frozen PHYSICAL_SOURCE_INPUTS and fresh PHYSICAL_OUT' >&2; exit 2; }
	python3 tools/check_metal_async_physical.py --run --binary '$(BUILD)/metal-async-physical' --native '$(NATIVE_LIBRARY)' --compiler '$(COMPILER_LIBRARY)' --source-inputs '$(PHYSICAL_SOURCE_INPUTS)' --out '$(PHYSICAL_OUT)'
else
.PHONY: check-metal-async-physical
check-metal-async-physical:
	@echo 'physical Metal gate requires macOS' >&2
	@exit 2
endif

$(BUILD)/d3d12-guard-prepare: tests/d3d12_guard_prepare.c src/d3d12_indirect_prepare.c $(HEADERS) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/d3d12_guard_prepare.c src/d3d12_indirect_prepare.c -o $@
.PHONY: check-d3d12-guard-prepare
check-d3d12-guard-prepare: $(BUILD)/d3d12-guard-prepare
	$(BUILD)/d3d12-guard-prepare
check: check-d3d12-guard-prepare

$(BUILD)/readback-placement: tests/readback_placement.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
# Actual Windows SDK compile only; the test replaces typed calls, never _WIN32.
$(BUILD)/d3d12-buffer-placement.exe: tests/d3d12_buffer_placement.c src/d3d12_buffers.c src/d3d12_writes.c src/backend_status.c src/backend_failure.c $(HEADERS) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/d3d12_buffer_placement.c src/d3d12_buffers.c src/d3d12_writes.c src/backend_status.c src/backend_failure.c -o $@
$(BUILD)/d3d12-write-batch.exe: tests/d3d12_write_batch.c src/d3d12_buffers.c src/d3d12_writes.c src/backend_status.c src/backend_failure.c $(HEADERS) | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) tests/d3d12_write_batch.c src/d3d12_buffers.c src/d3d12_writes.c src/backend_status.c src/backend_failure.c -o $@

$(BUILD)/async-completion: tests/async_completion.c tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-async-completion
check-async-completion: $(BUILD)/async-completion
	$(BUILD)/async-completion
check: check-async-completion
PHYSICAL_CLIENTS += async-completion

$(BUILD)/runtime-receipt-consumer: tests/runtime_receipt_consumer.c src/runtime_receipt.h tests/consumer.h tests/adapter_class.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-runtime-receipt-consumer
check-runtime-receipt-consumer: $(BUILD)/runtime-receipt-consumer
	$(BUILD)/runtime-receipt-consumer
check: check-runtime-receipt-consumer
PHYSICAL_CLIENTS += runtime-receipt-consumer

$(BUILD)/program-journal: tests/program_journal.c tests/consumer.h tests/adapter_class.h ../common/include/doe_sha256.h include/doe_native_programs.h $(NATIVE_LIBRARY)
	$(CC) $(CPPFLAGS) $(CFLAGS) $< -L$(BUILD) -lwebgpu_doe_c -Wl,-rpath,$(abspath $(BUILD)) -o $@
.PHONY: check-program-journal
check-program-journal: $(BUILD)/program-journal
	$(BUILD)/program-journal
check: check-program-journal
PHYSICAL_CLIENTS += program-journal

# Prerequisites expand immediately, so they are declared after the last
# PHYSICAL_CLIENTS append; the recipe above already reads the full list.
ifeq ($(SHARED_PLATFORM),Linux)
check-physical: $(addprefix $(BUILD)/,$(PHYSICAL_CLIENTS))
endif
