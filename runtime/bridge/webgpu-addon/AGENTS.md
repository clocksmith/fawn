# Native WebGPU addon

The N-API addon behind `packages/doe-gpu` ([charter](../../../packages/doe-gpu/catscan.json),
[JavaScript style](../../../packages/doe-gpu/STYLE.doc.jsonl)). It loads one provider
library: the C runtime (`libwebgpu_doe_c.*`) or an older Zig drop-in
(`libwebgpu_doe*`), which [nothing here builds any more](../../../docs/c-migration/MIGRATION.doc.jsonl#zig-is-retired). The C rules in [runtime/c/STYLE.doc.jsonl](../../c/STYLE.doc.jsonl)
apply to this C code; this file adds the addon's own invariants.

## Provider-neutral calls

- The selected provider path has an exact byte length; reject embedded NULs,
  truncation and invalid Win32 UTF-8. Windows resolves relative paths once to
  absolute UTF-16 and loads with DLL_LOAD_DIR plus SYSTEM32 dependency search.
  Never repair imports by changing PATH/CWD or falling back to another provider.
  Copy the first native loader operation/code/diagnostic before cleanup. Library
  residency remains on the existing process-lifetime owner, independent of GPU
  resource release. Actual CPU DLL-loader controls do not establish GPU support.
  Open candidates and close rejected/extra references outside the symbol-table
  lock. Named address lookup and table writes remain serialized by that existing
  publication owner; admitted C/Zig exports are ordinary functions, not foreign
  IFUNC resolvers. Do not create a second procedure registry to bypass this owner.
- A `doeNative*` symbol is an optional fast path. When it is absent, call the
  exact webgpu.h procedure the provider exports, or throw. Never fall back to a
  silent no-op, an empty result, or invented success.
- webgpu.h takes some callbacks only at creation. Uncaptured errors and device
  loss are passed in `WGPUDeviceDescriptor`, through a per-device slot
  ([doe_napi_device_events.c](doe_napi_device_events.c)), so that JS
  registration code is the same for both providers.
- A synchronous wait on a standard callback uses `AllowSpontaneous` with the
  atomic handoff in `standard_pop_error_scope`. A provider that delivers late
  frees the capture, so the wait never writes into a dead frame.
- An asynchronous wait for submitted work, and one for a buffer to be mapped, also
  use `AllowSpontaneous` with Doe's C runtime, whose progress thread then wakes JS
  ([doe_napi_queue_poll.c](doe_napi_queue_poll.c)). Another provider may notice
  completion only in `wgpuInstanceProcessEvents`, so there JS has to poll.
- `createComputePipelineAsync` and `createRenderPipelineAsync` settle their
  promises the same way ([doe_napi_pipeline_async.c](doe_napi_pipeline_async.c));
  with another provider they return `null` and JS creates the pipeline in the call.
  All of these wake JS through a [waker](doe_napi_waker.h), which outlives its
  environment while callbacks are still to come.
- Node unloads the addon when the last thread that loaded it ends, also while
  another thread still owes it a callback. `doe_library_keep` prevents that: call
  it before the first callback that may run after its environment has ended.
- An external holds a record of its native object
  ([doe_napi_handles.c](doe_napi_handles.c)). Wrap a new reference with
  `wrap_typed_ptr`, and a second external for the same reference with
  `wrap_borrowed_ptr`; before a release, take the object with `take_typed_ptr`.
  What is not taken is released when its environment ends, never when it is
  collected: `FinalizationRegistry` does that. A buffer whose mapped memory JS
  was given stays, because another thread may be reading it.
- A creator whose provider returns NULL returns `null` to JS instead of
  throwing. The provider has already reported the error to the device's error
  scopes or uncaptured-error callback; JS returns an invalid object, or throws
  when nothing observes errors. The addon never wraps a creation in its own
  error scope, which would hide the error from the caller's scopes.
- Provider errors have one route: the device's uncaptured-error callback,
  registered for the device's lifetime, appends each to the device's log
  ([doe_napi_error_log.h](doe_napi_error_log.h)) and advances the shared
  sequence. JS takes the log in order (`deviceTakeErrors`) and owns every error
  scope; the Node package pushes no native scopes.

## Values and layouts

- Every name-to-value table uses the pinned
  [webgpu.h](../../vendor/webgpu-headers/webgpu.h) value. Prefer the
  header's enumerator name to a literal. The Zig runtime numbers the RGBA16 and
  RGBA32 texture formats differently and starts stencil operations at zero;
  `g_zig_enum_order` translates those at the provider boundary only.
- Leave an omitted optional value omitted. That means `Undefined` for operations
  and aspects, and `WGPU_COPY_STRIDE_UNDEFINED` for strides. Do not default it
  to a value the spec forbids for that format or copy.
- A `WGPU*` typedef in `doe_napi_internal.h` that shares a webgpu.h struct name
  must list the header's members in order. Extensions travel in the chain, as in
  the header, never in members appended to a standard struct. The only appended
  members are those listed in `TRAILING_EXTRAS`, each with its Doe consumer.
- `packages/doe-gpu/scripts/native-abi-layout.js` enforces this on every addon
  build. It checks member lists, `sizeof` and every offset. Mirrors private to
  one `.c` file sit outside the check and must match by hand.

## Checks

- `npm run test:contracts` in `packages/doe-gpu` runs these:
  - `addon-enum-values.test.js`: every numeric table matches webgpu.h, and a
    new table must be registered.
  - `addon-source-size.test.js` checks the 999-line cap for every addon file.
- Run `make -C runtime/c check-style` from the repository root for the
  shared license, header, diagnostic and conditional compilation rules.
- Run behavior changes on the C runtime:
  - `node test/integration/<file>` on `libwebgpu_doe_c.*`, resolved from
    `DOE_C_STAGE`, `.cache/doe-c-packages/<HEAD>`, or the staged platform
    package;
  - `make -C runtime/c check-js STAGE=<stage>` for the C first-kernel gate.
- A change to `g_zig_enum_order`, or to a call only the Zig drop-in takes, also
  needs a run with `DOE_WEBGPU_LIB=<zig-lib>`. The migration page above says how
  to build that library.
- Report the adapter each run used.
