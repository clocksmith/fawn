# Frozen WebGPU reference header

The header and license here retain their original bytes and paths for sealed
independent migration tests, source-input manifests, the frozen future-owner
characterization and historical receipts. They are not the live include owner.

They are webgpu-headers `01addc4ba8`. Current C, package, benchmark and Zig
builds consume the live pinned header at
[`runtime/vendor/webgpu-headers`](../../../vendor/webgpu-headers/), declared by
[`config/webgpu-abi-source.json`](../../../../config/webgpu-abi-source.json); it
tracks upstream and must never be behind the header the browser's Dawn pins.
Preserve this reference copy until its independent consumers are deliberately
retired under their own acceptance contracts.
