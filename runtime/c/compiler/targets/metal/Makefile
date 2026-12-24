# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Doe contributors
CC = gcc
include $(dir $(lastword $(MAKEFILE_LIST)))../../../build-root.mk
OUT ?= $(DOE_C_TMP)/metal-target
CFLAGS = -std=c11 -O2 -fno-fast-math -ffp-contract=off -frounding-math -Wall -Wextra -Wpedantic -Wconversion -Wshadow -Wstrict-prototypes -Wmissing-prototypes -Wswitch-enum -Werror
include sources.mk
SOURCES = $(METAL_SOURCE_NAMES)
CORE = ../../build/libdoe_compiler_core.a
all: $(OUT)/test_metal $(OUT)/test_images
# Compose the actual compiler closure, including prepared publication, rather
# than a wildcard subset that silently drops its private dependencies.
.PHONY: compiler-core-check
compiler-core-check:
	$(MAKE) -C ../.. CC="$(CC)" build/libdoe_compiler_core.a
$(CORE): | compiler-core-check
.PHONY: all check style clean
$(OUT)/test_metal: $(SOURCES) metal.h private.h ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h ../tests/array_length_source.h ../tests/closure_source.h tests/fixture.h tests/test_metal.c $(CORE) $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $(SOURCES) tests/test_metal.c $(CORE) -lm -o $@
$(OUT)/test_images: $(SOURCES) metal.h private.h ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h ../tests/array_length_source.h ../tests/closure_source.h tests/fixture.h tests/test_images.c $(CORE) $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $(SOURCES) tests/test_images.c $(CORE) -lm -o $@
check: atomic-control binding-work-control all style $(OUT)/test_ir_view $(OUT)/test_closure $(OUT)/test_graphics $(OUT)/test_matrices
	$(OUT)/test_metal
	$(OUT)/test_images
	$(OUT)/test_ir_view
	$(OUT)/test_closure
	$(OUT)/test_graphics
	$(OUT)/test_matrices
style:
	python3 ../../../tools/check_source_size.py $(abspath $(SOURCES) metal.h private.h ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h ../tests/array_length_source.h ../tests/closure_source.h tests/fixture.h tests/test_metal.c tests/test_images.c tests/host/image_control.h tests/host/vector_control.h)
clean:
	rm -f $(OUT)/test_metal $(OUT)/test_images $(OUT)/test_atomics
.PHONY: host-control
host-control: all
	$(OUT)/test_metal $(OUT)/control.metal $(OUT)/aggregate.metal $(OUT)/array_length.metal
	g++ -std=c++17 -O2 -fno-fast-math -ffp-contract=off -Wno-attributes -Itests/host -I$(OUT) tests/host/check_scalar.cpp -o $(OUT)/check_scalar
	$(OUT)/check_scalar

	g++ -std=c++17 -O2 -fno-fast-math -ffp-contract=off -Wno-attributes -Itests/host -I$(OUT) tests/host/check_layout.cpp -o $(OUT)/check_layout
	$(OUT)/check_layout
	$(CXX) -std=c++17 -O2 -fsanitize=undefined -Wno-attributes -Itests/host -I$(OUT) tests/host/check_array_length.cpp -o $(OUT)/check_array_length
	$(OUT)/check_array_length
.PHONY: image-host-control
image-host-control: all
	$(OUT)/test_images $(OUT)/images.metal
	g++ -std=c++17 -O2 -fno-fast-math -ffp-contract=off -Wno-attributes -Itests/host -I$(OUT) tests/host/check_images.cpp -o $(OUT)/check_images
	$(OUT)/check_images
.PHONY: library
library: $(OUT)/libdoe_metal_target.a
$(OUT)/%.o: %.c metal.h private.h ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h ../tests/array_length_source.h ../tests/closure_source.h $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) -c $< -o $@
$(OUT)/libdoe_metal_target.a: $(addprefix $(OUT)/,$(SOURCES:.c=.o))
	ar rcs $@ $^

$(OUT)/test_ir_view: ../tests/test_ir_view.c ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) ../tests/test_ir_view.c -o $@

$(OUT)/test_closure: ../tests/test_closure.c ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) ../tests/test_closure.c -o $@

