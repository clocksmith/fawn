/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_TEST_METAL_EARLY_COMPILE_OFF_H
#define DOE_NATIVE_TEST_METAL_EARLY_COMPILE_OFF_H
/* The first Metal device of a process compiles an empty kernel on another
 * thread, in a context of its own. These tests know their mock contexts by the
 * order in which they open, so they leave it out by --wrap.
 * metal_early_compile.c tests it. */
void __wrap_native_metal_meet_compiler(void);
void __wrap_native_metal_meet_compiler(void) { }
#endif
