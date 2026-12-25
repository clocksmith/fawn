/* SPDX-License-Identifier: MIT */
#include "shader_disk_cache.h"
#include "disk_writer.h"
#include "../../shader/include/doe_shader_hlsl_profile.h"
#include "../../common/include/doe_sha256.h"
#include "../../backends/vulkan/src/cache_file.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Reuse the existing bounded cross-platform cache-file owner (atomic replace,
 * UTF-8 Windows paths, bounded reads); do not introduce another persistence
 * engine. Native driver pipeline data and compiler artifacts remain separate. */

#define CACHE_DIRECTORY_MAX 32768u
enum { PREFIX_LENGTH = sizeof(NATIVE_SHADER_DISK_PREFIX)-1, KEY_LENGTH = 64+4 }; /* With `.bin`. */

/* NULL disables persistence, as an empty override does. */
char *native_shader_disk_directory(void)
{
    const char *override = getenv("DOE_SHADER_CACHE_DIR");
    if (!override) return doe_vk_cache_user_directory("c_shader_translation_cache_v1");
    const size_t size = strlen(override)+1;
    char *directory = size > 1 ? malloc(size) : NULL;
    if (directory) memcpy(directory,override,size);
    return directory;
}

bool native_shader_disk_limit_due(const uint8_t key[32]) { return key[0] < 4; }

static bool cache_key(const uint8_t image_identity[32], const doe_shader *module,
    const DoeCompilerEntrySelectionV5 *selection, const DoeCompilerOverrideValueV13 *values, size_t count,
    const doe_shader_metal_pipeline *pipeline, uint8_t key[32])
{
    uint8_t combined[64];
    if (!image_identity || !doe_shader_artifact_key(module,selection,values,count,pipeline,key)) return false;
    memcpy(combined,image_identity,32); memcpy(combined+32,key,32);
    doe_common_sha256(combined,sizeof(combined),key);
    return true;
}

char *native_shader_disk_path(const uint8_t key[32], bool create)
{
    char hex[65]; doe_common_sha256_hex(key,hex);
    char *directory = native_shader_disk_directory();
    if (!directory) return NULL;
    size_t directory_size = strlen(directory);
    char *path = directory_size <= CACHE_DIRECTORY_MAX ? malloc(directory_size+1+PREFIX_LENGTH+KEY_LENGTH+1) : NULL;
    if (path) memcpy(path,directory,directory_size+1);
    free(directory);
    if (!path) return NULL;
    if (create && !doe_vk_cache_directory(path)) { free(path); return NULL; }
    memcpy(path+directory_size,"/" NATIVE_SHADER_DISK_PREFIX,1+PREFIX_LENGTH);
    char *name = path+directory_size+1+PREFIX_LENGTH;
    memcpy(name,hex,64); memcpy(name+64,".bin",5);
    return path;
}

doe_shader *native_shader_disk_lookup(const uint8_t image_identity[32], const doe_shader *module,
    const DoeCompilerEntrySelectionV5 *selection, const DoeCompilerOverrideValueV13 *values, size_t count,
    const doe_shader_metal_pipeline *pipeline)
{
    uint8_t key[32];
    if (!cache_key(image_identity,module,selection,values,count,pipeline,key)) return NULL;
    char *path = native_shader_disk_path(key,false);
    if (!path) return NULL;
    uint8_t *bytes = NULL; size_t size = 0;
    doe_shader *shader = NULL;
    if (doe_vk_cache_read(path,&bytes,&size)) {
        if (doe_shader_hlsl_artifact_read(module,selection,values,count,pipeline,bytes,size,&shader) != DOE_SHADER_OK)
            (void)doe_shader_artifact_read(module,selection,values,count,pipeline,bytes,size,&shader);
    }
    if (shader) doe_vk_cache_used(path);
    free(bytes); free(path);
    return shader;
}

void native_shader_disk_store(const uint8_t image_identity[32], const doe_shader *module,
    const DoeCompilerEntrySelectionV5 *selection, const DoeCompilerOverrideValueV13 *values, size_t count,
    const doe_shader_metal_pipeline *pipeline, const doe_shader *shader)
{
    const size_t profiled_size = doe_shader_hlsl_artifact_size(shader);
    size_t size = profiled_size ? profiled_size : doe_shader_artifact_size(shader);
    if (!size) return;
    /* Refuse mismatched caller metadata even if the artifact itself is valid. */
    bool matches = pipeline ? doe_shader_metal_pipeline_matches(shader,module,selection,values,count,pipeline) :
        doe_shader_specialization_matches(shader,module,selection,values,count);
    if (!matches) return;
    uint8_t *bytes = malloc(size);
    if (!bytes) return;
    const bool written = profiled_size ? doe_shader_hlsl_artifact_write(shader,bytes,size) :
        doe_shader_artifact_write(shader,bytes,size);
    uint8_t key[32];
    char *path = written && cache_key(image_identity,module,selection,values,count,pipeline,key) ?
        native_shader_disk_path(key,true) : NULL;
    if (path) native_disk_write(path,bytes,size,native_shader_disk_limit_due(key));
    else free(bytes);
}
