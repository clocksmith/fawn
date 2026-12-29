# Public C native frontend

This owner converts the pinned public WebGPU ABI and orchestrates existing owners.
Do not create a second resource reference count, command store, callback queue,
compiler parser or backend. Device and adapter references belong here; resource
handles alias the resource owner, and instance handles alias the accepted instance.
Never call a foreign callback under a device mutex. A pending backend submission
keeps every resource lease until proven terminal. Unimplemented exports remain
absent; do not generate placeholder success symbols to satisfy a symbol inventory.
Doe extensions (`doeNative*`) keep the signature that the addon or a native
fixture resolves, first set by the retired Zig runtime: declare each with `DOE_NATIVE_EXTENSION` in an
`include/doe_native_*.h` header and list it in `EXTENSION_SYMBOLS.txt`;
`tests/audit-exports.py` requires the header, the inventory and the library's
exports to agree. An extension reports real work
or a real diagnostic, never a fixed success the addon would pass through.

Device loss is an independent callback obligation with a weak device identity,
not a second device owner. Clear it before the last external reference drops;
callback delivery may retain storage only while snapshotting under its mutex.
Keep synchronous construction distinct from callback scheduling and pending
queue progress. Before worker publication, acquire process-code residency without
holding device/resource locks. POSIX retains one loader reference per provider image;
Win32 uses InitOnce and a permanent FROM_ADDRESS|PIN loader pin, with no ordinary
LoadLibrary fallback. This code residency survives to process exit; GPU/resource
leases settle independently. The pending owner retains
one device lease and observes completion; do not add a second queue or report
unknown work as terminal. Vulkan, Metal and D3D12 submissions return once accepted.
Metal admits tracked directly bound buffers/textures after proven accepted
predecessors on its existing ordered queue. Unsubmitted, untracked and unknown
owners remain exclusive. Discard provisional uncommitted BUSY work before
settling a specific accepted predecessor and recording again; unknown/failure
never retries. D3D12 buffers admit later GPU
uses through known-fenced acceptance on their existing ordered queue; recording
reservations remain exclusive and completed initialization remains separate.
D3D12 discards provisional native work before any remaining texture/query
conflict wait matched to its accepted common pending owner. Writes/submissions
need no device-wide drain; Synchronous CPU reads wait only for their resource's accepted
owner; MapAsync reserves its generation and returns an admitted future before
readback or waiting. A context-owned event
lease permits unlocked observation without retaining a command shell or creating
another submission owner. Revalidate after every unlocked wait. The worker waits outside the
device mutex under an actual native handle lease, then observes completion
under that mutex. Routine settlement polls, and
running work is never a failure. Queue completion captures the current submission
serial and returns an admitted future; later work cannot delay that obligation.
The progress owner prepares maps only after the buffer's accepted owner retires,
and publishes readiness through the existing callback owner outside the mutex.
Preserve callback modes, generation cancellation and exact terminal diagnostics.
Explicit WaitAny may block; registering MapAsync or WorkDone must not.
After callback admission, an already-complete queue obligation or available
direct mapping may publish readiness without a worker hop. Select only that
record through the same pending/readiness owner, outside-lock callback delivery
and generation checks; registration never performs copy-backed readback.
Idle final release joins the worker.
For Metal, every committed command registers a native completed handler. Submission
and lease drops alone do not wake a live device's worker. Pending asynchronous
callback obligations observe that handler and wake progress; destruction arms it
for remaining retirement. The handler never takes the device mutex or retires
state. Its completion record outlives the device; detach precedes destruction of
the worker condition. Metal idle/timed waits and all handler/new-record/join
wakes use the completion mutex. The worker hands off its depth-one device lock
only while holding that mutex, then releases it before reacquiring the device
lock; handlers never acquire the device lock. Unknown completion retains all submission/resource leases.
Settle oldest first and preserve the first background terminal error for a
public operation to observe.

Use the private host primitives for mutexes, conditions and real thread handles.
Condition waits hold the recursive device mutex at depth one. Publish the thread
record while holding the same mutex its entry acquires; never detach or free its
storage before startup fields are consumed. Join outside that mutex under the
existing caller lease; self-detach consumes the stored real handle under the
worker lease. Failed initialization must destroy partially live host primitives
before freeing storage; failed join/detach retains its handle obligation.

