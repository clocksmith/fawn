# Chromium integration layer

`browser/chromium/` owns Doe's repository-local Chromium integration contracts,
scripts, milestone checks, and diagnostic artifacts. It is not the Chromium
checkout itself and it does not change the public `doe-gpu/browser` contract.
It lives in [Fawn](https://github.com/clocksmith/fawn). Chromium accepts webpage
WebGPU calls through Blink and the Dawn wire and validation path. The integration
selects Doe as the native execution provider behind that path.

[Gammatron](../../docs/fawn-workspace-contract.md) is the separate durable workspace
service above stock Chrome/Chromium by default and does not require a Fawn build.
This directory owns the separate, optional Chromium runtime-integration lane.
Chromium hooks and browser-runtime integration are added only when measured
benefits justify their compatibility and maintenance costs. Lane success means a released
Chromium-family archive runs an unchanged WebGPU application through forced
Doe with an independent oracle, physical hardware identity, reliable
lifecycle behavior, and a narrow compatibility or performance benefit. It
does not mean a general browser benchmark win or qualified workspace authority.

## Boundaries

- The external Chromium checkout/build workspace is selected separately by the
  lane tooling.
- C compiler/native runtime behavior belongs under `runtime/c/`; retained Zig
  behavior belongs under `runtime/zig/`.
- Browser schemas and shared policy belong under `config/`.
- Browser execution and release results belong in lane artifacts.
- Package evidence cannot promote this lane.

Doe changes only the WebGPU implementation seam. Chromium's process model,
sandbox, renderer, layout, media, accessibility, origin, and security policy
remain browser-owned.

## Source of truth

- [Chromium acceptance criteria](acceptance.md)
- Milestones: [`bench/workflows/browser-milestones.json`](bench/workflows/browser-milestones.json)
- Contracts: [`contracts/`](contracts/)
- Live status:
  [`../../docs/status/runtime-backends-and-bench.md`](../../docs/status/runtime-backends-and-bench.md)

Do not add a parallel task list, strategy, or artifact inventory to this file.

## Directory map

| Path | Responsibility |
| --- | --- |
| `contracts/` | Formal runtime, benchmark, receipt, and release obligations |
| `scripts/` | Lane builders, checkers, and launch helpers |
| `patches/` | Pinned, replayable Chromium and Dawn source integration |
| `bridge/` | Compiled Fawn command packet decoding for a caller-supplied WebGPU provider |
| `resources/` | Hosted background cycle in `fawn-cycle.html` and its `fawn-*.js` modules; standalone particle, fluid, and image workloads retained for benchmarks |
| `bench/` | Browser workload and milestone configuration |
| `artifacts/` | Checked-in diagnostics and governed browser evidence |
| `src/` | Optional external checkout link or workspace, not Doe-owned source |

## Operating rules

- Forced Doe mode must fail closed.
- Governed fallback must be explicit and typed.
- Every result must identify the browser binary and selected runtime.
- Diagnostic rows must remain separate from claimable rows.
- A public claim requires the published-browser contract, not a local smoke
  test or package wrapper.
- A release-candidate launch receipt must bind the isolated clean-install
  verifier; declared launch facts are insufficient.
- Contract changes require matching schema, checker, and fixture updates.

## Verification

Use the scripts and commands named by the milestone manifest and acceptance
contract. The manifest owns which checks are required for each milestone; this
README intentionally does not copy the changing command inventory.

`scripts/run-smoke.sh` enables Chromium's sandbox by default. It adds no unsafe
WebGPU, blocklist bypass, insecure-origin or forced ANGLE switches, and removes
Playwright's implicit unsafe SwiftShader switch. Explicit `--sandbox false` is a
diagnostic mode; it cannot establish sandboxed browser ownership. Enabled sandbox
mode rejects conflicting sandbox-disabling `--chrome-arg` values. Actual process
arguments, provider identity and execution still require their own evidence.

### Compiled command batch control

`bridge/fawn-command-batch.c` receives versioned packets produced by
`doe-gpu/browser`'s Fawn command backend. It checks the entire packet,
resolves typed device-owned objects through the caller, and returns one
encoded command buffer. The caller owns the resource leases, WebGPU error
handling, queue submission, and completion. Chromium's Dawn wire binding
must supply those operations and check resource generations at the server.
Version 1 remains the default for compute and buffer commands. Version 2 adds
texture transfers, render passes and bundles, timestamp and occlusion queries,
and scoped debug markers and groups. The patched browser advertises the version
that the JavaScript backend should use.

Run the standalone control on a Mac with an installed Doe runtime:

```sh
DOE_C_TEST_BACKEND=metal DOE_C_TEST_ADAPTER=physical \
  node browser/chromium/tests/test-fawn-command-batch.mjs /absolute/libwebgpu_doe_c.dylib
```

Add `--extended` to exercise version 2 on a device with timestamp queries.
The control submits actual JavaScript packets through the compiled receiver to
Doe, checks exact GPU output, and refuses malformed and foreign resources
before creating an encoder. It exercises the native component without the
Chromium renderer-to-GPU transport.

Run `test-fawn-render-batch.mjs` against the same library with `--extended
--render-queries` to compare direct color readback, drawing and query results
against ordinary WebGPU and an independent pixel oracle. Use the
[pinned browser checks](patches/README.md) to exercise the transport.

#### Experiment candidate: direct command-batch encoding

**Question:** With Mojo and Chromium's GPU Command Buffer unchanged, does a Doe
batch encoding that bypasses Dawn wire framing save meaningful end-to-end CPU
time over the existing Fawn batch route? This is a candidate, not a committed
runtime change. [Chromium's GPU Command Buffer description](https://chromium.googlesource.com/chromium/src/+/main/docs/security/research/graphics/gpu_command_buffer.md)
distinguishes the transport from the WebGPU encoding it carries.

Use the same patched Chromium build, forced Doe native provider, physical GPU,
device resources, command stream, and output check in all three arms:

1. Ordinary WebGPU calls through Dawn wire.
2. Existing Fawn command batches through Dawn wire (the primary baseline).
3. The same batch payload via a direct GPU Command Buffer route to the same
   native receiver, retaining Mojo, shared memory and the GPU-process sandbox.

First measure the two existing arms on one dispatch-heavy workload and one
GPU-bound control. Separate renderer encoding, bytes and flushes, GPU-process
decode, submit-to-completion, and end-to-end time. Only build arm 3 if arm 2 still
spends enough time in wire framing or decoding to plausibly improve the user's
result. For arm 3, require matching output, queue and callback order, validation
errors, resource lifetime and device-loss behavior; do not loosen native
validation or sandboxing. Drop the candidate if it only improves an isolated
serializer timer or fails to beat arm 2 beyond run-to-run variation.

## Current boundary

The lane has forced-runtime contracts, diagnostics, a governed Linux package
policy, and an isolated archive verifier. The retained compact archive fails
that verifier because it is not an installable Chromium package. The lane does
not yet establish an unchanged-application release gate, broad browser
compatibility, a promoted release, or a general performance claim.

Archived Track B module designs remain historical references only. New work
requires measured benefits that justify its compatibility and maintenance costs,
plus explicit selection under GOALS.md and the milestone manifest.

### Installed macOS runtime profiles

The installed Fawn launcher defaults to Doe. Run
`~/Applications/Fawn.app/Contents/MacOS/Chromium --use-webgpu-runtime=dawn`
to use Dawn on the next launch. Fawn selects a separate default profile for
each runtime under `~/Library/Application Support/Fawn/`. Doe uses `doe-c`
and Dawn uses `dawn`. Tabs and settings belong to their profile and reappear
when you return to it. The runtime selection is a launch option. For an
isolated check, pass an absolute `--user-data-dir=/path`; the launcher keeps
that profile in either mode. Check `chrome://version` for the launch options
and use the lane diagnostics for evidence from the GPU process.

### C-only Doe artifact selection

`lane-paths.sh`, `refresh-doe-app.sh` and `patch-chromium-app-doe.sh` now select
`.cache/doe-c-packages/<HEAD>/lib/libwebgpu_doe_c.<host-extension>` by default,
with `DOE_C_STAGE` selecting a completed alternative C stage. Refresh invokes
`runtime/c/tools/build-native-package.py` on committed HEAD with C/C++ tools;
existing stage directories are not overwritten (`--skip-build` reuses an
explicitly prepared stage). The C compiler shared library must remain beside the
runtime. Explicit `--doe-lib`/`FAWN_DOE_LIB` overrides remain visible and do not
cause fallback. The compatibility `--optimize` spelling accepts `ReleaseFast`
only; the C package owner controls its actual release flags.

No Zig compiler or Zig runtime is used on this default path. Historical vendored
header paths are provenance inputs, not a Zig build dependency. This selection
change and host syntax checks do not qualify Chromium integration or Metal GPU
execution; browser acceptance remains separately required.

### Relocatable Linux C-default launcher

After copying the complete Linux browser output into a separate staging
directory, install its product entry point from a completed C package stage:

```bash
python3 browser/chromium/scripts/patch-linux-browser-doe.py \
  --package-dir /absolute/staged-fawn-linux --c-stage /absolute/completed-c-stage
```

An existing `chrome-wrapper` requires explicit `--replace-wrapper`; its original
bytes are retained inside the private closure. The installer refuses active
Ninja/GN output directories and existing private closures. It checks the stage
manifest's C runtime/compiler hashes and ELF architecture, copies both libraries
and licenses under `lib/doe`, and compiles the native `chrome-wrapper` entry point.
The installation receipt binds its source, compiler command, manifest, browser
and generated launcher. This does not replace release-package preflight or
qualify the browser.

The launcher resolves all paths relative to its installed image and uses `execv`
so the browser keeps the owned PID and inherited private CDP descriptors. It
defaults to the bundled C runtime, fails if that runtime/compiler is missing, and
accepts explicit `--use-webgpu-runtime=dawn` rollback. Ambiguous/auto provider
selection and foreign library overrides are rejected. It adds no sandbox-disabling
flags. Raw `chrome` remains available for controlled diagnostics; the workspace
build profile binds that actual image separately from this product entry point.
Default profiles are private to Fawn and separate for C and Dawn under
`$XDG_CONFIG_HOME/fawn/{doe-c,dawn}` (or `$HOME/.config/fawn/...`). This prevents
Chromium's process singleton from forwarding a default launch to an already
running stock or opposite-provider profile. An explicit absolute
`--user-data-dir=/path` is preserved; use a fresh isolated profile for build
verification and close it before changing the selected provider.

On Ubuntu 24.04 and later, AppArmor can restrict unprivileged user namespaces.
The verified standalone launch on a host with this restriction used an existing,
administrator-installed Chromium sandbox helper. Set its absolute path when
launching the unpacked browser. With the helper from Google Chrome, run

```bash
CHROME_DEVEL_SANDBOX=/opt/google/chrome/chrome-sandbox ./chrome-wrapper
```

This example assumes the matching helper is installed at that path, owned by
root, with mode 4755. The archive does not install the privileged helper.
A missing helper can cause Chromium to
exit with `No usable sandbox!` before it opens the page.

The installer also stages Fawn branding under `fawn/`: the same
`resources/fawn-*.{html,svg,js}` start-page set the macOS bundle carries, the
compiled Linux icons from `assets/logo/compiled/linux` as
`fawn/icons/hicolor/<size>x<size>/apps/fawn.png`, and `fawn/fawn.desktop`. Like
the macOS wrapper, the launcher opens `fawn/fawn-cycle.html` as the homepage and
a new window, and like `scripts/chromium.sh` it selects `CHROME_DESKTOP=fawn.desktop`
and `--class=fawn`; it fails if the start page is missing. For a desktop entry,
link `chrome-wrapper` as `fawn` on `PATH` and copy `fawn/fawn.desktop` and
`fawn/icons/hicolor` into the user's XDG `applications` and `icons/hicolor`
directories. Chromium links Dawn into `chrome`, so a Linux release package
declares `chrome` as both its browser executable and its Dawn fallback runtime.

On Windows, `scripts/build-windows.py` installs the compiled
`assets/logo/compiled/windows/fawn-icon-main.ico` as Chromium's unbranded
`chrome/app/theme/chromium/win/chromium.ico` before building, so `chrome.exe`
carries the Fawn icon and the tracked source diff binds it. `Fawn.exe` embeds the
same icon through `launcher/fawn_windows.rc`. `scripts/stage-fawn-windows.py`
stages the start-page set under `fawn/`, and `Fawn.exe` opens
`fawn/fawn-cycle.html` as the homepage and a new window, failing if it is missing.
The platform policy declares no Windows release platform, so
`scripts/package-browser-release-archive.py --platform-os windows` packs only a
diagnostic zip, with Dawn's fallback member being the versioned `chrome.dll`.


The Linux C frontdoor requests early GPU sandbox startup. Under forced Doe with
ANGLE GL on X11, Wayland or headless Ozone, the managed pre-sandbox hook maps
the fixed GLVND/Mesa EGL and GLX libraries before sealing the GPU process. It admits existing DRM character
nodes only after matching the collected GPU vendor and rechecking node identity.
The broker receives exact read-only GPU metadata/topology paths and trusted
system drirc files; metadata/config writes, home configuration and unrelated
files/devices remain denied. GLX capabilities and driver helper threads start
after the sandbox seals. Native Dawn, explicit ANGLE Vulkan/software and
late-sandbox policies keep their existing behavior.

That same route queries Vulkan's instance-extension metadata before sealing,
while the existing SONAME preloads keep ICDs resident. This lets the loader
register its own manifest paths on hosts where `/usr/lib` and `/lib` name the
same library. It adds no manifest parser and creates no Vulkan instance, device
or queue. Query failure preserves the actual result and count; successful
discovery does not establish adapter admission. The loader rescans manifests when
the provider creates its instance after sealing, so the broker also receives
read-only access to regular, root-owned, non-writable `*.json` files directly in
`/usr/share/vulkan/icd.d` and `/etc/vulkan/icd.d`. Chromium's existing list names
only architecture-suffixed spellings; Mesa hosts installing `radeon_icd.json`
otherwise report no C adapter. Driver libraries and directories stay denied.

For a Mesa host with a real X11 session and an already-built patched Chromium
checkout, the focused resource check compiles the actual owning translation
units and uses the real broker and GPU sandbox:

```bash
python3 browser/chromium/tests/test_linux_glx_resources.py build \
  --chromium-root /absolute/patched-chromium/src \
  --out /absolute/new-glx-cpu-build
python3 browser/chromium/tests/test_linux_glx_resources.py run \
  --binary /absolute/new-glx-cpu-build/controls \
  --provider /absolute/staged-fawn-linux/lib/doe/libwebgpu_doe_c.so \
  --out /absolute/new-glx-cpu-results
```

The check binds the actual DRM sysfs identity and compares unrestricted and
sandboxed accelerated GLX and Vulkan instance-extension metadata, including
failed-query transport and unchanged launch-route controls. It creates no GL
context, Vulkan instance, device or queue;
page WebGPU, native pixels, compositor output and browser acceptance require
their separate physical controls.

On that same early external X11 GLX route, a denied `sched_setscheduler` or
`sched_setaffinity` request for another thread or process returns `EPERM`. Self
and current-thread requests retain Chromium's existing target checks; other
scheduler operations and all other launch routes retain their existing policies.
This permits Mesa's optional worker priority and driver-thread pinning to fail
without terminating the GPU process. Denied workers keep their inherited
scheduler and affinity, which must be accounted for in any provider performance
comparison. The route also allows `fcntl(F_DUPFD_QUERY)`, which Mesa's loader
uses to compare a DRI3 descriptor with an already open device; it compares two
caller-owned descriptors and opens or grants nothing.

Fawn gives Mesa a shader cache of its own. The browser names
`<user-data-dir>/FawnMesaShaderCache` (beside Chromium's `ShaderCache`) with
`--fawn-mesa-shader-cache-dir`; before either sandbox start the GPU process
creates it owner-only, refuses an existing directory it does not own or that
others can access, and sets `MESA_SHADER_CACHE_DIR` to it with
`MESA_DISK_CACHE_DATABASE_NUM_PARTS=1`, so Mesa never uses the user's shared
cache. Mesa opens every database part whenever a driver creates its cache, and
each sandboxed open is a broker round trip: with Mesa's default 50 parts a fresh
profile's first heavy-particles job took about 1 s longer than with one part.
On the early external X11 GLX route the broker admits reads, writes, creation
and directory creation only below that directory, and the GPU policy allows
`flock`, an advisory lock on a descriptor the process already holds, which
Mesa's database takes. The broker never admits a directory through a
temporary-only permission such as `/dev/shm`. Other routes keep their policies;
there the variable only moves an unsandboxed driver's cache out of the user's.

Since Linux 6.8 a DRM file records the process that uses it; the first ioctl
from another process transfers it and waits for an RCU grace period. A brokered
open makes the broker that recorded process, so compositor Vulkan and the
provider's first adapter each waited about 20 ms on this route. After the broker
starts and before sealing, the route therefore opens each admitted render node
twice with `O_RDWR | O_CLOEXEC`. The broker client returns one of these files
only for an `open` of exactly that path and those flags which the policy already
admits; each is an independent file used once, and later opens use the broker.
No path, device or access is added to the policy, and unused files stay open
until the GPU process exits.

Forced Doe's default Linux WebGPU backend uses the provider's Vulkan adapter
independently of Chromium's compositor API. When the provider's adapter offers
`SharedTextureMemoryOpaqueFD` with `SharedFenceSyncFD`, the decoder requests both
and an `ExternalVkImageBacking` canvas is presented without a copy: the device
imports the VkImage's OPAQUE_FD memory once per backing (reimported after device
loss), each access imports the Skia semaphores' sync files as fences and repeats
the saved layout, and the provider's release fence becomes the backing's
end-access semaphore with the released layout. The route is chosen before any
import from the device features and whether the backing exports memory; an
admitted import or access that fails yields the error texture, never a copy.
Devices without both features and backings that cannot export memory keep the
Skia staging owner, including its synchronization, format conversion and access
lifetimes. Dawn's forwarding backend passes these descriptors, layout states and
sync files through; its other import types still report unimplemented. Chromium keeps its existing compositor; adapter blocklists and device
requirements still apply. Native Dawn retains its Vulkan-context/interop gate,
and explicit backend requests keep their existing selection.

The focused default-selector check compiles the complete decoder for the pinned
Linux and arm64 Mac configurations and executes the policy's CPU controls:

```bash
python3 browser/chromium/tests/test_linux_webgpu_backend_policy.py \
  --chromium-source /absolute/patched-chromium/src \
  --out /absolute/new-default-backend-cpu-results
```

These controls verify default selection, separately from physical adapter
availability, page WebGPU, presentation and release acceptance.

The CPU scheduler check compiles the real GPU policy, its factory and header
consumers, then installs that policy in owned fixture processes:

```bash
python3 browser/chromium/tests/test_linux_sched_targets.py build \
  --chromium-root /absolute/patched-chromium/src \
  --out /absolute/new-scheduler-cpu-build
python3 browser/chromium/tests/test_linux_sched_targets.py run \
  --binary /absolute/new-scheduler-cpu-build/controls \
  --out /absolute/new-scheduler-cpu-results
```

It verifies allowed self/current-thread requests, denied sibling/foreign
scheduler and affinity requests with unchanged targets, descriptor comparison,
and fatal controls for the default policy and other launch routes. It creates no GL context
or GPU work and does not establish browser acceptance.
