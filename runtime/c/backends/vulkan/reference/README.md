# Vulkan ABI and timestamp reference inputs

`tools/check_abi.py` compares the C declarations' sizes and offsets with the
extern declarations in the `.zig` files, and `tools/check_timestamp_source.py`
compares the embedded normalization kernel with `vk_timestamp_normalize.wgsl`.
[ABI_PROVENANCE.json](../ABI_PROVENANCE.json) and
[TIMESTAMP_PROVENANCE.json](../TIMESTAMP_PROVENANCE.json) pin their hashes.

The files are byte-identical copies from the retired Zig runtime. They are read as
text; nothing compiles them. Do not edit them.
