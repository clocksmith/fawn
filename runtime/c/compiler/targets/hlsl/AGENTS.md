# HLSL target owner

Keep this private adapter on the shared C typed IR. Do not duplicate admission,
constant semantics, module closure ownership or the parser. `hlsl.h` owns the
borrowed-module/output contract; this directory does not select a public target.
The additive public ABI11 facade in `../../include/doe_compiler_hlsl.h` calls this
same serializer. Keep its private metadata staging attached to actual register
declarations and entry emission; do not recreate register/feature policy in the
facade or a runtime consumer. Existing ABI10 Metal records never become HLSL records.

Explicit ABI19 alone requests a conservative profile certificate after complete
selected-entry emission. Keep ABI11 flags/text and old facade workspace sizes
unchanged. Classify primitive/aggregate types, storage tails, resources, reachable
instructions/functions and module-wide helper declarations through the closed
typed subset in `profile.c`. Unknown features or exhausted certification work
retain SM6; native16 remains SM6.2. Never certify from zero flags or WGSL patterns.
Every new target helper/syntax path must preserve that classification and actual
FXC corpus controls before acquiring SM5.1 certification. A store to a function
variable's array or vector element at a computed index is not certified: FXC
rejects it (X3500) because Doe's arrays are structure members. SDK compilation and
device/numeric execution remain separate evidence.

- Resource identity is the resolved declaration index. A selected entry emits
  only its static resource/workgroup closure and reachable function bodies.
  Bundles isolate entries with DOE_HLSL_ENTRY; do not merge equal binding numbers
  from different entries or put unrelated handles in a common argument context.
- Structured buffers are uint words with exactly four-byte descriptor stride.
  Use the shared byte layouts for offsets, array strides and member transfers;
  HLSL struct or cbuffer packing is not WGSL layout. Never copy resource padding.
- Storage and uniform buffer accesses, including runtime-array tails and atomics,
  clamp every index: `min(uint(index), last)`, where last is a fixed array's or
  vector's extent minus one, or for a runtime tail (bytes - tail) / stride - 1 when
  at least one element is bound and 0 otherwise, emitted branch-free as
  `max((bytes - min(bytes, tail)) / stride, 1u) - 1u` (FXC compiles the equal
  conditional form measurably slower). A negative i32 index reinterprets
  as a large uint and clamps to last. A clamped access lies inside the declared
  extent and runs unconditionally: no zero load, no dropped store, no access guard.
  A runtime tail stays inside its binding; a fixed path stays inside its type.
  Admitted bindings cover the reflected minimum (the fixed size, plus one tail
  element), so both hold for every validated binding. A zero-element tail
  (possible only below that minimum) clamps to element 0, which begins
  at or past the binding end; D3D12 buffer-view bounds read zero and drop writes
  there, so no memory outside the binding is touched. WGSL robustness permits
  any in-bounds element.
- The byte size of structured storage comes from its view (GetDimensions), which
  covers exactly the bound range. Raw views may be padded: entries that bind raw
  storage read the runtime-supplied DoeStorageSizes table (b2, space7; one uint per
  canonical resource, the bound range bytes) and carry the flag STORAGE_SIZES.
- Workgroup zero initialization is cooperative, as in the Metal target: every
  typed leaf path flattens its array dimensions into one index domain that the
  entry's invocations stride over (one writer per element), then one barrier.
  Never have one invocation assign a whole aggregate: DXC -O3 scalarizes every
  element (one array<f32,2048> root cost about 0.5 s per pipeline).
- Workgroup, private, function, value and immediate roots clamp each index the same
  way, as in the Metal target. A guard is a branch, and one per access made up most
  branches of matrix shaders. A literal index is clamped when the text is written.
  Preserve IR value snapshots, source-order call arguments, short circuits and
  continuing paths.
- A scalar IR constant has no value local: every use writes its literal
  (`asfloat(0x...u)`, `0x...u`, `asint(...)`). A vector constant is written in the
  same way, one literal for each lane, where its value is assigned. Matrix, array
  and struct constants keep their `doe_constantN()` functions.
- A move is a swizzle, a part of a value at fixed indices, a vector constructor or
  a vector constant. It has no value local when `assignment.c` finds its value
  written exactly once, in the region that assigns it: its text stands there. At
  most eight moves nest. Anything that calculates, reads memory or a variable,
  calls or has an effect keeps its own statement, and so does a value that takes
  a computed index. Folding calculations too changes the DXIL of many programs.
