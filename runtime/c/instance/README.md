# C native-instance owner

The owner-authorized [capability amendment](CAPABILITIES.doc.jsonl) advertises timed
waits and multiple devices per adapter after focused C Metal and Vulkan checks.
It supersedes the original empty capability result; historical seals and their
independent tests remain bound to the original source.

This experimentally selected owner passes independent Linux x86-64 ReleaseFast
CPU/host acceptance against the [frozen ownership contract](CONTRACT.doc.jsonl) and
[opaque C header](include/doe_instance.h). See [results](RESULTS.doc.jsonl) and the
[source-bound independent report](independent_tests/FINAL_REPORT.doc.jsonl).
Debug, GPU/adoption and LeakSanitizer remain unqualified. Native sanitizer
coverage is limited to the seven named C units, not retained Zig or system code.
One C allocation owns the sole instance count and accepted future queue. Copied
queue views borrow; callbacks, requests and enclosing C calls retain their real
leases. There is no Zig instance shell or second identity/queue/count domain.

## Build the C owner

Use existing GCC/G++ and the pinned repository WebGPU header. For an absolute
private output directory:

```sh
sh runtime/c/futures/integration/build_archive.sh "$OUTPUT/futures"
sh runtime/c/instance/integration/build_archive.sh "$OUTPUT/instance"
make -C runtime/c/instance check BUILD="$OUTPUT/check" \
  FUTURES_ARCHIVE="$OUTPUT/futures/libdoe_futures_zig.a"
```

The instance archive contains only instance/wait/capability objects. It invokes
no Zig compiler and links one separately GCC-built accepted future archive.
C++ consumers use the same opaque C boundary, without exceptions or RTTI.
The private fault-test build reduces only the test reference maximum; production
remains UINT32_MAX and exposes no reference-count mutation API.

[Instrumentation](INSTRUMENTATION.doc.jsonl) restricts host allocation observation to
non-owning, test-only bindings. [Author requirements](EVALUATION.doc.jsonl) are not the
independent evaluator's cases or verdict. Preserve first failures and source
identities. The inherited canonical DSO consumer configuration is ReleaseFast;
Debug remains unqualified after matched default/selected getProcAddress crashes;
ReleaseFast success is not a Debug pass or a diagnosis of that failure.

CPU Metal-unavailable requests and real unconfigured Linux surfaces do not
qualify adapter/device/pipeline success, imported textures, configured surfaces,
actual GPU loss/unknown completion, physical backends or package/browser adoption.
Default production selection is unchanged. See [provenance](PROVENANCE.doc.jsonl),
[style](STYLE.doc.jsonl), the [native seam](integration/CONTRACT.doc.jsonl), and the
[accepted additive future-view contract](../futures/integration/INSTANCE_VIEW_AMENDMENT.doc.jsonl).

For independent public C/C++ and native reproduction, follow the [portable test
entrypoints](independent_tests/README.md). The original 1,719-input manifest remains immutable. Pass the separately bound
`NATIVE_ACCEPTANCE_INPUTS.sha256` for this accepted checkout: only this README
and CATSCAN navigation differ from the original inputs, as recorded in
`NATIVE_ACCEPTANCE_DELTA.json`. Use fresh private output/cache directories.
