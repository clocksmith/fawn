/* SPDX-License-Identifier: MIT
 * WebGPU points are one pixel. Specialize only the selected Doe WGSL vertex
 * stage at point-list pipeline creation. Cached compiler words stay immutable.
 * https://docs.vulkan.org/spec/latest/chapters/primsrast.html#primsrast-points */
#include "internal.h"
#include <stdlib.h>
#include <string.h>

enum {
    OP_LINE=8, OP_ENTRY_POINT=15, OP_TYPE_VOID=19, OP_TYPE_FLOAT=22, OP_TYPE_POINTER=32,
    OP_TYPE_FORWARD_POINTER=39, OP_CONSTANT=43, OP_FUNCTION=54, OP_FUNCTION_END=56,
    OP_VARIABLE=59, OP_STORE=62, OP_DECORATE=71, OP_MEMBER_DECORATE=72, OP_LABEL=248, OP_NO_LINE=317,
    VERTEX=0, OUTPUT=3, BUILTIN=11, POINT_SIZE=1
};

typedef struct point_plan {
    size_t entry, annotations, globals, store;
    uint32_t function, f32, output_pointer, one;
} point_plan;

static bool selected_entry(const uint32_t *instruction, size_t width, const char *entrypoint)
{
    if (width < 4 || instruction[1] != VERTEX) return false;
    const char *name = (const char *)(instruction+3);
    const char *end = memchr(name,0,(width-3)*sizeof(*instruction));
    return end && strlen(entrypoint)==(size_t)(end-name) && memcmp(name,entrypoint,(size_t)(end-name))==0;
}

static bool plan_point(const doe_vk_shader *shader, point_plan *plan)
{
    const uint32_t *words=shader->words;
    bool selected=false, entry_block=false;
    for (size_t at=5; at<shader->word_count;) {
        const uint32_t *inst=words+at;
        size_t width=inst[0]>>16;
        uint32_t op=inst[0]&UINT16_MAX;
        if (!width || width>shader->word_count-at) return false;
        if (entry_block && op!=OP_VARIABLE && op!=OP_LINE && op!=OP_NO_LINE) {
            plan->store=at;
            entry_block=false;
        }
        if (op==OP_ENTRY_POINT && selected_entry(inst,width,shader->entrypoint)) {
            if (plan->entry || width==UINT16_MAX) return false;
            plan->entry=at;
            plan->function=inst[2];
        }
        if (!plan->annotations && op>=OP_TYPE_VOID && op<=OP_TYPE_FORWARD_POINTER) plan->annotations=at;
        if (op==OP_TYPE_FLOAT && width==3 && inst[2]==32) plan->f32=inst[1];
        if (op==OP_TYPE_POINTER && width==4 && inst[2]==OUTPUT && inst[3]==plan->f32)
            plan->output_pointer=inst[1];
        if (op==OP_CONSTANT && width==4 && inst[1]==plan->f32 && inst[3]==UINT32_C(0x3f800000))
            plan->one=inst[2];
        /* The WGSL compiler has no point-size builtin. Reject an unexpected
         * native declaration instead of emitting a conflicting second builtin. */
        if ((op==OP_DECORATE && width==4 && inst[2]==BUILTIN && inst[3]==POINT_SIZE) ||
            (op==OP_MEMBER_DECORATE && width==5 && inst[3]==BUILTIN && inst[4]==POINT_SIZE)) return false;
        if (op==OP_FUNCTION && width==5) {
            if (!plan->globals) plan->globals=at;
            selected=plan->function && inst[2]==plan->function;
        }
        if (op==OP_LABEL && selected) {
            entry_block=true;
            selected=false;
        }
        if (op==OP_FUNCTION_END) selected=false;
        at+=width;
    }
    return plan->entry && plan->annotations && plan->globals && plan->store && plan->f32;
}

doe_vk_status doe_vk_point_shader(const doe_vk_shader *input, uint32_t **out, size_t *word_count)
{
    if (!doe_vk_shader_valid(input) || !out || !word_count) return DOE_VK_INVALID_ARGUMENT;
    point_plan plan={0};
    if (!plan_point(input,&plan)) return DOE_VK_UNSUPPORTED;
    const bool add_pointer=!plan.output_pointer, add_one=!plan.one;
    size_t added=1u+4u+4u+3u+(add_pointer?4u:0u)+(add_one?4u:0u);
    if (input->word_count>SIZE_MAX/sizeof(uint32_t)-added) return DOE_VK_OUT_OF_MEMORY;
    uint32_t next=input->words[3];
    if (!next || next>UINT32_C(0x3fffff)-(uint32_t)(1u+add_pointer+add_one)) return DOE_VK_UNSUPPORTED;
    const uint32_t variable=next++;
    if (add_pointer) plan.output_pointer=next++;
    if (add_one) plan.one=next++;
    uint32_t *result=malloc((input->word_count+added)*sizeof(*result));
    if (!result) return DOE_VK_OUT_OF_MEMORY;
    memcpy(result,input->words,5*sizeof(*result));
    result[3]=next;
    size_t written=5;
    for (size_t at=5;at<input->word_count;) {
        if (at==plan.annotations) {
            const uint32_t decorate[]={4u<<16|OP_DECORATE,variable,BUILTIN,POINT_SIZE};
            memcpy(result+written,decorate,sizeof(decorate)); written+=4;
        }
        if (at==plan.globals) {
            if (add_pointer) {
                const uint32_t type[]={4u<<16|OP_TYPE_POINTER,plan.output_pointer,OUTPUT,plan.f32};
                memcpy(result+written,type,sizeof(type)); written+=4;
            }
            if (add_one) {
                const uint32_t constant[]={4u<<16|OP_CONSTANT,plan.f32,plan.one,UINT32_C(0x3f800000)};
                memcpy(result+written,constant,sizeof(constant)); written+=4;
            }
            const uint32_t declaration[]={4u<<16|OP_VARIABLE,plan.output_pointer,variable,OUTPUT};
            memcpy(result+written,declaration,sizeof(declaration)); written+=4;
        }
        if (at==plan.store) {
            const uint32_t store[]={3u<<16|OP_STORE,variable,plan.one};
            memcpy(result+written,store,sizeof(store)); written+=3;
        }
        size_t width=input->words[at]>>16;
        memcpy(result+written,input->words+at,width*sizeof(*result));
        if (at==plan.entry) {
            result[written]=(uint32_t)(width+1)<<16|OP_ENTRY_POINT;
            result[written+width]=variable;
            ++written;
        }
        at+=width;
        written+=width;
    }
    *out=result;
    *word_count=written;
    return DOE_VK_OK;
}