$(OUT)/test_graphics: $(SOURCES) metal.h private.h ../ir_view.h ../closure.h ../loop_bounds.h ../scratch.h ../stage_view.h ../tests/stage_source.h tests/fixture.h tests/test_graphics.c $(CORE) $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $(SOURCES) tests/test_graphics.c $(CORE) -lm -o $@
.PHONY: graphics-host-control
graphics-host-control: $(OUT)/test_graphics
	$(OUT)/test_graphics $(OUT)/graphics.metal
	$(CXX) -std=c++17 -O2 -fsanitize=undefined -Wno-attributes -Itests/host -I$(OUT) tests/host/check_graphics.cpp -o $(OUT)/check_graphics
	$(OUT)/check_graphics

$(OUT)/test_matrices: $(SOURCES) metal.h private.h ../closure.h ../loop_bounds.h ../scratch.h tests/fixture.h tests/test_matrices.c ../tests/matrix_source.h $(CORE) $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $(SOURCES) tests/test_matrices.c $(CORE) -lm -o $@
.PHONY: matrix-host-control
matrix-host-control: $(OUT)/test_matrices
	$(OUT)/test_matrices $(OUT)/matrices.metal
	$(CXX) -std=c++17 -O2 -fsanitize=undefined -Wno-attributes -Itests/host -I$(OUT) tests/host/check_matrices.cpp -o $(OUT)/check_matrices
	$(OUT)/check_matrices

$(OUT)/test_component_math: $(SOURCES) metal.h private.h tests/fixture.h tests/test_component_math.c ../tests/component_math_source.h $(CORE) $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $(SOURCES) tests/test_component_math.c $(CORE) -lm -o $@
.PHONY: component-math-control
component-math-control: $(OUT)/test_component_math
	$(OUT)/test_component_math $(OUT)/component_math.metal
	$(CXX) -std=c++17 -O2 -fno-fast-math -ffp-contract=off -fsanitize=undefined -Wno-attributes -Itests/host -I$(OUT) tests/host/check_component_math.cpp -o $(OUT)/check_component_math
	$(OUT)/check_component_math

$(OUT)/test_binding_work: $(SOURCES) metal.h private.h tests/test_binding_work.c $(CORE) $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $(SOURCES) tests/test_binding_work.c $(CORE) -lm -o $@
.PHONY: binding-work-control
binding-work-control: $(OUT)/test_binding_work
	$(OUT)/test_binding_work

$(OUT)/test_atomics: $(SOURCES) metal.h private.h tests/fixture.h tests/test_atomics.c $(CORE) $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $(SOURCES) tests/test_atomics.c $(CORE) -lm -o $@
.PHONY: atomic-control atomic-sdk
atomic-control: $(OUT)/test_atomics
	$(OUT)/test_atomics $(OUT)/atomic
atomic-sdk: atomic-control
	python3 tests/atomic_sdk_control.py $(OUT)

# Opt-in emitted-source control; does not bypass the frozen full target checks.
.PHONY: switch-host-control
switch-host-control:
	$(MAKE) -C ../.. build/doe-compiler-c
	mkdir -p $(OUT)
	rm -f $(OUT)/switch_control.metal.tmp
	../../build/doe-compiler-c --shader-path ../tests/switch_source.wgsl --target msl --out $(OUT)/switch_control.metal.tmp
	mv $(OUT)/switch_control.metal.tmp $(OUT)/switch_control.metal
	g++ -std=c++17 -O2 -fno-fast-math -ffp-contract=off -Wno-attributes -fsanitize=undefined -Itests/host -I$(OUT) tests/host/check_switch.cpp -o $(OUT)/check_switch
	$(OUT)/check_switch

$(OUT)/test_workgroup_zero: $(SOURCES) metal.h private.h tests/fixture.h tests/test_workgroup_zero.c $(CORE) $(wildcard ../../src/*.h)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $(SOURCES) tests/test_workgroup_zero.c $(CORE) -lm -o $@
.PHONY: workgroup-zero-control
workgroup-zero-control: $(OUT)/test_workgroup_zero
	$(OUT)/test_workgroup_zero $(OUT)/workgroup-zero
	$(CXX) -std=c++17 -O2 -Wno-attributes -Itests/host $(OUT)/workgroup-zero.cpp -o $(OUT)/workgroup-zero-host
	$(OUT)/workgroup-zero-host
check: workgroup-zero-control
