# Owned C shader results

`include/doe_shader_artifact.h` adds local-build serialization of specialized
target bytes and every typed reflection span. No process pointer or allocator
callback is persisted. Import binds immutable source/policy, selected entry,
ordered override key/value bits and Metal coverage policy; validates checksum,
bounded spans/references and an iterative acyclic type graph; and retains the
source module through allocator callbacks and the imported artifact lifetime.
The native owner independently binds all loaded producer/consumer images and
owns optional filesystem persistence. This format is neither a stable portable
ABI nor authentication against an actor able to rewrite the user's cache.
`make -C runtime/c/native check-shader-cache` exercises serialization for all
three targets, malformed spans/cycles, callback mutation, OOM and release.
Shader ownership still contains no cache policy or device owner.

Authored and focused-host-checked, consumed by the current default C native
provider. Default selection does not establish independent or physical qualification.
This is the persistent ownership half of the standalone C compiler boundary:
one compilation pipeline, copied source/compiler identity, exact immutable target,
types, resource layouts, sparse texture/sampler descriptors, graphics IO leaves
and separate entry closures. ABI6 handle and stage interface descriptors are retained
in the same owned allocation,
not represented as fabricated buffer layouts. Static-library consumers rebuild
with this internal view header; the retained versioned compiler records do not grow. It follows the allocation,
clone/deinit and entry-binding responsibility of the retained
TranslationInfo owner,
without pretending that standalone reflection supplies its dispatch/texture
preconditions or complete production cache semantics. Metal slots and per-entry
size-buffer facts are retained directly from compiler ABI12, not recomputed.

The caller supplies explicit compiler capacities and allocator hooks. By default,
these remain hard budgets. Explicit `grow_pools=true` treats semantic pools as
initial sizes and retries only a named compiler exhaustion report through
`doe_compiler_pool_growth.h`; native default shader admission opts in. Source and
ABI depth/representation limits remain hard. Semantic errors, malformed reports,
requirements failures and allocation failures never trigger another attempt.
Growth copies the existing owned input snapshot into the next allocation before
freeing the old allocation; it never rereads mutable caller input on retry. A
module retains the grown validation policy; specialization grows a private copy,
not the immutable module. Allocation rollback leaves outputs and live artifacts
unchanged. The same policy covers direct emission, symbolic validation and
specialization, including override/sampling/translation pools.

Additional
interface-attribute and stage-interface capacities are explicit options; zero
retains compute-only admission rather than inventing hidden capacity. Graphics
entries retain actual stage and zero compute metadata. Compiler ABI20 prepares one
analysis in caller-owned temporary workspace, then publishes retained metadata and
code into exact owned spans. Text serialization uses separately queried exact
scratch storage, which is released with the analysis workspace before the shader
handle is published. No second parse/validation, hidden compiler cache or output-size
heuristic is involved; existing ABI1-19 semantics remain intact. Only actual pool
exhaustion can retry preparation under the opted-in growth policy.
The temporary workspace is released before publication. One owned allocation
contains the retained result. Identity matching compares exact source, explicit
compiler identity and entry selection, not hashes alone. It is not a cache.
Inputs/output/error spans must be valid, disjoint and stable through the call;
allocator hooks return fresh suitably aligned storage and may not mutate inputs.
Retained views require a live reference. No GPU or device lifetime is acquired.

Build the C compiler first, then run (paths may be absolute):

```sh
make -C runtime/c/shader test BUILD=/tmp/doe-shader \
  COMPILER_LIBRARY=/path/to/libdoe_compiler.so
make -C runtime/c/shader sanitize BUILD=/tmp/doe-shader \
  COMPILER_LIBRARY=/path/to/libdoe_compiler.so
```

The focused test covers two entry closures, exact identity, copied source,
allocation failure at both acquisition points for buffer, image and graphics modules, error
cleanup and retained views, flat IO leaves and per-entry stage identity. Compilation
is not device execution.
Sanitizers instrument this owner; the selected compiler library has its own
instrumentation status. LeakSanitizer is disabled in the ptrace cloud environment;
allocation counters check this owner's cleanup, not universal leak freedom.
The first local test exposed an adapter mistake: ABI5 measurement requires a NULL
output descriptor. That was corrected without changing compiler semantics.

