# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Doe contributors
CC = gcc
include $(dir $(lastword $(MAKEFILE_LIST)))../../../build-root.mk
OUT ?= $(DOE_C_TMP)/hlsl-target
CFLAGS = -std=c11 -O2 -fno-fast-math -ffp-contract=off -frounding-math -Wall -Wextra -Wpedantic -Wconversion -Wshadow -Wstrict-prototypes -Wmissing-prototypes -Wswitch-enum -Werror
include sources.mk
SOURCES = $(HLSL_SOURCE_NAMES)
TESTS = tests/test_linkage.c tests/test_readonly_images.c tests/test_atomics.c tests/test_component_math.c tests/test_hlsl.c tests/test_images.c tests/test_graphics.c tests/test_matrices.c
CORE = ../../build/libdoe_compiler_core.a
.PHONY: all check style clean
all: $(OUT)/test_hlsl
# Link the compiler's own archive, as the Metal target does: a list of its
# sources kept here misses each new one.
.PHONY: compiler-core-check
compiler-core-check:
	$(MAKE) -C ../.. CC="$(CC)" build/libdoe_compiler_core.a
$(CORE): | compiler-core-check
$(OUT)/test_hlsl: $(SOURCES) hlsl.h private.h ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h ../tests/array_length_source.h ../tests/closure_source.h ../tests/stage_source.h ../tests/matrix_source.h ../tests/component_math_source.h $(TESTS) tests/test_support.h $(CORE) $(wildcard ../../src/*.h ../../include/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $(SOURCES) $(TESTS) $(CORE) -lm -o $@
check: all style $(OUT)/test_ir_view $(OUT)/test_closure
	$(OUT)/test_hlsl
	$(OUT)/test_ir_view
	$(OUT)/test_closure
style:
	python3 ../../../tools/check_source_size.py $(abspath $(SOURCES) hlsl.h private.h ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h ../tests/array_length_source.h ../tests/closure_source.h ../tests/stage_source.h ../tests/matrix_source.h $(TESTS) tests/test_support.h)
clean:
	rm -f $(OUT)/test_hlsl
.PHONY: library
library: $(OUT)/libdoe_hlsl_target.a
$(OUT)/%.o: %.c hlsl.h private.h ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h ../tests/array_length_source.h ../tests/closure_source.h ../tests/stage_source.h ../tests/matrix_source.h $(wildcard ../../src/*.h ../../include/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) -c $< -o $@
$(OUT)/libdoe_hlsl_target.a: $(addprefix $(OUT)/,$(SOURCES:.c=.o))
	ar rcs $@ $^
.PHONY: host-control
host-control: all
	python3 tests/host_control.py $(OUT)

$(OUT)/test_ir_view: ../tests/test_ir_view.c ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) ../tests/test_ir_view.c -o $@

$(OUT)/test_closure: ../tests/test_closure.c ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) ../tests/test_closure.c -o $@

.PHONY: atomic-software
atomic-software: all
	python3 tests/atomic_spirv_control.py $(OUT) "$(DXC)" "$(SOFTWARE_VULKAN_ICD)"

.PHONY: linkage-dxc
linkage-dxc: all
	python3 tests/linkage_dxc.py $(OUT) "$(DXC)"

# Frozen pointer-negative source is retained; this named adapter asserts the
# now-supported unchanged programs instead of relaxing unrelated expectations.
$(OUT)/test_hlsl_current.c: tests/test_hlsl.c tests/derive_current.py
	mkdir -p $(OUT)
	python3 tests/derive_current.py $@
$(OUT)/test_hlsl_current: $(SOURCES) $(CORE) $(filter-out tests/test_hlsl.c,$(TESTS)) $(OUT)/test_hlsl_current.c $(wildcard ../../src/*.h ../../include/*.h) private.h
	$(CC) $(CFLAGS) -Itests $(SOURCES) $(filter-out tests/test_hlsl.c,$(TESTS)) $(OUT)/test_hlsl_current.c $(CORE) -lm -o $@
.PHONY: check-current
check-current: $(OUT)/test_hlsl_current
	$(OUT)/test_hlsl_current

# Opt-in emitted-source control; does not bypass the frozen full target checks.
.PHONY: switch-host-control
switch-host-control:
	$(MAKE) -C ../.. build/doe-compiler-c
	python3 tests/host_control.py $(OUT)/switch --switch $(abspath ../../build/doe-compiler-c)