Error transport is an owned value over the existing native_result mapping, not
another status or recovery engine. Snapshot operation, signed native code and
bounded diagnostic before backend release; preserve the first terminal detail
through background settlement. Format after unlocking, and copy the formatted
message into every deferred pipeline, queue or map delivery. A borrowed stack
message or a successful recovery must not replace the original failure detail.
If callback admission fails after an operation consumed or produced an error,
deliver that error through native_error outside locks before dropping the call's
protecting device/resource lease. Successful untransferred results still release
through their existing owner; never fabricate a completion future or error queue.

Pipeline-layout required slots and usage conflicts belong to the resource owner.
Skip canonical empty slots rather than inventing a native binding requirement.
Carry typed resource/backend allocation and execution failures to the public ABI;
never collapse every failed constructor or submission to Validation.

Query resources own identity/count/recording admission. Each backend owns
real clock calibration and in-command GPU nanosecond conversion. Compile the
shared source leaf for that backend before publishing an enabled feature. Never replace this with CPU postprocessing
or raw tick success. Distinguish terminal failure from unknown completion while
preserving typed error status and all pending leases.

D3D12 indirect dispatch prepares its shared device-owned guard only after a real
indirect command passes resource admission. WGSL/DXC compilation and release run
outside the mutex under an existing device lease. Serialize native PSO publication,
recheck device state after compilation, and retain the guard through command
retirement. Direct compute pipeline construction does not prepare this helper.

D3D12 graphics projects each selected compiler entry into the canonical binding
union, preserving module-local identity and stage visibility. Pack VS/PS resources
into one resource heap and one sampler heap per draw; never bind competing heaps
of the same type or remap registers. Keep attachment operations on the whole pass,
including empty/zero draws, with real initialization/discard clears and existing
pending/resource leases. Explicitly reject state outside the currently composed
envelope; partial source coverage cannot claim retained graphics parity.
D3D vertex inputs use canonical scalar/size/alignment and required-slot owners,
then typed SDK formats/queries. Preserve holes, zero strides and logical ranges;
aggregate vertex/shader read states per allocation. Do not CPU-decode data or
turn missing native format support into a silent fetch substitute.
Keep reported limits composable with resource-owner admission. Render-target byte
budgets use that owner's format costs, independently of texel allocation sizes.
After shared typed stage-interface validation, derive the vertex-output projection
from selected fragment input locations in compiler reflection. Pass that mask to
the compiler-owned HLSL guards through the SDK adapter before taking device locks;
never trim WGSL computation, rewrite reflection or infer linkage by parsing HLSL.

Graphics consumes compiler-owned stage/resource/interface reflection and canonical
resource-owned pass/bundle snapshots. Preserve the whole pass when lowering to the
backend, including empty LOAD/CLEAR and ordered occlusion events. Empty vertex
slots differ from explicit Vertex/Instance slots without attributes. Do not invent
buffers or drop historical usage; use the resource owner's required-slot rules.
Metal vertex formats use SDK-bound native identities after shared scalar admission.
Enforce public offset alignment from canonical format bytes; native component
alignment alone cannot establish WebGPU admission.

Depth/stencil initialization belongs to the backend's existing per-aspect command
state. Use real attachment clears before publication and after Discard; never add
frontend availability bits or a fake color attachment. Public Plus format backing
and optional feature identity are distinct. Preserve canonical absent-aspect,
read-only and view-default admission when converting pinned ABI sentinels.
Canonical depth/stencil aspect formats are public identities: combined Metal depth
views retain the native parent format, while stencil uses its X24/X32 view. Private
format-view permission never expands public viewFormats. Initialize sampled stencil
through legal parent attachments; an X-format shader view is not an attachment.

Optional color and fragment stages remain genuinely absent; never synthesize a
shader or attachment. Debug balance belongs to each existing recording owner.
MSAA resolve and discard use the backend's same attachment initialization state.

Backend selection is one tagged payload on the existing device and pending owner.
Never read another backend's union member or introduce a parallel queue/refcount.
Unsupported selections report unavailable without fallback. Metal shaders consume
compiler-owned MSL entry/slot/size metadata; do not parse source or substitute a
SPIR-V artifact. Distinguish chosen frontend limits from queried device and actual
per-pipeline limits. Host native-call ledgers are not GPU execution evidence.

GPU-recorded program support is reported per device by the backend test that
prepare applies: Vulkan on any OS. NULL and every other or unknown backend
report 0. Never gate it on the host OS or a process-wide flag.

