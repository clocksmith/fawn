/* SPDX-License-Identifier: MIT */
#ifndef DOE_VK_TEST_RENDER_DRAWS_H
#define DOE_VK_TEST_RENDER_DRAWS_H
#include "../include/doe_vk_render.h"
#include <assert.h>

/* Records `draws` as one pass over a single color target. */
static inline doe_vk_status render_draws(doe_vk_commands *commands, doe_vk_texture_view *target,
    const doe_vk_clear_color *clear, const doe_vk_render_pass_draw *draws, size_t count)
{
    doe_vk_render_pass_op ops[4] = {{0}};
    assert(count <= sizeof(ops) / sizeof(ops[0]));
    for (size_t i = 0; i < count; ++i)
        ops[i] = (doe_vk_render_pass_op){.kind = DOE_VK_RENDER_DRAW, .value.draw = draws[i]};
    return doe_vk_commands_render_pass_full(commands,
        &(doe_vk_render_pass_desc){.color = target, .clear_color = clear}, NULL, ops, count);
}
#endif
