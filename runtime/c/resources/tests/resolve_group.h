/* SPDX-License-Identifier: MIT */
#ifndef DOE_RESOURCES_TEST_RESOLVE_GROUP_H
#define DOE_RESOURCES_TEST_RESOLVE_GROUP_H
#include "doe_resources.h"

/* Resolves every binding of a group as native/src/binding_resources.c does:
 * the whole group is checked first, then each binding is resolved by number. */
static inline doe_resource_status resolve_group(const doe_resource_bind_group *group,
    const uint32_t *offsets, size_t offset_count, doe_resource_binding *out, size_t capacity)
{
    size_t count;
    const doe_resource_binding *bindings = doe_resource_bind_group_bindings(group, &count);
    if (capacity < count) return DOE_RESOURCE_RANGE;
    doe_resource_status status = doe_resource_bind_group_check(group, offsets, offset_count);
    for (size_t i = 0; i < count && status == DOE_RESOURCE_OK; ++i)
        status = doe_resource_bind_group_resolve_binding(group, offsets, offset_count,
            bindings[i].binding, &out[i]);
    return status;
}
#endif