`make test-vulkan-images BUILD=/tmp/doe-shader COMPILER_LIBRARY=/path/to/libdoe_compiler.so`
is an optional real backend consumer of newly compiled WGSL, not a prebuilt shader.
It checks texture dimensions, integer loads, level-zero sampling at reversed
coordinates, storage-image writes, 72 invocations into 64 pixels, and early caller
release against a 256-byte CPU result. The image and sampler metadata remain owned
through pipeline creation. The target uses the Vulkan owner's canonical sources.
Software adapters require explicit `NATIVE_ARGS=--allow-software`; select an ICD
only in that process environment. A software pass does not qualify physical GPU
execution or the not-yet-integrated public WebGPU texture APIs.

`make test-vulkan-graphics BUILD=/tmp/doe-shader COMPILER_LIBRARY=/path/to/libdoe_compiler.so`
compiles real WGSL vertex and fragment entries, retaining their typed IO and target
in the same owned artifact. It renders an asymmetric top-half rectangle with a flat
integer varying and checks all256 readback bytes after early shader/vertex/view/
pipeline releases. Explicit WebGPU viewport mapping belongs to the Vulkan backend;
the compiler leaves source position unchanged. Software opt-in is the same as the
image target. This is a single-color offscreen developer integration, not full
render-pipeline validation, public graphics API, interstage device-limit or physical
qualification. No retained Tint binary is substituted for either stage.

Entryless WGSL modules are valid owned artifacts: NONE selection preserves their
validated metadata but yields zero words and entries, not a fabricated Vulkan
shader. Pipeline creation still requires a real selected entry. Matrix records
use explicit ABI8 column/row/stride metadata; the owner copies it without a
second layout calculation. Empty/library/matrix controls exercise both acquisition
failures, exact source identity, retained views and final release.

Add `NATIVE_ARGS="--allow-software --demote"` to the graphics consumer for
explicit optional demote feature selection and an asymmetric discard-pixel oracle.
The baseline and demote modes pass on SwiftShader with early caller releases;
this does not qualify physical hardware, derivatives or helper-invocation parity.
An unavailable requested feature reports SKIP77 rather than substituting OpKill.

The default SPIR-V artifact selects explicit compiler ABI9. Atomic records retain
their referenced scalar type and non-constructible flag; they are not ordinary
scalar values. Buffer layout remains the compiler owner’s result. Both acquisition
faults and retained-view lifetime are checked for atomic-containing modules.

Explicit `DOE_SHADER_METAL` artifacts select ABI12 and own the exact emitted MSL,
selected entry names, dense per-entry buffer/texture/sampler slots and size-buffer
metadata in the same reference-counted allocation as whole-module reflection.
There is no SPIR-V intermediate or target fallback. Target identity participates
in exact artifact matching. Runtime callers still supply the bound byte lengths;
this owner does not infer binding sizes from WGSL or duplicate slot allocation.

Metal measurement determines exact text staging space, so creation uses three
fallible acquisitions: a measurement/input-snapshot workspace, a private artifact
that receives those saved inputs, then the publication workspace. Each is checked independently, failure leaves the caller's
artifact untouched, and retained views remain valid after source/option lifetime
ends. NONE-selected entryless modules own empty text rather than fake shaders.
Focused C/C++ and owner ASan/UBSan controls cover these paths and target rejection;
no Apple SDK or physical execution is claimed by those host checks.

Explicit `DOE_SHADER_HLSL` selects the additive public ABI11 text facade. One
owned artifact retains exact HLSL bytes, whole-module reflection and separate
typed `hlsl_bindings`/`hlsl_entries` spans. These contain compiler-owned register
namespaces/spaces, descriptor stride, exact entry names, bundle selectors and
per-entry wave/dispatch-CBV requirements. Metal slot/size spans stay empty for
HLSL, and HLSL spans stay empty for the other targets. The same measured text
allocation path, three acquisition failures, target-aware identity comparison and
retained-view lifetime apply. No native frontend re-parses HLSL or WGSL; no DXC,
Windows SDK, GPU execution or D3D12 public integration is established here.

## Entry-specific Metal and semantic policy

`DOE_SHADER_METAL` now consumes additive compiler ABI12 and retains separate
`metal_bindings`/`metal_entries` spans. Each entry identifies its exact row range,
so a resource shared by entry closures can have different dense slots. Legacy
ABI10 `target_bindings`/`target_entries` remain empty for these artifacts; no
record reinterpretation or runtime slot inference occurs. This static-library
view is rebuild-required; versioned compiler ABI1–11 records remain unchanged.

`doe_shader_options.semantic_flags` accepts only named compiler semantic bits
(currently standard uniform layout and core binding identifiers), never output or
measure bits. The exact saved value is passed to both measure and fill for every
target and participates in `doe_shader_matches` independently of caller identity
bytes. Zero preserves standalone conservative defaults. Native shader composition
selects semantic policy through its single native owner. Shader ownership itself
does not advertise backend features.

