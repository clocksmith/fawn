/* SPDX-License-Identifier: MIT */
#ifndef DOE_JS_NATIVE_ABI_H
#define DOE_JS_NATIVE_ABI_H

#include "webgpu.h"
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Attach or detach a connected POSIX stream fd for the Doe JS host. */
void doe_js_abi_attach_fd(int fd);
void doe_js_abi_detach(void);
int doe_js_abi_is_attached(void);

/* Connect via DOE_JS_WEBGPU_HOST_SOCK Unix socket if not already attached. */
int doe_js_abi_connect_env(void);

/* Diagnostic reason for the last connection or fail-closed refusal. */
const char *doe_js_abi_last_error(void);

/* Query provider identity ("doe-js") from the connected JS host. */
int doe_js_abi_query_identity(char *out, size_t capacity);

#ifdef __cplusplus
}
#endif
#endif
