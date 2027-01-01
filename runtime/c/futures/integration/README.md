# Futures bridge archive

[build_archive.sh](build_archive.sh) compiles the C futures owner and its layout
bridge into `libdoe_futures_zig.a`, which the C instance and callback checks link:

```sh
sh runtime/c/futures/integration/build_archive.sh "$OUTPUT/archive"
```

The bridge was written for a Zig consumer that has been retired; see
[MIGRATION.md](../../../../docs/c-migration/MIGRATION.doc.jsonl). The frozen
[contract](CONTRACT.doc.jsonl) and [source seals](CONTRACT.sha256) are unchanged. The
sections below describe that consumer's accepted behaviour.

## Lifetime and failure boundary

- The facade selects one identity domain for all five retained consumers.
- The private header exposes the exact C queue/node types for inline Zig storage.
  Runtime layout verification compares sizes, alignments and every field offset
  with the exact GCC archive. This is not a stable public layout promise.
- Real instance allocation explicitly initializes the queue. Ordinary setup
  failure unwinds and returns NULL. Real final instance release deinitializes
  before freeing storage, preserving existing external-texture guards.
- Every C call that may dispatch snapshots an independent instance lease. A
  callback can finish/deinitialize/free its payload and release the final caller
  reference; the separate lease is released only after the C call returns.
  No wrapper read follows a callback that may free it.
- A stable C trampoline reads the current Zig dispatch at delivery, preserving
  pipeline registration before dispatch assignment. Never-initialized finish is
  a no-op; initialized ownerless nodes still retire and deinitialize.
- WaitAny uses a checked owned typed copy, not struct aliasing. Copy allocation
  failure preserves original flags; zero count keeps native success semantics.
- Exceptional cleanup/invariant statuses terminate with diagnostics. They never
  authorize freeing reserved synchronization storage or fake successful IDs.

## Test surfaces and limitations

The selected Zig cases execute actual native CreateInstance/AddRef/Release/WaitAny/
ProcessEvents and actual `callback_delivery.publish/ready`, including real payload
allocation/destruction and worker publication. Observer state owns no reference
and does not substitute refcount/destruction logic. The C ABI consumer dynamically
loads the selected/default artifacts and calls their actual native instance
exports. It never creates an adapter/device.

The device-loss and pipeline producer imports are selected consistently by the
shared build. Their physical producer/backend execution remains unqualified;
delayed dispatch assignment is exercised at the narrow real adapter seam, not
advertised as GPU pipeline compilation.

Optional `build_archive.sh OUTPUT address,undefined` and `... thread` compile
instrumented C archives. Corresponding native consumers must link matching
sanitizer runtimes. Such instrumentation covers C/bridge consumers only, not
all retained Zig memory or synchronization. LeakSanitizer availability is separate
from AddressSanitizer. See [implementation provenance](PROVENANCE.doc.jsonl) for this
candidate's observed results, first failures and boundaries.

## Next opaque-instance seam

The additive [borrowed queue-view amendment](INSTANCE_VIEW_AMENDMENT.doc.jsonl) is frozen
for the next default-off C instance owner. It requires new regression evidence
for changed adapters; this owner's historical acceptance is not transferred to
unimplemented or untested instance paths.