## Symbolic modules and selected-entry specialization

`doe_shader_create` retains its legacy contract. The separate
`doe_shader_create_module` validates the whole original source through compiler
ABI13 with explicit override capacity and NONE selection. It owns source,
compiler identity, allocator/capacity/policy options and copied override/entry/name
metadata. `doe_shader_borrow_module` exposes that immutable symbolic metadata;
ordinary executable borrow rejects module-only handles without touching outputs.
No executable layouts or default values are fabricated for an unspecialized module.

`doe_shader_specialize` uses the same saved module/options, AUTO or NAME selection
and typed override key/value rows. Keys and raw double representations are copied
before both compiler passes. Caller rows are revalidated against their admitted
copy extent after allocator reentry; source/identity bytes and entry selection
use one saved input across measurement and publication. The compiler owns key validity, conversions,
defaults, dependency evaluation and the selected closure; this owner does no source
substitution. Each separate artifact owns exact code/reflection/value spans and
retains its immutable source module. Caller module/source/options/value lifetimes
may end while artifacts remain referenced. Temporary snapshots/workspaces release
before success publication, and failed replacement preserves existing artifacts.

Specialization now uses additive ABI16 with explicit `sampling_pairs` staging
capacity. Each artifact owns immutable selected-entry texture/sampler pair rows
from the compiler, with a completeness flag distinguishing known-empty metadata
from legacy artifacts. Pair spans share the existing allocation, rollback and
module-retained lifetime; this owner performs no source or call-graph analysis.

All targets publish one executable entry at index0 with its declared name/stage;
resource ordinals and target-specific slots/registers come from the compiler.
Legacy identity matching deliberately rejects new handle kinds.
`doe_shader_specialization_matches` conservatively requires the same immutable
module instance, entry selection and ordered exact key bytes/double bits. Signed
zero and differently ordered input rows remain distinct; this is not a cache or
an equivalence claim.

`make test` includes C/C++ ABI13 module/specialization controls for all targets,
selected workgroup layouts, unused required siblings, ID/default/invalid values,
source/policy copying, entry stages, allocator-failure rollback and retained
lifetimes. It also checks errno and four rounding modes. `make sanitize` exercises
both legacy and specialization ownership; report whether the linked compiler is
instrumented separately. These controls do not execute shaders or qualify SDKs,
physical GPUs or the complete native migration.

`test_growth` covers all three targets, fixed-policy opt-out, source bounds,
retry snapshot mutation, every direct/module/specialization allocation failure,
and retained-module lifetime. The old unknown-option test used bit64 after it
became `DOE_COMPILER_DISABLE_SUBGROUPS`; it now explicitly accepts that named bit
and rejects the unassigned bit1024. This corrects the test's classifier, not a
change to supported compiler semantics or a waiver of a frozen independent gate.

### Compile-time benchmark

`make bench-bin` builds `bin/doe-compile-bench`, the Doe side of the Tint comparison
in `bench/native-compare`. It times `doe_shader_create` in process for MSL, HLSL or
SPIR-V, with the starting pools the native provider uses. Build the compiler first:
`make -C ../compiler compiler-core`.

### Nonfatal module diagnostics

ABI18 module validation retains warning/info notices in the immutable module
allocation, alongside source and entry metadata. `doe_shader_get_diagnostics`
returns a borrowed notice span while the artifact is retained; specialized
artifacts retain the source module. NULL and direct/nonmodule artifacts report
zero notices. Fatal validation preserves the existing error and publishes no
partial module; `doe_shader_create_module_diagnostics` optionally retains
allocator-owned warning/info notices accumulated before a fatal source error
(released via `doe_shader_diagnostics_release`) while still leaving `*out`
untouched. See the compiler's [diagnostic contract](../compiler/DIAGNOSTICS.doc.jsonl)
for global and lexical policy semantics, source locations, and old-ABI transport
limitations.

Selected HLSL specialization now requests the compiler's explicit ABI19 profile
in the existing measure/fill transaction. `doe_shader_hlsl_profile` borrows that
immutable record without changing legacy view layouts. A separate HLSL artifact
envelope binds the record and exact legacy artifact with one integrity digest;
its reader restores the record on existing cache hits after structural checks.
Legacy artifact bytes/APIs remain unchanged and legacy imports stay uncertified.
These local-build records are not authentication. The upstream cache still owns
compiler/image identity and persistence policy. `test-hlsl-profile` exercises
restoration, corruption, allocator reentry/failure and retained ownership.
