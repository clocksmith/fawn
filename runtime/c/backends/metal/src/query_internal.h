/* SPDX-License-Identifier: MIT */
#ifndef DOE_MTL_QUERY_INTERNAL_H
#define DOE_MTL_QUERY_INTERNAL_H
#include "internal.h"
/* One native sample buffer. Metal gives a process only 32 of them, so query
 * sets share them: each set has its own range of samples. */
typedef struct doe_mtl_timestamp_page {
    void *native;
    uint32_t used, first_free; /* No sample below first_free is free. */
    bool taken[DOE_MTL_TIMESTAMP_CAPACITY];
    struct doe_mtl_timestamp_page *next;
} doe_mtl_timestamp_page;
struct doe_mtl_timestamps {
    doe_mtl_context *context;
    uint32_t references, count, first; /* Query i is sample first + i of the page. */
    doe_mtl_timestamp_page *page;
    bool *available;
    bool poisoned;
    doe_mtl_commands *owner; /* The recording that uses the set, and its entry there. */
    struct doe_mtl_timestamp_use *use;
};
typedef struct doe_mtl_timestamp_use {
    doe_mtl_timestamps *timestamps;
    bool *available, *written;
    bool ordered; /* Resolved or sampled after an ordering event in this recording. */
    struct doe_mtl_timestamp_use *next;
} doe_mtl_timestamp_use;
/* The samples of a pass in the native buffer. A missing end stays UINT32_MAX. */
doe_mtl_native_timestamps doe_mtl_timestamp_samples(const doe_mtl_pass_timestamps *timestamps);
doe_mtl_status doe_mtl_timestamps_preflight(doe_mtl_commands *commands,
    const doe_mtl_timestamps *timestamps, uint32_t index, bool write);
doe_mtl_status doe_mtl_use_timestamps(doe_mtl_commands *commands,
    doe_mtl_timestamps *timestamps, doe_mtl_timestamp_use **out);
void doe_mtl_timestamps_retire(doe_mtl_commands *commands, bool completed, bool success);
doe_mtl_status doe_mtl_pass_timestamps_preflight(doe_mtl_commands *commands,
    const doe_mtl_pass_timestamps *timestamps, bool strict);
void doe_mtl_pass_timestamps_publish(doe_mtl_timestamp_use *use,
    const doe_mtl_pass_timestamps *timestamps);
#endif
