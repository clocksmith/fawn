/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_METAL_COMPILER_H
#define DOE_NATIVE_METAL_COMPILER_H
/* The first pipeline of a process waits about 14 ms, whatever its size, because
 * Metal has to reach its compiler. The first call does that on another thread,
 * while the program still prepares its buffers and shaders. */
void native_metal_meet_compiler(void);
#endif
