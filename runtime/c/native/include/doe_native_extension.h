/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_EXTENSION_H
#define DOE_NATIVE_EXTENSION_H
/* Visibility of Doe's private extension entry points (EXTENSION_SYMBOLS.txt).
 * Self-contained so a host can include extension headers beside its own webgpu.h. */
#if defined(__GNUC__) || defined(__clang__)
#define DOE_NATIVE_EXTENSION __attribute__((visibility("default")))
#else
#define DOE_NATIVE_EXTENSION
#endif
#endif
