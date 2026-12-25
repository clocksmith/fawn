CC = gcc
AR = ar
include $(dir $(lastword $(MAKEFILE_LIST)))../build-root.mk
BUILD ?= $(DOE_C_TMP)/resources
CPPFLAGS += -Iinclude -I../instance/include -I../futures/include -I../labels/include -I../../vendor/webgpu-headers
CFLAGS ?= -O2 -g
CFLAGS += -std=c11 -Wall -Wextra -Wpedantic -Wconversion -Werror -pthread
SOURCES = src/objects.c src/formats.c src/textures.c src/texture_copy.c src/bindings.c src/usage_scope.c src/commands.c src/queries.c src/external_textures.c src/render.c src/render_targets.c src/render_state.c src/render_usage.c src/bundles.c src/compute_pass.c src/accessors.c src/lost.c
OBJECTS = $(patsubst src/%.c,$(BUILD)/%.o,$(SOURCES))
LABEL_SOURCES = $(wildcard ../labels/src/*.c)
.PHONY: all check
all: $(BUILD)/libdoe_resources.a
$(BUILD)/test_encoded_write: tests/test_encoded_write.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
.PHONY: check-encoded-write
check-encoded-write: $(BUILD)/test_encoded_write
	$(BUILD)/test_encoded_write
check: check-encoded-write
$(BUILD):
	mkdir -p $@
$(BUILD)/%.o: src/%.c src/internal.h include/doe_resources.h include/doe_resources_extended.h ../common/include/doe_copy_footprint.h | $(BUILD)
	$(CC) $(CPPFLAGS) $(CFLAGS) -c $< -o $@
$(BUILD)/libdoe_resources.a: $(OBJECTS)
	$(AR) rcs $@ $^
$(BUILD)/test_resources: tests/test_resources.c tests/resolve_group.h $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h src/internal.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_texture_write: tests/test_texture_write.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
.PHONY: check-texture-write
check-texture-write: $(BUILD)/test_texture_write
	$(BUILD)/test_texture_write
check: check-texture-write
$(BUILD)/test_extended: tests/test_extended.c tests/resolve_group.h $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_lost: tests/test_lost.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_bundles: tests/test_bundles.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_binding_features: tests/test_binding_features.c tests/resolve_group.h $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_usage_scope: tests/test_usage_scope.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_render_usage: tests/test_render_usage.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_query_admission: tests/test_query_admission.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_draw_admission: tests/test_draw_admission.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_storage_formats: tests/test_storage_formats.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_color_targets: tests/test_color_targets.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_attachment_admission: tests/test_attachment_admission.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_resolve_admission: tests/test_resolve_admission.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_view_defaults: tests/test_view_defaults.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_debug_groups: tests/test_debug_groups.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h src/internal.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_depth_only: tests/test_depth_only.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_viewport_admission: tests/test_viewport_admission.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_draw_budget: tests/test_draw_budget.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h src/internal.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_pipeline_admission: tests/test_pipeline_admission.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h src/internal.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_mapping_timing: tests/test_mapping_timing.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h src/internal.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_binding_limits: tests/test_binding_limits.c tests/resolve_group.h $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_program_reservation: tests/test_program_reservation.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h src/internal.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
$(BUILD)/test_sealed_buffer: tests/test_sealed_buffer.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
.PHONY: check-program-reservation
check-program-reservation: $(BUILD)/test_program_reservation
	$(BUILD)/test_program_reservation
check: $(BUILD)/test_mapping_timing $(BUILD)/test_binding_limits $(BUILD)/test_program_reservation $(BUILD)/test_sealed_buffer $(BUILD)/test_storage_formats $(BUILD)/test_color_targets $(BUILD)/test_pipeline_admission $(BUILD)/test_draw_budget $(BUILD)/test_viewport_admission $(BUILD)/test_depth_only $(BUILD)/test_debug_groups $(BUILD)/test_view_defaults $(BUILD)/test_resolve_admission $(BUILD)/test_attachment_admission $(BUILD)/test_draw_admission $(BUILD)/test_query_admission $(BUILD)/test_render_usage $(BUILD)/test_usage_scope $(BUILD)/test_resources $(BUILD)/test_extended $(BUILD)/test_bundles $(BUILD)/test_binding_features $(BUILD)/test_lost
	$(BUILD)/test_mapping_timing
	$(BUILD)/test_program_reservation
	$(BUILD)/test_sealed_buffer
	$(BUILD)/test_resources
	$(BUILD)/test_lost
	$(BUILD)/test_extended
	$(BUILD)/test_bundles
	$(BUILD)/test_binding_features
	$(BUILD)/test_usage_scope
	$(BUILD)/test_render_usage
	$(BUILD)/test_query_admission
	$(BUILD)/test_draw_admission
	$(BUILD)/test_attachment_admission
	$(BUILD)/test_color_targets
	$(BUILD)/test_storage_formats
	$(BUILD)/test_resolve_admission
	$(BUILD)/test_view_defaults
	$(BUILD)/test_debug_groups
	$(BUILD)/test_depth_only
	$(BUILD)/test_viewport_admission
	$(BUILD)/test_draw_budget
	$(BUILD)/test_pipeline_admission
	$(BUILD)/test_binding_limits

VK_BUILD ?= $(DOE_C_TMP)/resources-vulkan
.PHONY: vulkan-lifetime vulkan-library
vulkan-library:
	$(MAKE) -C ../backends/vulkan OUT=$(VK_BUILD) all
$(BUILD)/vulkan_lifetime: tests/vulkan_lifetime.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/vulkan_fixture.h vulkan-library
	$(CC) $(CPPFLAGS) -I../backends/vulkan/include $(CFLAGS) $(filter-out %.h vulkan-library,$^) $(VK_BUILD)/libdoe_vk.a -ldl -o $@
vulkan-lifetime: $(BUILD)/vulkan_lifetime
	$(BUILD)/vulkan_lifetime --allow-software

TINT_GRAPHICS ?= ../../../examples/tint-compiler-evidence.benchmark-corpus.spirv.sample.artifacts/particles.wgsl/tint
.PHONY: vulkan-render-lifetime
$(BUILD)/vulkan_render_lifetime: tests/vulkan_render_lifetime.c tests/resolve_group.h $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/vulkan_fixture.h vulkan-library
	$(CC) $(CPPFLAGS) -I../backends/vulkan/include $(CFLAGS) $(filter-out %.h vulkan-library,$^) $(VK_BUILD)/libdoe_vk.a -ldl -o $@
vulkan-render-lifetime: $(BUILD)/vulkan_render_lifetime
	$(BUILD)/vulkan_render_lifetime $(TINT_GRAPHICS)/output.vs_main.spv $(TINT_GRAPHICS)/output.fs_main.spv --allow-software

.PHONY: vulkan-query-lifetime
$(BUILD)/vulkan_query_lifetime: tests/vulkan_query_lifetime.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/vulkan_fixture.h vulkan-library
	$(CC) $(CPPFLAGS) -I../backends/vulkan/include $(CFLAGS) $(filter-out %.h vulkan-library,$^) $(VK_BUILD)/libdoe_vk.a -ldl -o $@
vulkan-query-lifetime: $(BUILD)/vulkan_query_lifetime
	$(BUILD)/vulkan_query_lifetime --allow-software

# Optional actual compiler consumer. Require a deliberate, source-bound producer;
# never silently link the compiler directory's possibly stale build artifact.
SHADER_ROOT ?= ../shader
SHADER_BUILD ?= $(DOE_C_TMP)/resources-indirect-shader
COMPILER_LIBRARY ?=
.PHONY: vulkan-indirect-lifetime shader-library compiler-library
shader-library:
	$(MAKE) -C $(SHADER_ROOT) BUILD=$(SHADER_BUILD) all
compiler-library:
	@test -n "$(COMPILER_LIBRARY)" && test -r "$(COMPILER_LIBRARY)" || { echo 'Set COMPILER_LIBRARY to an explicitly qualified ABI9 producer'; exit 2; }
$(BUILD)/vulkan_indirect_lifetime: tests/vulkan_indirect_lifetime.c tests/resolve_group.h $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/vulkan_fixture.h tests/vulkan_compute_fixture.h vulkan-library shader-library compiler-library $(COMPILER_LIBRARY)
	$(CC) $(CPPFLAGS) -I../backends/vulkan/include -I$(SHADER_ROOT)/include -I$(SHADER_ROOT)/../compiler/include $(CFLAGS) $(filter-out %.h vulkan-library shader-library compiler-library $(COMPILER_LIBRARY),$^) $(VK_BUILD)/libdoe_vk.a $(SHADER_BUILD)/libdoe_shader.a $(COMPILER_LIBRARY) -Wl,-rpath,$(abspath $(dir $(COMPILER_LIBRARY))) -ldl -o $@
vulkan-indirect-lifetime: $(BUILD)/vulkan_indirect_lifetime
	$(BUILD)/vulkan_indirect_lifetime tests/indirect_arguments.wgsl tests/indirect_counter.wgsl "$$(sha256sum $(COMPILER_LIBRARY) | cut -d ' ' -f 1)" --allow-software

.PHONY: vulkan-indirect-render-lifetime
$(BUILD)/vulkan_indirect_render_lifetime: tests/vulkan_indirect_render_lifetime.c tests/resolve_group.h $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/vulkan_fixture.h tests/vulkan_compute_fixture.h vulkan-library shader-library compiler-library $(COMPILER_LIBRARY)
	$(CC) $(CPPFLAGS) -I../backends/vulkan/include -I$(SHADER_ROOT)/include -I$(SHADER_ROOT)/../compiler/include $(CFLAGS) $(filter-out %.h vulkan-library shader-library compiler-library $(COMPILER_LIBRARY),$^) $(VK_BUILD)/libdoe_vk.a $(SHADER_BUILD)/libdoe_shader.a $(COMPILER_LIBRARY) -Wl,-rpath,$(abspath $(dir $(COMPILER_LIBRARY))) -ldl -o $@
vulkan-indirect-render-lifetime: $(BUILD)/vulkan_indirect_render_lifetime
	$(BUILD)/vulkan_indirect_render_lifetime $(TINT_GRAPHICS)/output.vs_main.spv $(TINT_GRAPHICS)/output.fs_main.spv tests/indirect_draw_arguments.wgsl "$$(sha256sum $(COMPILER_LIBRARY) | cut -d ' ' -f 1)" --allow-software

$(BUILD)/test_optional_formats: tests/test_optional_formats.c $(BUILD)/libdoe_resources.a $(LABEL_SOURCES) tests/fixture.h
	$(CC) $(CPPFLAGS) $(CFLAGS) $(filter-out %.h,$^) -o $@
.PHONY: check-optional-formats
check-optional-formats: $(BUILD)/test_optional_formats
	$(BUILD)/test_optional_formats
check: check-optional-formats
