# Doe toolchain upgrade policy

## Scope

This policy governs upgrades for:
- Lean
- Zig, used only as the C cross compiler of release builds

## Rules

1. Config-first upgrade
- Update `config/toolchains.json` first.

2. Dedicated branch
- Use `upgrade/lean-<version>` or `upgrade/zig-<version>`.

3. Mandatory gate coverage
- Run all blocking gates.
- Run advisory gates and attach reports.

4. No silent degradation
- Any correctness failure blocks merge.
- Perf regressions are reported in v0 and may block only when gate mode is promoted to blocking.

5. Reproducibility
- Persist before/after reports with:
  - toolchain versions
  - quirk set hash
  - validator hash
  - benchmark deltas
  - baseline ids (`dawn`, `wgpu`)
  - run metadata conforming to `config/run-metadata.schema.json`

## Rollback

Rollback is config-based:
- restore previous `toolchains.json`
- rebuild and rerun gates
- no manual patching of runtime behavior

## Native Vulkan surface completion

Native Vulkan windowed presentation now requires `VK_EXT_swapchain_maintenance1`,
`swapchainMaintenance1`, and its instance extension dependencies. Unsupported
hosts retain offscreen execution but reject surface configuration. The requirement
is recorded in `config/webgpu-capability-inventory.json`; no public configuration
field or ABI layout changes. Surface acquisition waits before exposing an image;
presentation fences authorize semaphore reuse and destruction. Unknown completion
retains resources using the existing configured retirement retry interval.
Out-of-date presentation returns an error, and presented/unconfigured textures
expire while caller-held objects remain reference counted. See
`reports/maintenance/20260928-surface-handoff/README.md` for scoped evidence and
remaining capability-admission limits.

## Native Vulkan surface admission

The public surface capability query now inspects the requested adapter and window
and returns owned arrays; consumers must call `wgpuSurfaceCapabilitiesFreeMembers`
once per successful result. Pre-device probing uses the adapter's captured queue
selection policy and checks its retained identity. Configuration admits exact
linear/sRGB formats, native usage, extent, alpha and present modes. Unavailable
formats, HDR, additional view formats, descriptor extensions and unsupported usage
bits reject explicitly rather than substituting formats or truncating flags.
Invalid reconfiguration leaves an existing texture/swapchain usable; a native
creation failure after retirement leaves the surface unconfigured and permits
retry. The existing public descriptor layout and serialized schemas are unchanged.

FIFO's neutral command default and Vulkan present/alpha translations now match
the pinned WebGPU header and existing JSON command parser. Vulkan host/device
allocation failures preserve `OutOfMemory` through the shared backend error set
and public error scopes; they previously became `InvalidState`. This is an
internal error taxonomy addition, with no new wire field. Retained evidence and
platform limitations live in
`reports/maintenance/20260928-surface-admission/README.md`.
