/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_EXIT_WAIT_H
#define DOE_NATIVE_EXIT_WAIT_H
#include "internal.h"
void native_exit_wait_add(native_device *device);
/* The device is being finalized. True when native_exit_wait_closed must follow
 * once nothing of it is left in the driver. */
bool native_exit_wait_remove(native_device *device);
void native_exit_wait_closed(void);
#endif