The advertised host-replay program entrypoint lowers through the same tagged
backend, resource replay references and pending command owner. Keep reusable GPU
recordings Vulkan-only; do not impose that restriction on fresh host replay.
Prepare programs with the resource owner's reversible reservation; publish only
once all native creation, recording and sealing succeeded. Release unpublished
native artifacts before aborting the reservation, and finish rollback before
external error delivery or fallback. A published program remains permanently
claimed. Early program release drops only its own holders; unresolved replay and
native commands retain theirs. Cleanup uses typed release, including Undefined no-op.

Indirect conversion uses backend-owned generated guards and private scratch on the
existing command owner. Never CPU-read caller arguments or invent a second bounds
engine. Compile the exact guard source, preserve original argument bytes, and
retain unknown work; discard failed terminal helper storage before reuse.
Metal's immutable device guard survives terminal command failure until device
finalization; per-dispatch scratch belongs to the existing command leases.

Descriptor-chain presence is ABI conversion, not a second validation engine.
Preserve explicit zero draw budgets and delegate accounting to resource packets.
Platform build recipes must keep one export inventory; never make a missing
platform suite report the success of a narrower host-only substitute.

Public shader resources retain validated immutable modules, not executable
whole-module artifacts. Select the declared stage by name/type, specialize its
constants through the shader/compiler owner and use the resulting single entry at
index zero. Keep ordinary module/device call leases through preparation. Temporary
executable artifacts outlive native pipeline creation and drop outside every owner
lock; frontend code converts ABI spans without evaluating override expressions.

Loaded-image cache identity hashes validated readonly loader memory, including
mapped padding, with the same domain/offset/length/content keys. Normal builds
hash without copying. ASan builds alone copy each budget-checked foreign extent
into owned bytes before normally instrumented SHA; only the private foreign
copy boundary excludes address instrumentation. Never unpoison globals, omit
padding, substitute file bytes or publish identity after extent/allocation failure.

Native shader semantic policy has one owner, native_shader_semantic_flags.
Every target's measure/fill and WGSL feature reporting must consume that policy;
an advertised compiler language capability must have public module, pipeline and
execution controls. A `requires` directive checks selected support and never
enables it. Preserve standalone compiler/shader conservative defaults, and do not
invent a backend feature requirement for compiler-owned raw uniform lowering.

Surfaces enable WSI only through an explicit compatibleSurface adapter; never
add platforms implicitly or substitute an offscreen image. Vulkan present attaches the
frame to a private command object on the existing pending owner and retires it by
the backend presentation fence, never by command completion or queue idle.
Metal presentDrawable registers presentation with the native scheduled handler;
Apple permits releasing the caller drawable after registration. The Metal owner
conservatively retains that lease through actual GPU completion, preserving
unknown work. presentedTime may be zero for skipped frames and is not a resource
retirement fence or WorkDone condition; completion does not claim display timing. Take
the surface mutex before any device mutex, and report errors after both unlock.
Reserve a typed surface-retirement record before publishing configuration. Arm it
on the same pending list before dropping the last public/frame lease when acquire,
discard, present or caller-held frame state remains unresolved. A command fence
never substitutes for the presentation fence. Worker cleanup keeps the record
linked while dropping the device mutex to acquire the surface mutex; use an
ordinary surface lease for that handoff. Transfer each completed record once and
drop configuration/pending leases outside both locks. Unconfigure has no public
error delivery and therefore must use nonconsuming progress. Cleanup-only surface
records do not delay command WorkDone or create queue errors; genuine unknown
command records still require proven terminal completion.

Public consumer tests select adapters only through tests/adapter_class.h
(adapter_class_options, adapter_class_require) and end PASS lines with
adapter_class_scope(), so one binary runs on the CPU fallback adapter by default
and on a GPU under DOE_C_TEST_ADAPTER=physical. DOE_C_TEST_BACKEND defaults to
Vulkan; explicit Metal selects the native-only Metal adapter and must not claim a
queried integrated/discrete subtype when the provider reports Unknown. Add every
adapter-using client to PHYSICAL_CLIENTS; window-system clients belong to check-present and exit 77 (skip,
never pass) without a display. Never hard-code forceFallbackAdapter or a CPU label.
Adapter selection is by class, and device contexts reopen the adapter's hardware
by UUID; never select or recreate by enumeration ordinal.

