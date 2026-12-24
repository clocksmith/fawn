# Doe Vulkan pipeline cache

Audience: benchmark operators who run Doe against Dawn on Vulkan.

Doe's C Vulkan backend passes a real `VkPipelineCache` to compute and graphics
pipeline creation. It writes one to disk only when a run names a directory:

- `--pipeline-cache-dir <directory>` loads and saves `doe-vulkan-v1.cache` there;
- `--no-pipeline-cache` wins over the directory;
- with neither option, nothing is read or written.

The file format, its device and driver checks, and its failure behaviour are
described under "Explicit driver pipeline-cache persistence" in
[`runtime/c/backends/vulkan/README.md`](../../runtime/c/backends/vulkan/README.md).

`trace_meta.pipelineCache` records the state, the reason, and how often the
driver cache was loaded, extended and saved. These are operations, not cache
hits. Dawn runs through the C runtime CLI have no persistent cache, so a
comparison with Dawn uses `--no-pipeline-cache` on both sides. To measure what
the cache itself is worth, compare Doe with Doe; see
[`pipeline-cache-contribution-lane.md`](pipeline-cache-contribution-lane.md).
