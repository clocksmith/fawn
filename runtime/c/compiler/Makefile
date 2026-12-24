# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Doe contributors
CC = gcc
CXX = g++
include ../build-root.mk
BROWSER_BUILD ?= $(DOE_C_TMP)/browser-compiler
SHARED_LIBRARY ?= build/libdoe_compiler.so
SHARED_PLATFORM ?= $(shell uname -s)
SHARED_INSTALL_NAME ?= @rpath/$(notdir $(SHARED_LIBRARY))
ifeq ($(SHARED_PLATFORM),Darwin)
SHARED_FLAGS = -dynamiclib -Wl,-install_name,$(SHARED_INSTALL_NAME) -Wl,-exported_symbols_list,$(SHARED_LIBRARY).exports
SHARED_EXPORTS = $(SHARED_LIBRARY).exports
else
SHARED_FLAGS = -shared -Wl,-soname,$(notdir $(SHARED_LIBRARY)) -Wl,--version-script=src/exports.map
SHARED_EXPORTS =
endif
EXTRA_CFLAGS ?=
export TMPDIR := $(CURDIR)/build/tmp
export PYTHONDONTWRITEBYTECODE := 1
CFLAGS = -std=c11 -O2 -fno-fast-math -ffp-contract=off -frounding-math -Wall -Wextra -Wpedantic -Wconversion -Wshadow -Wstrict-prototypes -Wmissing-prototypes -Wswitch-enum -Werror
CXXFLAGS = -std=c++17 -fno-exceptions -fno-rtti -O2 -Wall -Wextra -Wpedantic -Wconversion -Wshadow -Werror
COMPILER_FLAGS_INPUT = '$(CC)' '$(CFLAGS)' '$(EXTRA_CFLAGS)'
# Older make versions compare only whole-second mtimes. A changed command must
# invalidate every shared object even when flags change within that same second.
COMPILER_FLAGS_CHANGED := $(shell printf '%s\n' $(COMPILER_FLAGS_INPUT) | cmp -s - build/compiler.flags || printf '%s' compiler-flags-changed)
include targets/metal/sources.mk
include targets/hlsl/sources.mk
LIB_SOURCES = $(addprefix targets/metal/,$(METAL_SOURCE_NAMES)) $(addprefix targets/hlsl/,$(HLSL_SOURCE_NAMES)) $(shell cat src/sources.txt)
HEADERS = include/doe_compiler_diagnostics.h src/diagnostics_internal.h include/doe_compiler_pool_growth.h src/pointer_lower.h include/doe_compiler_translation.h include/doe_compiler_sampling.h include/doe_compiler_metal_pipeline.h include/doe_compiler_module_specialization.h include/doe_compiler_specialization.h src/override.h src/sources.txt include/doe_compiler_metal.h include/doe_compiler_hlsl.h src/numeric_host.h include/doe_compiler_text.h src/compile_internal.h src/text_internal.h $(wildcard targets/metal/*.h targets/hlsl/*.h targets/*.h) include/doe_compiler_stages.h src/stage.h src/parse_internal.h include/doe_compiler_resources.h include/doe_compiler_features.h include/doe_compiler_module.h src/builtin.h src/spirv_decl.h src/spirv_internal.h include/doe_compiler_typed.h src/sema.h src/numeric.h src/internal.h include/doe_compiler.h include/doe_compiler_v2.h include/doe_compiler_job.h src/cli_json.h src/cli_text.h src/cli_specialization.h
# Private typed layout is consumed by TSIR/DXIL projections as well as core.
HEADERS += $(wildcard include/*.h src/*.h)
SPIRV_VAL ?= spirv-val
CLI_FAULT_FLAGS = -Wl,--wrap=write,--wrap=close,--wrap=link,--wrap=mkstemp,--wrap=malloc,--wrap=free,--wrap=doe_compiler_job_requirements,--wrap=doe_compiler_stage_requirements
.PHONY: all test test-cli-modes test-uniform sanitize sanitize-cli sanitize-uniform clean
# Core consumer checks do not depend on the optional allocating host companion.
# `all` still builds every artifact; host/TSIR keep their own behavioral gates.
.PHONY: compiler-core
all: compiler-core
build/test_prepared: tests/test_prepared.c tests/hlsl_fixture.h tests/metal12_fixture.h build/libdoe_compiler_core.a $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_prepared.c build/libdoe_compiler_core.a -lm -o $@
build/test_prepared_analysis: tests/test_prepared.c tests/hlsl_fixture.h tests/metal12_fixture.h build/libdoe_compiler_core.a $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -DDOE_PREPARED_COUNT_ANALYSES tests/test_prepared.c build/libdoe_compiler_core.a -Wl,--wrap=compiler_analyze,--wrap=fesetenv -lm -o $@
.PHONY: test-prepared test-prepared-analysis
test-prepared: build/test_prepared
	build/test_prepared
test-prepared-analysis: build/test_prepared_analysis
	build/test_prepared_analysis
compiler-core: build/doe-compiler-c build/libdoe_compiler.so build/doe-emit-msl-c build/doe-emit-hlsl-c build/doe-emit-spirv-c
build/doe-emit-msl-c build/doe-emit-hlsl-c build/doe-emit-spirv-c: build/doe-compiler-c
	ln -sf doe-compiler-c $@
build/test_array_length_api: build/libdoe_compiler_core.a tests/test_array_length_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_array_length_api.c build/libdoe_compiler_core.a -lm -o $@
.PHONY: test-array-length
test-array-length: compiler-core build/test_array_length_api
	build/test_array_length_api
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_array_length.py
build/.ready:
	mkdir -p build/tmp build/logs
	touch $@
build/doe-compiler-c: build/libdoe_compiler_core.a src/cli.c src/cli_json.c src/cli_text.c src/cli_specialization.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) src/cli.c src/cli_json.c src/cli_text.c src/cli_specialization.c build/libdoe_compiler_core.a -lm -o $@
build/test_cli_faults: $(LIB_SOURCES) src/cli.c src/cli_json.c src/cli_text.c src/cli_specialization.c tests/cli_io_faults.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(LIB_SOURCES) src/cli.c src/cli_json.c src/cli_text.c src/cli_specialization.c tests/cli_io_faults.c $(CLI_FAULT_FLAGS) -lm -o $@
test-cli-modes: compiler-core build/test_cli_faults
	cd ../../.. && SPIRV_VAL="$(SPIRV_VAL)" python3 -m unittest runtime.c.compiler.tests.test_cli_modes
.PHONY: test-emit-targets
test-emit-targets: compiler-core build/test_cli_faults
	SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_emit_targets.py
$(SHARED_LIBRARY): $(SHARED_EXPORTS) $(LIB_SOURCES) $(HEADERS) targets/metal/sources.mk targets/hlsl/sources.mk src/exports.map
	mkdir -p $(dir $@) $(TMPDIR)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -fPIC $(SHARED_FLAGS) $(LIB_SOURCES) -lm -o $@
$(SHARED_LIBRARY).exports: src/exports.map tools/export_symbols.py
	mkdir -p $(dir $@)
	python3 tools/export_symbols.py src/exports.map > $@.tmp
	mv $@.tmp $@
.PHONY: shared
shared: $(SHARED_LIBRARY)
build/test_api: build/libdoe_compiler_core.a tests/test_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_api.c build/libdoe_compiler_core.a -lm -o $@
build/test_const_assert: build/libdoe_compiler_core.a tests/test_const_assert.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_const_assert.c build/libdoe_compiler_core.a -lm -o $@
build/test_boundaries: build/libdoe_compiler_core.a tests/test_boundaries.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -pthread tests/test_boundaries.c build/libdoe_compiler_core.a -lm -o $@
build/test_constants: build/libdoe_compiler_core.a tests/test_constants.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_constants.c build/libdoe_compiler_core.a -lm -o $@
build/test_expression_api: build/libdoe_compiler_core.a tests/test_expression_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -pthread tests/test_expression_api.c build/libdoe_compiler_core.a -lm -lm -o $@
build/test_control_api: build/libdoe_compiler_core.a tests/test_control_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -pthread tests/test_control_api.c build/libdoe_compiler_core.a -lm -o $@
build/native_consumer: tests/native_consumer.c include/doe_compiler.h build/libdoe_compiler.so | build/.ready
	$(CC) $(CFLAGS) tests/native_consumer.c -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@
build/test_layout: tests/test_layout.c include/doe_compiler.h | build/.ready
	$(CC) $(CFLAGS) tests/test_layout.c -lm -o $@
build/cpp_consumer: tests/cpp_consumer.cpp include/doe_compiler.h build/libdoe_compiler.so | build/.ready
	$(CXX) $(CXXFLAGS) tests/cpp_consumer.cpp -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@
build/interposition_consumer: tests/interposition_consumer.c include/doe_compiler.h build/libdoe_compiler.so | build/.ready
	$(CC) $(CFLAGS) tests/interposition_consumer.c -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -Wl,--export-dynamic -lm -o $@
test: compiler-core build/test_index_guards test-write-marks test-job test-compute test-uniform test-cli-modes build/interposition_consumer build/test_api build/test_const_assert build/test_boundaries build/test_constants build/test_control_api build/test_expression_api build/native_consumer build/test_layout build/cpp_consumer
	build/test_index_guards
	build/test_api
	build/test_const_assert
	build/test_boundaries
	build/test_constants
	build/test_control_api
	build/test_expression_api
	build/test_layout
	build/cpp_consumer
	build/interposition_consumer
	python3 tests/test_exports.py
	build/native_consumer ../../../bench/inference-pipeline/kernels/residual.wgsl
	SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_cli.py
	SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_control.py
	SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_expressions.py
# Instrument the common compiler once; test clients retain their thread flags.
SANITIZE_CFLAGS = $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined
SANITIZE_FLAGS_INPUT = '$(CC)' '$(SANITIZE_CFLAGS)'
SANITIZE_FLAGS_CHANGED := $(shell printf '%s\n' $(SANITIZE_FLAGS_INPUT) | cmp -s - build/sanitize.flags || printf '%s' compiler-flags-changed)
SANITIZE_OBJECTS = $(patsubst %.c,build/sanitize/%.o,$(LIB_SOURCES))
SANITIZE_INVENTORY_CHANGED := $(shell printf '%s\n' $(SANITIZE_OBJECTS) | cmp -s - build/sanitize.sources || printf '%s' compiler-inventory-changed)
SANITIZE_TESTS = test_api test_boundaries test_constants test_control_api test_expression_api
SANITIZE_BINS = $(addprefix build/,$(addsuffix _sanitize,$(SANITIZE_TESTS)))
build/sanitize/%.o: %.c $(HEADERS) Makefile build/sanitize.flags $(SANITIZE_FLAGS_CHANGED) | build/.ready
	mkdir -p $(dir $@)
	$(CC) $(SANITIZE_CFLAGS) -pthread -c $< -o $@
build/libdoe_compiler_sanitize.a: $(SANITIZE_OBJECTS) build/sanitize.sources $(SANITIZE_INVENTORY_CHANGED)
	rm -f $@
	$(AR) rcs $@ $(filter %.o,$^)
build/test_boundaries_sanitize build/test_control_api_sanitize build/test_expression_api_sanitize: SANITIZE_THREAD_FLAGS = -pthread
$(SANITIZE_BINS): build/%_sanitize: tests/%.c build/libdoe_compiler_sanitize.a $(HEADERS) $(wildcard tests/*.h) Makefile
	$(CC) $(SANITIZE_CFLAGS) $(SANITIZE_THREAD_FLAGS) $< build/libdoe_compiler_sanitize.a -lm -o $@
sanitize: $(SANITIZE_BINS)
	@for test in $(SANITIZE_BINS); do \
		ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 $$test || exit 1; \
	done
build/sanitize.flags: compiler-inventory-force | build/.ready
	@printf '%s\n' $(SANITIZE_FLAGS_INPUT) > $@.tmp; cmp -s $@.tmp $@ || mv $@.tmp $@; rm -f $@.tmp
build/sanitize.sources: compiler-inventory-force | build/.ready
	@printf '%s\n' $(SANITIZE_OBJECTS) > $@.tmp; cmp -s $@.tmp $@ || mv $@.tmp $@; rm -f $@.tmp
sanitize-cli: | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) src/cli.c src/cli_json.c src/cli_text.c src/cli_specialization.c -lm -o build/doe-compiler-c-sanitize
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) src/cli.c src/cli_json.c src/cli_text.c src/cli_specialization.c tests/cli_io_faults.c $(CLI_FAULT_FLAGS) -lm -o build/test_cli_faults_sanitize
	cd ../../.. && ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c-sanitize" DOE_COMPILER_FAULT_CLI="$(CURDIR)/build/test_cli_faults_sanitize" SPIRV_VAL="$(SPIRV_VAL)" python3 -m unittest runtime.c.compiler.tests.test_cli_modes
clean:
	rm -rf build

BROWSER_JOB_SOURCES = src/rewrite.c browser/job.c
build/doe-emit-wgsl-c: build/libdoe_compiler_core.a $(BROWSER_JOB_SOURCES) browser/emit_wgsl.c $(HEADERS) src/rewrite.h browser/job.h | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $(BROWSER_JOB_SOURCES) browser/emit_wgsl.c build/libdoe_compiler_core.a -lm -o $@
build/test_browser_rewrite: build/libdoe_compiler_core.a $(BROWSER_JOB_SOURCES) tests/test_browser_rewrite.c $(HEADERS) src/rewrite.h browser/job.h | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $(BROWSER_JOB_SOURCES) tests/test_browser_rewrite.c build/libdoe_compiler_core.a -lm -o $@
.PHONY: test-browser sanitize-browser browser-wasm browser-wasm-path test-browser-wasm
test-browser: build/test_browser_rewrite build/doe-emit-wgsl-c
	build/test_browser_rewrite
	python3 tests/test_emit_wgsl.py
sanitize-browser: | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer $(LIB_SOURCES) $(BROWSER_JOB_SOURCES) tests/test_browser_rewrite.c -lm -o build/test_browser_rewrite_sanitize
	ASAN_OPTIONS=detect_leaks=1:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_browser_rewrite_sanitize
browser-wasm:
	python3 tools/build_browser.py --output '$(BROWSER_BUILD)/doe-wgsl.wasm'
browser-wasm-path:
	@printf '%s\n' '$(BROWSER_BUILD)/doe-wgsl.wasm'
test-browser-wasm: browser-wasm
	node tests/test_browser_wasm.mjs '$(BROWSER_BUILD)/doe-wgsl.wasm'
	DOE_BROWSER_COMPILER_WASM='$(BROWSER_BUILD)/doe-wgsl.wasm' node ../../../packages/doe-gpu/test/unit/browser-compiler.test.js

build/test_uniform_api: build/libdoe_compiler_core.a tests/test_uniform_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -pthread tests/test_uniform_api.c build/libdoe_compiler_core.a -lm -o $@
build/cpp_consumer_v2: tests/cpp_consumer_v2.cpp include/doe_compiler_v2.h build/libdoe_compiler.so | build/.ready
	$(CXX) $(CXXFLAGS) tests/cpp_consumer_v2.cpp -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@
test-uniform: compiler-core build/test_uniform_api build/cpp_consumer_v2 build/native_consumer_v2 build/test_layout_v2
	build/test_uniform_api
	build/cpp_consumer_v2
	build/test_layout_v2
	build/native_consumer_v2 ../../../bench/kernels/package_vector_scale_add.wgsl
	SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_uniforms.py
sanitize-uniform: | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined -pthread $(LIB_SOURCES) tests/test_uniform_api.c -lm -o build/test_uniform_api_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_uniform_api_sanitize

build/native_consumer_v2: tests/native_consumer_v2.c include/doe_compiler_v2.h build/libdoe_compiler.so | build/.ready
	$(CC) $(CFLAGS) tests/native_consumer_v2.c -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@
build/test_layout_v2: tests/test_layout_v2.c include/doe_compiler_v2.h | build/.ready
	$(CC) $(CFLAGS) tests/test_layout_v2.c -lm -o $@

.PHONY: test-compute
test-compute: compiler-core build/test_compute_api
	build/test_compute_api
	cd ../../.. && SPIRV_VAL="$(SPIRV_VAL)" python3 -m unittest runtime.c.compiler.tests.test_compute

build/test_index_guards: build/libdoe_compiler_core.a tests/test_index_guards.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_index_guards.c build/libdoe_compiler_core.a -lm -o $@
build/test_compute_api: build/libdoe_compiler_core.a tests/test_compute_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -pthread tests/test_compute_api.c build/libdoe_compiler_core.a -lm -o $@
.PHONY: sanitize-compute
sanitize-compute: | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined -pthread $(LIB_SOURCES) tests/test_compute_api.c -lm -o build/test_compute_api_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_compute_api_sanitize

	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) src/cli.c src/cli_json.c src/cli_text.c src/cli_specialization.c -lm -o build/doe-compiler-c-compute-sanitize
	cd ../../.. && ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c-compute-sanitize" SPIRV_VAL="$(SPIRV_VAL)" python3 -m unittest runtime.c.compiler.tests.test_compute

.PHONY: test-job sanitize-job
build/test_job_api: build/libdoe_compiler_core.a tests/test_job_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -pthread tests/test_job_api.c build/libdoe_compiler_core.a -lm -o $@
test-job: compiler-core build/test_job_api build/cpp_consumer_job
	build/cpp_consumer_job
	build/test_job_api
	SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_job.py
sanitize-job: | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined -pthread $(LIB_SOURCES) tests/test_job_api.c -lm -o build/test_job_api_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_job_api_sanitize
build/cpp_consumer_job: tests/cpp_consumer_job.cpp include/doe_compiler_job.h build/libdoe_compiler.so | build/.ready
	$(CXX) $(CXXFLAGS) tests/cpp_consumer_job.cpp -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@

.PHONY: test-scalar sanitize-scalar
build/test_scalar_api: $(LIB_SOURCES) tests/test_scalar_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(LIB_SOURCES) tests/test_scalar_api.c -Wl,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $@
build/test_numeric_values: src/numeric.c src/numeric_half.c src/numeric_bits.c src/numeric_math.c src/numeric_environment.c tests/test_numeric_values.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) -pthread src/numeric.c src/numeric_half.c src/numeric_bits.c src/numeric_math.c src/numeric_environment.c tests/test_numeric_values.c -lm -o $@
test-scalar: compiler-core build/test_scalar_api build/test_numeric_values
	build/test_scalar_api
	build/test_numeric_values
	SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_scalar_numeric.py
sanitize-scalar: | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) tests/test_scalar_api.c -Wl,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o build/test_scalar_api_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_scalar_api_sanitize

.PHONY: test-functions sanitize-functions
build/test_function_api: tests/test_function_api.c $(HEADERS) build/libdoe_compiler.so | build/.ready
	$(CC) $(CFLAGS) tests/test_function_api.c -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@
test-functions: compiler-core build/test_function_api
	build/test_function_api
	SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_functions.py
sanitize-functions: | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) src/cli.c src/cli_json.c src/cli_text.c src/cli_specialization.c -lm -o build/doe-compiler-c-functions-sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c-functions-sanitize" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_functions.py

# Current owner-focused developer checks. Historical aggregate targets and
# independently sealed acceptance remain separate and unchanged.
.PHONY: test-numeric-builtins
build/test_m12_numeric: src/numeric.c src/numeric_half.c src/numeric_bits.c src/numeric_math.c src/numeric_environment.c tests/test_m12_numeric.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) src/numeric.c src/numeric_half.c src/numeric_bits.c src/numeric_math.c src/numeric_environment.c tests/test_m12_numeric.c -lm -o $@
test-numeric-builtins: compiler-core build/test_m12_numeric build/test_m12_api
	build/test_m12_numeric
	build/test_m12_api
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_m12_builtins.py

build/test_m12_api: build/libdoe_compiler_core.a tests/test_m12_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -pthread tests/test_m12_api.c build/libdoe_compiler_core.a -lm -o $@

.PHONY: test-module
build/test_m13_module: build/libdoe_compiler_core.a tests/test_m13_module.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_m13_module.c build/libdoe_compiler_core.a -lm -o $@
build/test_m13_cpp: tests/test_m13_cpp.cpp $(HEADERS) build/libdoe_compiler.so | build/.ready
	$(CXX) $(CXXFLAGS) tests/test_m13_cpp.cpp -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@
test-module: compiler-core build/test_m13_module build/test_m13_cpp
	build/test_m13_module
	build/test_m13_cpp
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_m13_modules.py

.PHONY: test-subgroups
build/test_subgroup_api: build/libdoe_compiler_core.a tests/test_subgroup_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_subgroup_api.c build/libdoe_compiler_core.a -lm -o $@
test-subgroups: compiler-core build/test_subgroup_api
	build/test_subgroup_api
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_subgroups.py
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_subgroup_return_dependencies.py

.PHONY: test-resources
build/test_resource_api: build/libdoe_compiler_core.a tests/test_resource_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_resource_api.c build/libdoe_compiler_core.a -lm -o $@
build/test_resources_cpp: tests/test_resources_cpp.cpp include/doe_compiler_resources.h build/libdoe_compiler.so | build/.ready
	$(CXX) $(CXXFLAGS) tests/test_resources_cpp.cpp -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -o $@
test-resources: compiler-core build/test_resource_api build/test_resources_cpp
	build/test_resource_api
	build/test_resources_cpp
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_images.py

.PHONY: test-stages
build/test_stage_api: build/libdoe_compiler_core.a tests/test_stage_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_stage_api.c build/libdoe_compiler_core.a -lm -o $@
build/test_stages_cpp: tests/test_stages_cpp.cpp $(HEADERS) build/libdoe_compiler.so | build/.ready
	$(CXX) $(CXXFLAGS) tests/test_stages_cpp.cpp -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -o $@
test-stages: compiler-core build/test_stage_api build/test_stages_cpp
	build/test_stage_api
	build/test_stages_cpp
	cd tests && DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 -m unittest test_stages test_compute_inputs test_large_modules test_loop_bounds

# ABI8 uses the existing stage front door, with an explicit matrix schema.
build/test_matrix_api: build/libdoe_compiler_core.a tests/test_matrix_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_matrix_api.c build/libdoe_compiler_core.a -lm -o $@
build/test_matrix_cpp: tests/test_matrix_cpp.cpp $(HEADERS) build/libdoe_compiler.so | build/.ready
	$(CXX) $(CXXFLAGS) tests/test_matrix_cpp.cpp -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@
test-matrices: build/test_matrix_api build/test_matrix_cpp build/doe-compiler-c
	build/test_matrix_api
	build/test_matrix_cpp
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" PYTHONPATH=tests python3 tests/test_matrices.py
.PHONY: test-matrices

build/test_library_module: build/libdoe_compiler_core.a tests/test_library_module.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_library_module.c build/libdoe_compiler_core.a -lm -o $@
test-library-modules: build/test_library_module
	build/test_library_module
.PHONY: test-library-modules

test-discard: build/doe-compiler-c
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_discard.py
.PHONY: test-discard


build/test_atomic_api: build/libdoe_compiler_core.a tests/test_atomic_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_atomic_api.c build/libdoe_compiler_core.a -lm -o $@
test-atomics: build/doe-compiler-c build/test_atomic_api test-atomic-cpp
	build/test_atomic_api
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_atomics.py
.PHONY: test-atomics

.PHONY: test-pointers
test-pointers: build/doe-compiler-c build/test_pointer_api ../../../bench/kernels/monte_carlo_paths_fixed_samples.wgsl
	build/test_pointer_api
	DOE_COMPILER_CLI="$(abspath build/doe-compiler-c)" SPIRV_VAL="$(SPIRV_VAL)" python3 -m unittest discover -s tests -p test_pointers.py -v
build/test_pointer_api: tests/test_pointer_api.c build/libdoe_compiler_core.a $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_pointer_api.c build/libdoe_compiler_core.a -lm -o $@

.PHONY: print-library-sources
print-library-sources:
	@echo $(LIB_SOURCES)

.PHONY: test-text
test-text: build/test_text_api build/test_text_failure build/test_text_abi test-phony
	build/test_text_api build/text_control.metal
	build/test_text_failure
	build/test_text_abi
	$(CXX) -std=c++17 -O2 -fsanitize=undefined -Wno-attributes -Itargets/metal/tests/host -Ibuild tests/test_text_host.cpp -o build/test_text_host
	build/test_text_host
build/test_text_api: build/libdoe_compiler_core.a $(HEADERS) tests/test_text_api.c | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_text_api.c build/libdoe_compiler_core.a -lm -o $@
build/test_text_failure: $(LIB_SOURCES) $(HEADERS) tests/test_text_failure.c tests/metal12_fixture.h tests/hlsl_fixture.h | build/.ready
	$(CC) $(CFLAGS) $(LIB_SOURCES) tests/test_text_failure.c -Wl,--wrap=fesetenv -lm -o $@
build/test_text_abi: build/libdoe_compiler.so include/doe_compiler_text.h tests/test_text_abi.cpp | build/.ready
	$(CXX) $(CXXFLAGS) tests/test_text_abi.cpp -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -o $@

# Public HLSL consumer checks use the exact selected compiler artifact on either
# native shared-library platform; they do not invoke DXC or a GPU.
TEXT_TEST_BUILD ?= build
.PHONY: test-hlsl-text
test-hlsl-text: $(TEXT_TEST_BUILD)/test_hlsl_api $(TEXT_TEST_BUILD)/test_hlsl_abi
	$(TEXT_TEST_BUILD)/test_hlsl_api
	$(TEXT_TEST_BUILD)/test_hlsl_abi
$(TEXT_TEST_BUILD)/test_hlsl_api: tests/test_hlsl_api.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_hlsl_api.c $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
$(TEXT_TEST_BUILD)/test_hlsl_abi: tests/test_hlsl_abi.cpp tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $(EXTRA_CFLAGS) tests/test_hlsl_abi.cpp $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -o $@

build/test_component_math_api: build/libdoe_compiler_core.a tests/test_component_math_api.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_component_math_api.c build/libdoe_compiler_core.a -lm -o $@
.PHONY: test-component-math
test-component-math: compiler-core build/test_component_math_api
	build/test_component_math_api
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_component_math.py
	python3 tests/test_export_symbols.py

.PHONY: test-type-aliases test-workgroup-types
build/test_alias_workgroup_api: build/libdoe_compiler_core.a $(HEADERS) tests/test_alias_workgroup_api.c | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_alias_workgroup_api.c build/libdoe_compiler_core.a -lm -o $@
test-type-aliases: build/doe-compiler-c build/test_alias_workgroup_api
	build/test_alias_workgroup_api
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_type_aliases.py
test-workgroup-types: build/doe-compiler-c
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_workgroup_types.py
.PHONY: sanitize-type-aliases
sanitize-type-aliases: | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) tests/test_alias_workgroup_api.c -lm -o build/test_alias_workgroup_api_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_alias_workgroup_api_sanitize

ENVIRONMENT_FAULT_FLAGS = -Wl,--wrap=fegetenv,--wrap=fegetround,--wrap=feholdexcept,--wrap=fesetround,--wrap=feclearexcept,--wrap=fetestexcept,--wrap=fesetenv
build/test_numeric_environment: src/numeric_environment.c tests/test_numeric_environment.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) src/numeric_environment.c tests/test_numeric_environment.c $(ENVIRONMENT_FAULT_FLAGS) -lm -o $@
.PHONY: test-numeric-environment
test-numeric-environment: build/test_numeric_environment build/test_numeric_values
	build/test_numeric_environment
	build/test_numeric_values
	python3 tests/test_numeric_host.py

# Ordinary shared-library consumers, independently runnable on native hosts.
CONSUMER_BUILD ?= build
CONSUMER_COMPILER_LINK = $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY)))
.PHONY: test-atomic-cpp test-phony test-consumers
test-consumers: test-atomic-cpp test-phony
test-atomic-cpp: $(CONSUMER_BUILD)/test_atomic_cpp
	$(CONSUMER_BUILD)/test_atomic_cpp
test-phony: $(CONSUMER_BUILD)/test_phony_api
	$(CONSUMER_BUILD)/test_phony_api
$(CONSUMER_BUILD)/test_atomic_cpp: tests/test_atomic_cpp.cpp $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $(EXTRA_CFLAGS) tests/test_atomic_cpp.cpp $(CONSUMER_COMPILER_LINK) -o $@
$(CONSUMER_BUILD)/test_phony_api: tests/test_phony_api.c $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_phony_api.c $(CONSUMER_COMPILER_LINK) -lm -o $@

# Runtime controls are opt-in and require a named software ICD. The backend
# owns compilation of its archive; this owner links only its public boundary.
VULKAN_BUILD ?= $(abspath $(CONSUMER_BUILD)/vulkan)
VULKAN_CONSUMER_DEPS = ../backends/vulkan/Makefile $(wildcard ../backends/vulkan/src/*.c ../backends/vulkan/src/*.h ../backends/vulkan/include/*.h) ../common/include/doe_copy_footprint.h
$(VULKAN_BUILD)/libdoe_vk.a: $(VULKAN_CONSUMER_DEPS)
	$(MAKE) -C ../backends/vulkan all OUT="$(abspath $(VULKAN_BUILD))" CC="$(CC)"
$(CONSUMER_BUILD)/test_atomic_vulkan: tests/test_atomic_vulkan.c $(HEADERS) $(SHARED_LIBRARY) $(VULKAN_BUILD)/libdoe_vk.a $(VULKAN_CONSUMER_DEPS)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Iinclude -I../backends/vulkan/include tests/test_atomic_vulkan.c $(VULKAN_BUILD)/libdoe_vk.a $(CONSUMER_COMPILER_LINK) -ldl -o $@
$(CONSUMER_BUILD)/test_pointer_vulkan: tests/test_pointer_vulkan.c $(HEADERS) $(SHARED_LIBRARY) $(VULKAN_BUILD)/libdoe_vk.a $(VULKAN_CONSUMER_DEPS)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Iinclude -I../backends/vulkan/include tests/test_pointer_vulkan.c $(VULKAN_BUILD)/libdoe_vk.a $(CONSUMER_COMPILER_LINK) -ldl -o $@
.PHONY: require-software-vulkan test-atomic-vulkan test-pointer-vulkan test-cpu-vulkan
require-software-vulkan:
	@if [ ! -f "$(SOFTWARE_VULKAN_ICD)" ]; then echo "Set SOFTWARE_VULKAN_ICD to an existing CPU Vulkan ICD JSON file" >&2; exit 1; fi
test-atomic-vulkan: require-software-vulkan $(CONSUMER_BUILD)/test_atomic_vulkan tests/atomic_operations.wgsl ../../../bench/kernels/workgroup_atomic.wgsl
	VK_ICD_FILENAMES="$(abspath $(SOFTWARE_VULKAN_ICD))" $(CONSUMER_BUILD)/test_atomic_vulkan "$(abspath tests/atomic_operations.wgsl)" "$(abspath ../../../bench/kernels/workgroup_atomic.wgsl)" --allow-software
test-pointer-vulkan: require-software-vulkan $(CONSUMER_BUILD)/test_pointer_vulkan tests/pointer_operations.wgsl
	VK_ICD_FILENAMES="$(abspath $(SOFTWARE_VULKAN_ICD))" $(CONSUMER_BUILD)/test_pointer_vulkan "$(abspath tests/pointer_operations.wgsl)" --allow-software
test-cpu-vulkan: test-atomic-vulkan test-pointer-vulkan

# Standalone standard uniform layout opt-in controls; native policy is separate.
.PHONY: test-uniform-standard test-uniform-standard-vulkan
$(CONSUMER_BUILD)/test_uniform_standard: tests/test_uniform_standard.c tests/uniform_standard_fixture.h tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(CONSUMER_COMPILER_LINK) -lm -o $@
test-uniform-standard: $(CONSUMER_BUILD)/test_uniform_standard
	$(CONSUMER_BUILD)/test_uniform_standard
$(CONSUMER_BUILD)/test_uniform_standard_vulkan: tests/test_uniform_standard_vulkan.c tests/uniform_standard_fixture.h tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) $(VULKAN_BUILD)/libdoe_vk.a $(VULKAN_CONSUMER_DEPS)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -I../backends/vulkan/include $< $(VULKAN_BUILD)/libdoe_vk.a $(CONSUMER_COMPILER_LINK) -ldl -lm -o $@
# Supply artifacts emitted by test_uniform_standard; never replace retained evidence.
test-uniform-standard-vulkan: require-software-vulkan $(CONSUMER_BUILD)/test_uniform_standard_vulkan
	VK_ICD_FILENAMES="$(abspath $(SOFTWARE_VULKAN_ICD))" $(CONSUMER_BUILD)/test_uniform_standard_vulkan "$(UNIFORM_STANDARD_ARTIFACTS)"
.PHONY: test-uniform-standard-host
test-uniform-standard-host: tests/test_uniform_standard_host.cpp
	mkdir -p $(CONSUMER_BUILD)
	@test -n "$(UNIFORM_STANDARD_ARTIFACTS)" || { echo "Set UNIFORM_STANDARD_ARTIFACTS to newly emitted controls" >&2; exit 1; }
	$(CXX) -std=c++17 -O2 -fsanitize=undefined -Wno-attributes -Itargets/metal/tests/host -I"$(UNIFORM_STANDARD_ARTIFACTS)" $< -o $(CONSUMER_BUILD)/test_uniform_standard_host
	$(CONSUMER_BUILD)/test_uniform_standard_host

.PHONY: test-metal-entry-text test-metal-entry-host
.PHONY: test-reflect test-reflect-vulkan
# Opt-in write marks (src/spirv_marks.c): hidden binding, refusals and
# spirv-val of the marked modules; execution is native check-snapshot.
$(CONSUMER_BUILD)/test_write_marks: tests/test_write_marks.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(CONSUMER_COMPILER_LINK) -o $@
test-write-marks: $(CONSUMER_BUILD)/test_write_marks
	rm -rf $(CONSUMER_BUILD)/write-marks && mkdir -p $(CONSUMER_BUILD)/write-marks
	$(CONSUMER_BUILD)/test_write_marks $(CONSUMER_BUILD)/write-marks
	for module in $(CONSUMER_BUILD)/write-marks/*.spv; do $(SPIRV_VAL) --target-env vulkan1.1 $$module || exit 1; done
$(CONSUMER_BUILD)/test_reflect: tests/test_reflect.c tests/reflect_fixture.h tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(CONSUMER_COMPILER_LINK) -lm -o $@
test-reflect: $(CONSUMER_BUILD)/test_reflect
	$(CONSUMER_BUILD)/test_reflect
$(CONSUMER_BUILD)/test_reflect_vulkan: tests/test_reflect_vulkan.c tests/reflect_fixture.h $(HEADERS) $(SHARED_LIBRARY) $(VULKAN_BUILD)/libdoe_vk.a $(VULKAN_CONSUMER_DEPS)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -I../backends/vulkan/include $< $(VULKAN_BUILD)/libdoe_vk.a $(CONSUMER_COMPILER_LINK) -ldl -o $@
test-reflect-vulkan: require-software-vulkan $(CONSUMER_BUILD)/test_reflect_vulkan
	VK_ICD_FILENAMES="$(abspath $(SOFTWARE_VULKAN_ICD))" $(CONSUMER_BUILD)/test_reflect_vulkan "$(REFLECT_SPIRV)"
.PHONY: test-geometric test-geometric-vulkan
$(CONSUMER_BUILD)/test_geometric: tests/test_geometric.c tests/geometric_fixture.h tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(CONSUMER_COMPILER_LINK) -lm -o $@
test-geometric: $(CONSUMER_BUILD)/test_geometric
	$(CONSUMER_BUILD)/test_geometric
$(CONSUMER_BUILD)/test_geometric_vulkan: tests/test_geometric_vulkan.c tests/geometric_fixture.h $(HEADERS) $(SHARED_LIBRARY) $(VULKAN_BUILD)/libdoe_vk.a $(VULKAN_CONSUMER_DEPS)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -I../backends/vulkan/include $< $(VULKAN_BUILD)/libdoe_vk.a $(CONSUMER_COMPILER_LINK) -ldl -o $@
test-geometric-vulkan: require-software-vulkan $(CONSUMER_BUILD)/test_geometric_vulkan
	VK_ICD_FILENAMES="$(abspath $(SOFTWARE_VULKAN_ICD))" $(CONSUMER_BUILD)/test_geometric_vulkan "$(GEOMETRIC_SPIRV)"
test-metal-entry-text: $(TEXT_TEST_BUILD)/test_metal12 $(TEXT_TEST_BUILD)/test_metal12_abi
	$(TEXT_TEST_BUILD)/test_metal12
	$(TEXT_TEST_BUILD)/test_metal12_abi
$(TEXT_TEST_BUILD)/test_metal12: tests/test_metal12.c tests/metal12_fixture.h tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
$(TEXT_TEST_BUILD)/test_metal12_abi: tests/test_metal12_abi.cpp tests/metal12_fixture.h tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY)
	mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -o $@
test-metal-entry-host: tests/test_metal12_host.cpp
	@test -n "$(METAL_ENTRY_ARTIFACTS)" || { echo "Set METAL_ENTRY_ARTIFACTS to newly emitted controls" >&2; exit 1; }
	mkdir -p $(TEXT_TEST_BUILD)
	$(CXX) -std=c++17 -O2 -fsanitize=undefined -Wno-attributes -Itargets/metal/tests/host -I"$(METAL_ENTRY_ARTIFACTS)" $< -o $(TEXT_TEST_BUILD)/test_metal12_host
	$(TEXT_TEST_BUILD)/test_metal12_host

build/test_overrides: build/libdoe_compiler_core.a tests/test_overrides.c tests/hlsl_fixture.h $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_overrides.c build/libdoe_compiler_core.a -lm -o $@
.PHONY: test-overrides
test-overrides: build/test_overrides
	build/test_overrides

build/test_specialization: build/libdoe_compiler_core.a tests/test_specialization.c tests/hlsl_fixture.h tests/packed_integer_fixture.h tests/integer_bits_fixture.h tests/float_math_fixture.h tests/bitfield_fixture.h $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_specialization.c build/libdoe_compiler_core.a -lm -o $@
.PHONY: test-specialization
test-specialization: build/test_specialization
	build/test_specialization

build/test_overrides_sanitize: $(LIB_SOURCES) tests/test_overrides.c tests/hlsl_fixture.h $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) tests/test_overrides.c -lm -o $@
build/test_specialization_sanitize: $(LIB_SOURCES) tests/test_specialization.c tests/hlsl_fixture.h tests/packed_integer_fixture.h tests/integer_bits_fixture.h tests/float_math_fixture.h tests/bitfield_fixture.h $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) tests/test_specialization.c -lm -o $@
.PHONY: sanitize-overrides
sanitize-overrides: build/test_overrides_sanitize build/test_specialization_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_overrides_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_specialization_sanitize

build/cpp_consumer_specialization: tests/cpp_consumer_specialization.cpp include/doe_compiler_specialization.h build/libdoe_compiler.so | build/.ready
	$(CXX) $(CXXFLAGS) $< -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@
.PHONY: test-specialization-library
test-specialization-library: build/cpp_consumer_specialization
	build/cpp_consumer_specialization

build/test_all_any: build/libdoe_compiler_core.a tests/test_all_any.c tests/hlsl_fixture.h tests/all_any_retained.wgsl tests/all_any_cases.wgsl $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_all_any.c build/libdoe_compiler_core.a -lm -o $@
build/test_all_any_sanitize: $(LIB_SOURCES) tests/test_all_any.c tests/hlsl_fixture.h tests/all_any_retained.wgsl tests/all_any_cases.wgsl $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) tests/test_all_any.c -lm -o $@
.PHONY: all-any-check sanitize-all-any
all-any-check: build/test_all_any
	build/test_all_any
sanitize-all-any: build/test_all_any_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_all_any_sanitize
build/test_implicit_sampling: build/libdoe_compiler_core.a tests/test_implicit_sampling.c tests/hlsl_fixture.h tests/implicit_sampling.wgsl tests/implicit_sample_compute_retained.wgsl tests/implicit_compare_compute_retained.wgsl $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_implicit_sampling.c build/libdoe_compiler_core.a -lm -o $@
build/test_implicit_sampling_sanitize: $(LIB_SOURCES) tests/test_implicit_sampling.c tests/hlsl_fixture.h tests/implicit_sampling.wgsl tests/implicit_sample_compute_retained.wgsl tests/implicit_compare_compute_retained.wgsl $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) tests/test_implicit_sampling.c -lm -o $@
.PHONY: implicit-sampling-check sanitize-implicit-sampling
implicit-sampling-check: build/test_implicit_sampling
	build/test_implicit_sampling
sanitize-implicit-sampling: build/test_implicit_sampling_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_implicit_sampling_sanitize
build/test_depth_sampling: build/libdoe_compiler_core.a tests/test_depth_sampling.c tests/hlsl_fixture.h tests/depth_sampling.wgsl $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_depth_sampling.c build/libdoe_compiler_core.a -lm -o $@
build/test_depth_sampling_sanitize: $(LIB_SOURCES) tests/test_depth_sampling.c tests/hlsl_fixture.h tests/depth_sampling.wgsl $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) tests/test_depth_sampling.c -lm -o $@
.PHONY: depth-sampling-check sanitize-depth-sampling
depth-sampling-check: build/test_depth_sampling
	build/test_depth_sampling
sanitize-depth-sampling: build/test_depth_sampling_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_depth_sampling_sanitize
build/test_select: build/libdoe_compiler_core.a tests/test_select.c tests/hlsl_fixture.h tests/select_retained.wgsl tests/select_cases.wgsl $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_select.c build/libdoe_compiler_core.a -lm -o $@
build/test_select_sanitize: $(LIB_SOURCES) tests/test_select.c tests/hlsl_fixture.h tests/select_retained.wgsl tests/select_cases.wgsl $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined $(LIB_SOURCES) tests/test_select.c -lm -o $@
.PHONY: test-select sanitize-select
test-select: build/test_select
	build/test_select
sanitize-select: build/test_select_sanitize
	ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 build/test_select_sanitize

.PHONY: test-private-module
build/test_private_module: tests/test_private_module.c build/libdoe_compiler.so $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) tests/test_private_module.c -Lbuild -ldoe_compiler -Wl,-rpath,'$$ORIGIN' -lm -o $@
test-private-module: build/test_private_module
	build/test_private_module

.PHONY: test-module-specialization-vulkan
$(CONSUMER_BUILD)/test_module_specialization_vulkan: tests/test_module_specialization_vulkan.c $(VULKAN_BUILD)/libdoe_vk.a $(VULKAN_CONSUMER_DEPS)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -I../backends/vulkan/include $< $(VULKAN_BUILD)/libdoe_vk.a -ldl -o $@
test-module-specialization-vulkan: require-software-vulkan $(CONSUMER_BUILD)/test_module_specialization_vulkan
	@test -n "$(MODULE_SPECIALIZATION_SPIRV)" || { echo "Set MODULE_SPECIALIZATION_SPIRV to the fresh mixed-entry module" >&2; exit 1; }
	VK_ICD_FILENAMES="$(abspath $(SOFTWARE_VULKAN_ICD))" $(CONSUMER_BUILD)/test_module_specialization_vulkan "$(MODULE_SPECIALIZATION_SPIRV)"

.PHONY: test-metal-pipeline
build/test_metal_pipeline: tests/test_metal_pipeline.c tests/metal12_fixture.h tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
test-metal-pipeline: build/test_metal_pipeline
	build/test_metal_pipeline $(METAL_PIPELINE_ARTIFACTS)

.PHONY: test-f16
build/test_f16: build/libdoe_compiler_core.a tests/test_f16.c $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_f16.c build/libdoe_compiler_core.a -lm -o $@
test-f16: build/doe-compiler-c build/test_f16
	build/test_f16
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_f16.py

.PHONY: test-sampling
build/test_sampling: build/libdoe_compiler_core.a tests/test_sampling.c tests/hlsl_fixture.h $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) tests/test_sampling.c build/libdoe_compiler_core.a -lm -o $@
test-sampling: build/test_sampling
	build/test_sampling

.PHONY: test-decompose
test-decompose: build/doe-compiler-c
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_decompose.py

.PHONY: test-native-builtins
test-native-builtins: build/doe-compiler-c
	SPIRV_VAL='$(SPIRV_VAL)' python3 tests/test_native_builtins.py

.PHONY: test-translation
build/test_hlsl_profile: tests/test_hlsl_profile.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
.PHONY: test-hlsl-profile
test-hlsl-profile: build/test_hlsl_profile
	build/test_hlsl_profile
build/test_translation: tests/test_translation.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
test-translation: build/test_translation
	build/test_translation

.PHONY: test-hlsl-raw
build/test_hlsl_raw: tests/test_hlsl_raw.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
test-hlsl-raw: build/test_hlsl_raw
	build/test_hlsl_raw

.PHONY: test-language-aliases
test-language-aliases: build/doe-compiler-c
	SPIRV_VAL='$(SPIRV_VAL)' python3 tests/test_language_aliases.py

.PHONY: test-source-inventory
test-source-inventory:
	python3 -m unittest discover -s tools -p 'test_source_inventory.py' -v

.PHONY: test-half-interfaces
build/test_half_interfaces: tests/test_half_interfaces.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
test-half-interfaces: build/test_half_interfaces
	build/test_half_interfaces

.PHONY: test-pointer-specialization
build/test_pointer_specialization: tests/test_pointer_specialization.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
test-pointer-specialization: build/test_pointer_specialization
	build/test_pointer_specialization

.PHONY: test-hlsl-draw-offsets
build/test_hlsl_draw_offsets: tests/test_hlsl_draw_offsets.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
test-hlsl-draw-offsets: build/test_hlsl_draw_offsets
	build/test_hlsl_draw_offsets

.PHONY: test-global-pointers
test-global-pointers: compiler-core
	PYTHONDONTWRITEBYTECODE=1 python3 tests/test_global_pointers.py

.PHONY: test-hlsl-immediate
build/test_hlsl_immediate: tests/test_hlsl_immediate.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
test-hlsl-immediate: build/test_hlsl_immediate
	build/test_hlsl_immediate

.PHONY: test-pointer-uniformity
test-pointer-uniformity: compiler-core
	PYTHONDONTWRITEBYTECODE=1 python3 tests/test_pointer_uniformity.py

.PHONY: test-feature-admission test-pointer-uniformity-capacity
build/test_feature_admission: tests/test_feature_admission.c tests/hlsl_fixture.h build/libdoe_compiler.so
	$(CC) $(CFLAGS) $< $(CURDIR)/build/libdoe_compiler.so -Wl,-rpath,$(CURDIR)/build -lm -o $@
test-feature-admission: build/test_feature_admission
	$<
build/test_pointer_uniformity_capacity: tests/test_pointer_uniformity_capacity.c tests/hlsl_fixture.h build/libdoe_compiler.so
	$(CC) $(CFLAGS) $< $(CURDIR)/build/libdoe_compiler.so -Wl,-rpath,$(CURDIR)/build -lm -o $@
test-pointer-uniformity-capacity: build/test_pointer_uniformity_capacity
	$<

build/test_external_handles: tests/test_external_handles.c tests/hlsl_fixture.h $(HEADERS) $(SHARED_LIBRARY) | build/.ready
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $< $(abspath $(SHARED_LIBRARY)) -Wl,-rpath,$(abspath $(dir $(SHARED_LIBRARY))) -lm -o $@
.PHONY: test-external-handles
test-external-handles: build/test_external_handles
	build/test_external_handles

.PHONY: test-switch
test-switch: compiler-core
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_switch.py

build/test_cli_capacity: tests/test_cli_capacity.c include/doe_compiler_pool_growth.h | build/.ready
	$(CC) $(CFLAGS) $< -o $@
.PHONY: test-cli-growth
test-cli-growth: build/doe-compiler-c build/test_cli_faults build/test_cli_capacity
	build/test_cli_capacity
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" DOE_COMPILER_FAULT_CLI="$(CURDIR)/build/test_cli_faults" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_cli_growth.py

build/test_long_names: tests/test_long_names.c build/libdoe_compiler.so $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $< -Lbuild -ldoe_compiler -Wl,-rpath,$(abspath build) -o $@
.PHONY: test-long-names
test-long-names: compiler-core build/test_long_names build/test_entry_names
	build/test_entry_names
	build/test_long_names
	DOE_COMPILER_CLI="$(CURDIR)/build/doe-compiler-c" SPIRV_VAL="$(SPIRV_VAL)" python3 tests/test_long_names.py

build/test_entry_names: tests/test_entry_names.c build/libdoe_compiler.so $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $< -Lbuild -ldoe_compiler -Wl,-rpath,$(abspath build) -o $@

.PHONY: test-diagnostics
build/test_diagnostics: tests/test_diagnostics.c build/libdoe_compiler.so $(HEADERS) | build/.ready
	$(CC) $(CFLAGS) $< -Lbuild -ldoe_compiler -Wl,-rpath,$(abspath build) -o $@
build/test_diagnostics_abi: tests/test_diagnostics_abi.cpp build/libdoe_compiler.so $(HEADERS) | build/.ready
	$(CXX) $(CXXFLAGS) $< -Lbuild -ldoe_compiler -Wl,-rpath,$(abspath build) -o $@
test-diagnostics: build/test_diagnostics build/test_diagnostics_abi
	build/test_diagnostics
	build/test_diagnostics_abi

# Standalone DXIL/TSIR developer owners. They use the compiler's strict flags,
# but remain separate from the no-allocator production compiler ABI. Historical
# target names stay available; a passing subset is not universal parity.
PARTIAL_CFLAGS = $(CFLAGS) $(EXTRA_CFLAGS)
# CSL is parked (owner, 2026-12-10) and quarantined by config/csl-quarantine.json.
# It is a standalone allocating developer owner outside the production ABI and
# outside the default `test` target; run its retained emit, spatial and TSIR
# consumers only by explicit opt-in: `make test-csl`.
CSL_TEST_HEADERS = $(wildcard src/csl/*.h)
CSL_EMIT_TEST_SOURCES = src/csl/csl_text.c src/csl/csl_spec.c src/csl/csl_maps.c \
	src/csl/csl_kernel.c src/csl/csl_emit_common.c src/csl/csl_layout.c \
	src/csl/csl_kernels_a.c src/csl/csl_kernels_b.c src/csl/csl_semantic.c \
	src/csl/csl_emit_core.c src/csl/csl_compile_sections.c src/csl/csl_validate.c
CSL_SPATIAL_TEST_SOURCES = src/csl/csl_text.c $(wildcard src/csl/csl_spatial_*.c)
CSL_TSIR_TEST_SOURCES = src/csl/csl_text.c $(wildcard src/csl/tsir_csl_*.c)
CSL_TEST_BINS = build/csl_emit_smoke build/csl_spatial_tests build/tsir_csl_tests
build/csl_emit_smoke: src/csl/tests/csl_emit_smoke.c $(CSL_EMIT_TEST_SOURCES) $(CSL_TEST_HEADERS) Makefile | build/.ready
	$(CC) $(PARTIAL_CFLAGS) -Isrc/csl $< $(CSL_EMIT_TEST_SOURCES) -lm -o $@
build/csl_spatial_tests: src/csl/tests/csl_spatial_tests.c $(CSL_SPATIAL_TEST_SOURCES) $(CSL_TEST_HEADERS) Makefile | build/.ready
	$(CC) $(PARTIAL_CFLAGS) -Isrc/csl $< $(CSL_SPATIAL_TEST_SOURCES) -lm -o $@
build/tsir_csl_tests: src/csl/tests/tsir_csl_tests.c $(CSL_TSIR_TEST_SOURCES) $(CSL_TEST_HEADERS) Makefile | build/.ready
	$(CC) $(PARTIAL_CFLAGS) -Isrc/csl $< $(CSL_TSIR_TEST_SOURCES) -lm -o $@
.PHONY: test-csl
test-csl: $(CSL_TEST_BINS)
	build/csl_emit_smoke
	build/csl_spatial_tests
	build/tsir_csl_tests

DXIL_PARTIAL_SOURCES = $(wildcard src/dxil/*.c)
TSIR_PARTIAL_SOURCES = $(filter-out src/tsir/tsir_source%.c src/tsir/tsir_bootstrap_manifest.c,$(wildcard src/tsir/*.c))
DXIL_PARTIAL_TESTS = test_dxil_md5 test_dxil_bitcode test_dxil_container test_dxil_validate test_dxil_builder_serialize test_dxil_mapping_toolchain test_dxil_ir_native test_dxil_hlsl test_dxil_emit test_dxil_analyze_translate test_dxil_source test_dxil_io test_dxil_native_projection_expr test_dxil_native_projection test_dxil_hlsl_texture test_dxil_hlsl_numeric test_dxil_hlsl_complete test_dxil_hlsl_access test_dxil_native_opt
TSIR_PARTIAL_TESTS = test_sha_scalar test_digest test_planner test_reference_emit test_new test_new2
DXIL_PARTIAL_TEST_FILES = src/dxil/tests/test_dxil_md5.c src/dxil/tests/test_dxil_bitcode.c src/dxil/tests/test_dxil_container.c src/dxil/tests/test_dxil_validate.c src/dxil/tests/test_dxil_builder_serialize.c src/dxil/tests/test_dxil_mapping_toolchain.c src/dxil/tests/test_dxil_ir_native.c src/dxil/tests/test_dxil_hlsl.c src/dxil/tests/test_dxil_emit.c src/dxil/tests/test_dxil_analyze_translate.c src/dxil/tests/test_dxil_source.c src/dxil/tests/test_dxil_io.c src/dxil/tests/test_dxil_native_projection_expr.c src/dxil/tests/test_dxil_native_projection.c src/dxil/tests/test_dxil_hlsl_texture.c src/dxil/tests/test_dxil_hlsl_numeric.c src/dxil/tests/test_dxil_hlsl_complete.c src/dxil/tests/test_dxil_hlsl_access.c src/dxil/tests/test_dxil_native_opt.c
TSIR_PARTIAL_TEST_FILES = src/tsir/tests/test_sha_scalar.c src/tsir/tests/test_digest.c src/tsir/tests/test_planner.c src/tsir/tests/test_reference_emit.c src/tsir/tests/test_new.c src/tsir/tests/test_new2.c
.PHONY: test-dxil-tsir-partial test-dxil-tsir-sanitize
DXIL_PARTIAL_BINS = $(addprefix build/,$(DXIL_PARTIAL_TESTS))
# Every focused executable is a real dependency-tracked target, including the
# historical tests formerly compiled only inside the aggregate shell loop.
$(DXIL_PARTIAL_BINS) build/test_dxil_source_differential: build/%: src/dxil/tests/%.c build/libdoe_dxil.a build/libdoe_compiler_core.a $(wildcard src/dxil/tests/*.h) Makefile
	$(CC) $(PARTIAL_CFLAGS) -Isrc/dxil -Isrc/dxil/tests $< build/libdoe_dxil.a build/libdoe_compiler_core.a -lm -o $@
test-dxil-tsir-partial: $(DXIL_PARTIAL_TEST_FILES) $(TSIR_PARTIAL_TEST_FILES) $(DXIL_PARTIAL_BINS) | build/.ready
	@for t in $(DXIL_PARTIAL_TESTS); do build/$$t || exit 1; done
	@for t in $(TSIR_PARTIAL_TESTS); do \
		$(CC) $(PARTIAL_CFLAGS) -Isrc/tsir -Isrc/tsir/tests src/tsir/tests/$$t.c $(TSIR_PARTIAL_SOURCES) -lm -o build/$$t || exit 1; \
		build/$$t || exit 1; \
	done
# Instrument each owner once; never link an uninstrumented core into a
# sanitized consumer or rebuild the complete compiler for every test binary.
PARTIAL_SANITIZERS ?= address,undefined
PARTIAL_SANITIZE_ROOT = build/partial-sanitize/$(PARTIAL_SANITIZERS)
PARTIAL_SANITIZE_FLAGS = -fsanitize=$(PARTIAL_SANITIZERS) -fno-sanitize-recover=all -g
PARTIAL_SANITIZE_SOURCES = $(LIB_SOURCES) $(DXIL_PARTIAL_SOURCES) $(TSIR_PARTIAL_SOURCES)
PARTIAL_SANITIZE_OBJECTS = $(patsubst %.c,$(PARTIAL_SANITIZE_ROOT)/%.o,$(PARTIAL_SANITIZE_SOURCES))
$(PARTIAL_SANITIZE_ROOT)/%.o: %.c $(HEADERS) $(wildcard src/dxil/*.h src/tsir/*.h) Makefile | build/.ready
	mkdir -p $(dir $@)
	$(CC) $(PARTIAL_CFLAGS) $(PARTIAL_SANITIZE_FLAGS) -c $< -o $@
$(PARTIAL_SANITIZE_ROOT)/owners.a: $(PARTIAL_SANITIZE_OBJECTS) $(PARTIAL_SANITIZE_ROOT)/sources
	rm -f $@
	$(AR) rcs $@ $(filter %.o,$^)
test-dxil-tsir-sanitize: $(DXIL_PARTIAL_TEST_FILES) $(TSIR_PARTIAL_TEST_FILES) $(PARTIAL_SANITIZE_ROOT)/owners.a | build/.ready
	@for t in $(DXIL_PARTIAL_TESTS); do \
		$(CC) $(PARTIAL_CFLAGS) $(PARTIAL_SANITIZE_FLAGS) -Isrc/dxil -Isrc/dxil/tests src/dxil/tests/$$t.c $(PARTIAL_SANITIZE_ROOT)/owners.a -lm -o $(PARTIAL_SANITIZE_ROOT)/$$t || exit 1; \
		ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 $(PARTIAL_SANITIZE_ROOT)/$$t || exit 1; \
	done
	@for t in $(TSIR_PARTIAL_TESTS); do \
		$(CC) $(PARTIAL_CFLAGS) $(PARTIAL_SANITIZE_FLAGS) -Isrc/tsir -Isrc/tsir/tests src/tsir/tests/$$t.c $(PARTIAL_SANITIZE_ROOT)/owners.a -lm -o $(PARTIAL_SANITIZE_ROOT)/$$t || exit 1; \
		ASAN_OPTIONS=detect_leaks=0:halt_on_error=1 UBSAN_OPTIONS=halt_on_error=1 $(PARTIAL_SANITIZE_ROOT)/$$t || exit 1; \
	done

# The non-CSL bootstrap tools use the shared C WGSL semantic owner and TSIR
# owners. Reference emitter sources are identity inputs, never executable Zig.
# Kept separate from production libdoe_compiler until its migration gates pass.
TSIR_TOOL_SOURCES = $(wildcard src/tsir/*.c)
TSIR_TOOL_OBJECTS = $(patsubst src/tsir/%.c,build/tsir/%.o,$(TSIR_TOOL_SOURCES))
TSIR_TOOL_HEADERS = $(wildcard src/tsir/*.h) ../common/include/doe_json.h
TSIR_TOOL_CFLAGS = $(CFLAGS) -g -fPIC $(EXTRA_CFLAGS)
build/tsir/%.o: src/tsir/%.c $(TSIR_TOOL_HEADERS) $(HEADERS) Makefile build/compiler.flags $(COMPILER_FLAGS_CHANGED) | build/.ready
	mkdir -p $(dir $@)
	$(CC) $(TSIR_TOOL_CFLAGS) -Isrc/tsir -c $< -o $@
build/libdoe_tsir.a: $(TSIR_TOOL_OBJECTS) build/tsir.sources
	rm -f $@
	$(AR) rcs $@ $(filter %.o,$^)
build/doe-tsir-bootstrap-oracle-c: tools/tsir_bootstrap_oracle.c build/libdoe_tsir.a
	$(CC) $(TSIR_TOOL_CFLAGS) -Isrc/tsir $< build/libdoe_tsir.a -lm -o $@
build/doe-tsir-bootstrap-manifest-inputs-c: tools/tsir_bootstrap_manifest_inputs.c build/libdoe_tsir.a build/libdoe_compiler_core.a $(HEADERS)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Isrc/tsir $< build/libdoe_tsir.a build/libdoe_compiler_core.a -lm -o $@
build/test_bootstrap_manifest: src/tsir/tests/test_bootstrap_manifest.c build/libdoe_tsir.a build/libdoe_compiler_core.a $(HEADERS)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Isrc/tsir $< build/libdoe_tsir.a build/libdoe_compiler_core.a -lm -o $@
build/test_bootstrap_writer: src/tsir/tests/test_bootstrap_writer.c build/libdoe_tsir.a
	$(CC) $(TSIR_TOOL_CFLAGS) -Isrc/tsir $< build/libdoe_tsir.a -lm -o $@
.PHONY: tsir-bootstrap-tools test-tsir-bootstrap test-tsir-bootstrap-differential
tsir-bootstrap-tools: build/doe-tsir-bootstrap-oracle-c build/doe-tsir-bootstrap-manifest-inputs-c
all: tsir-bootstrap-tools
build/test_tsir_source: src/tsir/tests/test_source.c build/libdoe_tsir.a build/libdoe_compiler_core.a $(HEADERS)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Isrc/tsir $< build/libdoe_tsir.a build/libdoe_compiler_core.a -lm -o $@
build/test_tsir_source_control: src/tsir/tests/test_source_control.c build/libdoe_tsir.a build/libdoe_compiler_core.a $(HEADERS)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Isrc/tsir $< build/libdoe_tsir.a build/libdoe_compiler_core.a -lm -o $@
build/test_tsir_source_expr: src/tsir/tests/test_source_expr.c build/libdoe_tsir.a build/libdoe_compiler_core.a $(HEADERS)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Isrc/tsir $< build/libdoe_tsir.a build/libdoe_compiler_core.a -lm -o $@
build/test_source_differential: src/tsir/tests/test_source_differential.c build/libdoe_tsir.a build/libdoe_compiler_core.a $(HEADERS)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Isrc/tsir $< build/libdoe_tsir.a build/libdoe_compiler_core.a -lm -o $@
ORACLE_FAULT_NAMES = bootstrap bootstrap_oracle json reference reference_bodies schema sha256 scalar extended extended_ops digest format transcendental text
ORACLE_FAULT_OBJECTS = $(addprefix build/tsir-fault/tsir_,$(addsuffix .o,$(ORACLE_FAULT_NAMES)))
build/tsir-fault/%.o: src/tsir/%.c $(TSIR_TOOL_HEADERS) $(HEADERS) Makefile build/compiler.flags $(COMPILER_FLAGS_CHANGED) src/tsir/tests/oracle_alloc.h | build/.ready
	mkdir -p $(dir $@)
	$(CC) $(TSIR_TOOL_CFLAGS) -Isrc/tsir -include src/tsir/tests/oracle_alloc.h -c $< -o $@
build/test_oracle_alloc: src/tsir/tests/test_oracle_alloc.c $(ORACLE_FAULT_OBJECTS)
	$(CC) $(TSIR_TOOL_CFLAGS) -Isrc/tsir $< $(ORACLE_FAULT_OBJECTS) -lm -o $@
build/test_manifest_alloc: src/tsir/tests/test_manifest_alloc.c src/tsir/tests/manifest_alloc.h src/tsir/tests/oracle_alloc.h $(TSIR_TOOL_SOURCES) $(TSIR_TOOL_HEADERS) $(LIB_SOURCES) $(HEADERS) | build/.ready
	$(CC) $(TSIR_TOOL_CFLAGS) -D_POSIX_C_SOURCE=200809L -Isrc/tsir -include src/tsir/tests/manifest_alloc.h $(LIB_SOURCES) $(TSIR_TOOL_SOURCES) $< -lm -o $@
.PHONY: test-tsir
test-tsir: $(TSIR_PARTIAL_TEST_FILES) | build/.ready
	@for t in $(TSIR_PARTIAL_TESTS); do \
		$(CC) $(PARTIAL_CFLAGS) -Isrc/tsir -Isrc/tsir/tests src/tsir/tests/$$t.c $(TSIR_PARTIAL_SOURCES) -lm -o build/$$t || exit 1; \
		build/$$t || exit 1; \
	done
test-tsir-bootstrap: build/test_tsir_source_control build/test_tsir_source_expr tsir-bootstrap-tools build/test_bootstrap_manifest build/test_bootstrap_writer build/test_tsir_source build/test_oracle_alloc build/test_manifest_alloc
	cd ../../.. && runtime/c/compiler/build/test_bootstrap_manifest
	build/test_bootstrap_writer
	build/test_tsir_source_control
	build/test_tsir_source_expr
	cd ../../.. && runtime/c/compiler/build/test_tsir_source
	build/test_oracle_alloc
	cd ../../.. && runtime/c/compiler/build/test_manifest_alloc
	python3 tools/test_bootstrap_oracle.py --c-oracle build/doe-tsir-bootstrap-oracle-c
	cd ../../.. && DOE_TSIR_MANIFEST_CLI='$(CURDIR)/build/doe-tsir-bootstrap-manifest-inputs-c' python3 -m runtime.c.compiler.tests.test_bootstrap_manifest
test-tsir-bootstrap-differential: test-tsir-bootstrap build/test_source_differential
	python3 tools/test_bootstrap_oracle.py --c-oracle build/doe-tsir-bootstrap-oracle-c --zig-oracle ../../zig/zig-out/bin/doe-tsir-bootstrap-oracle
	cd ../../.. && DOE_TSIR_MANIFEST_CLI='$(CURDIR)/build/doe-tsir-bootstrap-manifest-inputs-c' DOE_TSIR_MANIFEST_ZIG='$(abspath ../../zig/zig-out/bin/doe-tsir-bootstrap-manifest-inputs)' python3 -m runtime.c.compiler.tests.test_bootstrap_manifest
	cd ../../.. && python3 runtime/c/compiler/src/tsir/tests/test_targets.py
	python3 src/tsir/tests/test_source_differential.py
	python3 src/tsir/tests/test_f64_format.py
	python3 src/tsir/tests/test_numeric_parity.py

# Allocating host companion. Keep its filesystem/process/allocator dependencies
# outside src/sources.txt, the no-heap compiler ABI, and the WASI reactor.
HOST_CORE_OBJECTS = $(patsubst %.c,build/host-core/%.o,$(LIB_SOURCES))
CORE_INVENTORY_CHANGED := $(shell printf '%s\n' $(HOST_CORE_OBJECTS) | cmp -s - build/core.sources || printf '%s' compiler-inventory-changed)
DXIL_HOST_OBJECTS = $(patsubst src/dxil/%.c,build/dxil/%.o,$(DXIL_PARTIAL_SOURCES))
HOST_SOURCES = $(wildcard host/*.c)
HOST_OBJECTS = $(patsubst host/%.c,build/host/%.o,$(HOST_SOURCES))
HOST_HEADERS = include/doe_compiler_host.h host/internal.h
HOST_SHARED_LIBRARY ?= build/libdoe_compiler_host.so
HOST_PREFIX ?= build/host-install
ifeq ($(SHARED_PLATFORM),Darwin)
HOST_SHARED_FLAGS = -dynamiclib -Wl,-install_name,@rpath/$(notdir $(HOST_SHARED_LIBRARY)) -Wl,-exported_symbols_list,$(HOST_SHARED_LIBRARY).exports
HOST_SHARED_EXPORTS = $(HOST_SHARED_LIBRARY).exports
HOST_CONSUMER_RPATH = -Wl,-rpath,@loader_path
else
HOST_SHARED_FLAGS = -shared -Wl,-soname,$(notdir $(HOST_SHARED_LIBRARY)) -Wl,--version-script=host/exports.map
HOST_SHARED_EXPORTS =
HOST_CONSUMER_RPATH = -Wl,-rpath,'$$ORIGIN'
endif
build/host-core/%.o: %.c $(HEADERS) Makefile build/compiler.flags $(COMPILER_FLAGS_CHANGED) | build/.ready
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -fPIC -c $< -o $@
build/libdoe_compiler_core.a: $(HOST_CORE_OBJECTS) build/core.sources $(CORE_INVENTORY_CHANGED)
	rm -f $@
	$(AR) rcs $@ $(filter %.o,$^)
build/dxil/%.o: src/dxil/%.c $(wildcard src/dxil/*.h) $(HEADERS) Makefile build/compiler.flags $(COMPILER_FLAGS_CHANGED) | build/.ready
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -fPIC -c $< -o $@
build/libdoe_dxil.a: $(DXIL_HOST_OBJECTS) build/dxil.sources
	rm -f $@
	$(AR) rcs $@ $(filter %.o,$^)
build/host/%.o: host/%.c $(HOST_HEADERS) $(HEADERS) $(TSIR_TOOL_HEADERS) $(wildcard src/dxil/*.h) Makefile build/compiler.flags $(COMPILER_FLAGS_CHANGED) | build/.ready
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -fPIC -c $< -o $@
$(HOST_SHARED_LIBRARY): $(HOST_OBJECTS) build/libdoe_tsir.a build/libdoe_dxil.a build/libdoe_compiler_core.a host/exports.map $(HOST_SHARED_EXPORTS)
	mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) $(HOST_SHARED_FLAGS) $(HOST_OBJECTS) build/libdoe_tsir.a build/libdoe_dxil.a build/libdoe_compiler_core.a -lm -o $@
$(HOST_SHARED_LIBRARY).exports: host/exports.map tools/export_symbols.py
	mkdir -p $(dir $@)
	python3 tools/export_symbols.py host/exports.map > $@.tmp
	mv $@.tmp $@
.PHONY: compiler-host install-compiler-host test-compiler-host test-dxil-source test-dxil-io test-compiler-host-alloc
compiler-host: $(HOST_SHARED_LIBRARY)
all: compiler-host
build/test_compiler_host: tests/test_compiler_host.c $(HOST_HEADERS) $(HOST_SHARED_LIBRARY)
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Iinclude $< $(HOST_SHARED_LIBRARY) $(HOST_CONSUMER_RPATH) -o $@
build/test_compiler_host_cpp: tests/test_compiler_host.cpp $(HOST_HEADERS) $(HOST_SHARED_LIBRARY)
	$(CXX) $(CXXFLAGS) $(EXTRA_CFLAGS) -Iinclude $< $(HOST_SHARED_LIBRARY) $(HOST_CONSUMER_RPATH) -o $@
test-compiler-host: build/test_compiler_host build/test_compiler_host_cpp build/libdoe_compiler.so
	build/test_compiler_host ../../..
	build/test_compiler_host_cpp
	python3 tests/test_host_exports.py '$(HOST_SHARED_LIBRARY)'
test-dxil-source: build/test_dxil_source
	build/test_dxil_source
test-dxil-io: build/test_dxil_io
	build/test_dxil_io
build/test_compiler_host_alloc: tests/test_compiler_host_alloc.c $(HOST_HEADERS) $(HOST_OBJECTS) build/libdoe_tsir.a build/libdoe_dxil.a build/libdoe_compiler_core.a
	$(CC) $(CFLAGS) $(EXTRA_CFLAGS) -Iinclude $< $(HOST_OBJECTS) build/libdoe_tsir.a build/libdoe_dxil.a build/libdoe_compiler_core.a -Wl,--wrap=malloc,--wrap=calloc,--wrap=realloc,--wrap=free -lm -o $@
test-compiler-host-alloc: build/test_compiler_host_alloc
	build/test_compiler_host_alloc
install-compiler-host: compiler-host tsir-bootstrap-tools
	mkdir -p '$(HOST_PREFIX)/include' '$(HOST_PREFIX)/lib' '$(HOST_PREFIX)/bin'
	cp include/doe_compiler_host.h '$(HOST_PREFIX)/include/'
	cp '$(HOST_SHARED_LIBRARY)' '$(HOST_PREFIX)/lib/'
	cp build/doe-tsir-bootstrap-manifest-inputs-c build/doe-tsir-bootstrap-oracle-c '$(HOST_PREFIX)/bin/'
.PHONY: test-compiler-host-install
test-compiler-host-install: compiler-host tsir-bootstrap-tools
	python3 tools/test_host_install.py --cc '$(CC)' --cxx '$(CXX)' --library '$(HOST_SHARED_LIBRARY)'

.PHONY: test-compiler-host-dxil test-tsir-text
test-compiler-host-dxil: compiler-host build/test_dxil_io
	python3 tools/test_host_dxil.py --library '$(HOST_SHARED_LIBRARY)' --child build/test_dxil_io
test-tsir-text: src/tsir/tests/test_text.c src/tsir/tests/test_text.py
	python3 src/tsir/tests/test_text.py
test-tsir-bootstrap-differential: test-tsir-text

.PHONY: test-dxil-native-projection-expr
test-dxil-native-projection-expr: build/test_dxil_native_projection_expr
	build/test_dxil_native_projection_expr

.PHONY: test-header-dependencies
test-header-dependencies:
	python3 tools/test_header_dependencies.py --cc '$(CC)'

# Wildcard source removal is also an archive change, even when every remaining
# object is older. Compare the actual object inventory without touching stable
# timestamps, then recreate the archive rather than retaining obsolete members.
.PHONY: compiler-inventory-force compiler-flags-changed compiler-inventory-changed
compiler-inventory-force:
compiler-flags-changed:
compiler-inventory-changed:
# A shared archive cannot keep objects compiled for a previous compiler/ABI
# configuration. Preserve timestamps on an unchanged invocation.
build/compiler.flags: compiler-inventory-force | build/.ready
	@printf '%s\n' $(COMPILER_FLAGS_INPUT) > $@.tmp; cmp -s $@.tmp $@ || mv $@.tmp $@; rm -f $@.tmp
build/core.sources: compiler-inventory-force | build/.ready
	@printf '%s\n' $(HOST_CORE_OBJECTS) > $@.tmp; cmp -s $@.tmp $@ || mv $@.tmp $@; rm -f $@.tmp
build/tsir.sources: compiler-inventory-force | build/.ready
	@printf '%s\n' $(TSIR_TOOL_OBJECTS) > $@.tmp; cmp -s $@.tmp $@ || mv $@.tmp $@; rm -f $@.tmp
build/dxil.sources: compiler-inventory-force | build/.ready
	@printf '%s\n' $(DXIL_HOST_OBJECTS) > $@.tmp; cmp -s $@.tmp $@ || mv $@.tmp $@; rm -f $@.tmp
$(PARTIAL_SANITIZE_ROOT)/sources: compiler-inventory-force | build/.ready
	@mkdir -p $(dir $@)
	@printf '%s\n' $(PARTIAL_SANITIZE_OBJECTS) > $@.tmp; cmp -s $@.tmp $@ || mv $@.tmp $@; rm -f $@.tmp
.PHONY: test-dxil-native-projection
test-dxil-native-projection: build/test_dxil_native_projection
	build/test_dxil_native_projection

ZIG ?= zig
.PHONY: test-dxil-source-differential
test-dxil-source-differential: build/test_dxil_source_differential src/dxil/tests/test_dxil_source_differential.c src/dxil/tests/test_dxil_source_differential.py
	python3 src/dxil/tests/test_dxil_source_differential.py --zig '$(ZIG)'

.PHONY: test-dxil-hlsl-texture
test-dxil-hlsl-texture: build/test_dxil_hlsl_texture
	build/test_dxil_hlsl_texture

.PHONY: test-dxil-hlsl-numeric
test-dxil-hlsl-numeric: build/test_dxil_hlsl_numeric src/dxil/tests/test_hlsl_numeric.py
	build/test_dxil_hlsl_numeric
	python3 src/dxil/tests/test_hlsl_numeric.py --zig "$(ZIG)"

.PHONY: test-dxil-hlsl-complete
test-dxil-hlsl-complete: build/test_dxil_hlsl_complete
	build/test_dxil_hlsl_complete

.PHONY: test-dxil-hlsl-access
test-dxil-hlsl-access: build/test_dxil_hlsl_access
	build/test_dxil_hlsl_access

.PHONY: test-dxil-native-opt
test-dxil-native-opt: build/test_dxil_native_opt src/dxil/tests/test_native_opt.py
	build/test_dxil_native_opt
	python3 src/dxil/tests/test_native_opt.py --zig "$(ZIG)"