Metal compute and render conversion share the selected-entry ABI12 mapping and
one typed resource-snapshot helper. Sparse public group/binding numbers never
become native slots. Validate each row's entry/resource/table/slot identity and
per-entry span; legacy ABI10 rows are not interchangeable. Vertex and fragment
namespaces can differ even for the same public binding. The native buffer-size
table uses the compiler's actual buffer slot; never invent another size index. Allocate vertex-fetch slots around the selected vertex resource/size
slots, preserving canonical empty vertex slots. Whole passes lower once through
the existing backend attachment owner, including empty clear/load and discard.
Never publish a public texture until its real initialization is ordered before
every access; unknown initialization retains the private allocation on the
existing pending owner. On Metal (owner authorized 2026-10-31) creation never
waits: an attachment-capable texture starts uninitialized and each recording
path clears its missing aspects in the same command first; other formats submit
their staged zero upload asynchronously, and that command stays the texture's
recording owner until it retires. Metal destroy() frees the texture with all of
its native views (shared storage), and a buffer's allocation, at once or when
its recording owner retires.
On Vulkan, texture zero initialization is queue-ordered before any access
instead: it records into one device batch that the next submission flushes
first (as do the 64th texture it holds and any texture destroy(), so retention
stays bounded), and a failed batch poisons its textures (queue-ordered initialization).
Depth/stencil transfers, indirect/indexed render guards and sample-mask support
must be admitted by their actual composed path, not inferred from another backend.

D3D12 devices reopen the selected adapter by its exact LUID and software identity.
The compiler owns HLSL entry names, bundle indices, registers and dispatch metadata;
the SDK adapter never interprets WGSL. An explicit ABI19 profile may select
compute FXC501; imports/legacy artifacts retain DXC600/620. Restore profiles through
the shader-owned integrity envelope, never text/flag inference. Load the exact dependency beside the
provider, compile before taking the device mutex, and release compiler modules
after unlocking. Keep logical binding lengths distinct from initialized private
CBV padding. Transient upload/readback buffers belong to the private command's
existing leases; unresolved work keeps the common pending device lease. Caller
release alone never clears that native command pointer or authorizes cleanup.
Report only composed frontend limits/features; SDK guarantees and private-backend
controls never establish missing public graphics or presentation behavior.

D3D12 queue writes record into one open per-device command that the next queue
submission adopts and extends (one execution, one fence); every other recording,
CPU read, map and work-done drain submits it first, and its copy log re-records
the writes when an adopted recording fails. The backend AGENTS.md owns the rule.

D3D12 buffer creation CPU-zeroes READBACK resources before publication unless
D3D12 zeroed them at creation (backend AGENTS.md owns the rule). DEFAULT
initialization uses full-width zero copies accepted through the existing common
pending/device owner; later GPU work inherits known-fenced initialization, while
CPU maps still wait for the actual buffer owner. Typed MapWrite|CopySrc intent
selects zeroed UPLOAD and exact mutable range lending. mappedAtCreation alone keeps
DEFAULT/storage with its zeroed CPU shadow; preserve cancellation, written ranges
and allocation/publication-failure leases. Texture creation accepts queue-ordered zero initialization asynchronously;
its exclusive pending texture owner still gates later use. Never drain unrelated
work merely to create a texture.

D3D12 image bindings use the compiler's selected handle/class/register records.
Runtime samplers copy canonical immutable values into the command-owned heap;
never infer a format from an unrelated bound view or cache borrowed descriptors.
Read-storage SRVs retain logical STORAGE admission and share compatible read
transitions with sampled aliases. Whole 2D views remain the explicit envelope;
additional dimensions, formats and public graphics require their actual bridge.

DXGI shared textures retain the existing canonical memory/texture/command owners.
Producer fence waits are GPU dependencies queued by the next submission, so one
access joins open queue writes and the frame in one submission. A Begin with producer
fences first submits an earlier access's unsubmitted waits: they never share a signal. An
unused access submits its own waits at End and forwards that point, exports borrow a cached timeline handle and
imports own independent duplicates. An access records only through its matching active texture. Keyed End reserves an
exclusive ENDING state before its owner wait unlocks; recheck that reservation,
texture availability and device state afterward. Failure retains the original
access/key/unknown-command obligations; another End/Begin never commits its state.
The dedicated Windows shared-memory fixture builds with the native DLL; `--warp`
execution verifies CPU software only and carries `adapter_class_scope()` on results.