- A value local drops its zero initializer only when `assignment.c` proves it:
  its first assignment is unconditional at its own statement (`hlsl_define`) and
  every reference follows it in the same structured region or one nested inside.
  Branch arms, cases and short-circuit sides are separate regions; a loop's body
  and continuing are separate regions inside its header's. Any other value keeps
  `= (T)0`. Never drop an initializer by pattern or opcode alone.
- Generated helpers join conditions with `|` and `&`. HLSL's `||` and `&&` branch,
  and DXC then keeps every equal division of a shader.
- Texture handles preserve typed declaration/formal identity. Query a valid base
  mip first, then guard the requested mip before its dimension query and every
  coordinate/layer/sample before a texel operation. Sampling array layers clamp.
  Storage image format channels govern load expansion/store projection. Read-only
  storage textures use SRV declarations and mip-zero Load/GetDimensions forms;
  one target predicate owns declaration, access and reflected register class.
  Write/read-write storage remains UAV; logical storage usage stays upstream. Typed UAV
  device capabilities remain runtime obligations, not inferred support.
- Stage interfaces come from shared ABI7 typed leaves, not source attribute replay.
  Preserve formal/member identity and original return values; stage semantics and
  interpolation are explicit target maps. Invariance requires a qualified target
  compilation policy, not merely a `precise` spelling.
- Subgroups use explicit Shader Model 6 wave intrinsics, not workgroup memory or
  host execution. Extend closed builtin/input mappings deliberately; unknown
  operations reject before publication. Dispatch metadata follows retained b0,
  space7, and conflicts reject rather than silently changing the native ABI.
- Run `make check host-control library`. These establish native C compilation and
  bounded developer controls, not DXC, DXIL, D3D12 or physical GPU acceptance.

Shared read-only value IDs, ordered access-path traversal and runtime-tail metadata
live in `../ir_view.h`. It also has the operator
spellings that HLSL and Metal share; keep all other target syntax and address policy
outside that leaf;
`../tests/test_ir_view.c` exercises malformed identities independently of emitters.

Emit memory helpers only for selected reachable access roots, transfer types and
read/write modes, including recursive aggregate children. Direct 32-bit scalar
(i32/u32/f32) storage/uniform accesses are one statement at the access site that
indexes words directly (each byte term divided by four; no offset temporary or
block); a term that is not a whole number of words keeps the byte-offset form.
Their scalar helpers are emitted only when an aggregate helper reaches them. `../closure.h` owns the
read-only bounded call/dependency queries in explicit caller-owned scratch.
Resolve the function closure once and remember completed DAG nodes; a depth bound
alone does not bound repeated shared subtrees. Do not grow a second semantic graph.
Workgroup zero initialization also requires whole-root store helpers. Keep target
address spaces and byte-view validation local. All walks charge composed work.

Matrix native rows are WGSL columns, so linear products reverse operands in mul;
componentwise scalar products do not. Keep indexing, constant DAG children and
byte-layout column stride on that one representation. The shared matrix fixture
and wrong-order control protect against accidental target-convention mixing.

Atomic IR uses the same access-path policy as ordinary memory: storage and
workgroup atomics clamp their indices.
Storage and workgroup atomic<i32/u32> use native uint words; reinterpret signed
results and implement signed min/max with a retrying signed-comparison CAS loop,
not unsigned native min/max. Compare-exchange assigns both old_value and
exchanged; strong exchange is a permitted weak implementation.
Ordered typed operand IDs are snapshots, never replayed source expressions.
Interlocked operations preserve WGSL relaxed ordering; do not infer a memory
fence or insert unrelated synchronization. Keep group initialization/barriers
with the existing workgroup owner. The optional atomic-software route executes
fresh emitted HLSL through official DXC/SPIR-V on explicit CPU Vulkan; it does
not establish D3D12 or physical GPU support.

Explicit depth sampling consumes the common image operation and existing handle
flags: ordinary sampling uses an integer WGSL LOD and scalar result; comparison
sampling uses a comparison sampler, saved depth reference and explicit mip zero.
Keep 2D optional offsets attached to their validated constant IR/DAG identity,
never a replayed expression or runtime local. Cube variants have no offset.
Target-native packed coordinates must retain the separately clamped array layer.

Implicit sampling is already fragment/derivative-validated by the shared owner.
Use the native implicit sample/comparison methods with saved operands and checked
constant offsets; do not substitute mip zero or recompute gradients on the host.
Depth returns scalar values; ordinary sampled textures return four components.

Logical all/any consume the shared unary builtin operand. Copy scalar bool;
map bool vectors explicitly to native reductions with scalar bool results.
Use the saved operand once; source effects already occurred before reduction.
