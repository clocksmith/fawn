# C callback payload owner

The [frozen API](include/doe_callbacks.h) and [ownership contract](CONTRACT.doc.jsonl)
move the actual allocation/publication/retirement responsibility from retained
`doe_callback_delivery.zig`, not its per-API typed reply semantics. Independent
[acceptance](RESULTS.doc.jsonl) passes for the explicit CPU/headless scope.
The [exact selected seam](integration/CONTRACT.doc.jsonl) preserves the original owner
and tests and requires the already accepted C futures integration.

## Standalone build

```
make -C runtime/c/futures all
make -C runtime/c/callbacks check
```

Existing GCC builds `$(DOE_C_TMP)/callbacks/libdoe_callbacks.a`, using the
per-checkout [scratch root](../build-root.mk). Its default futures dependency is
`$(DOE_C_TMP)/futures/libdoe_futures.a`; `BUILD` and `FUTURES_ARCHIVE` can each
select an explicit output or dependency. Link the callback archive before one accepted
`libdoe_futures.a` and pthreads. The archive contains only the callback owner, not
another queue or ID domain. Public headers are C11/C++17 compatible. See
[developer checks](tests/README.md). The C path never invokes or links Zig.

[Provenance](PROVENANCE.doc.jsonl) preserves the source identities. No performance,
whole-runtime sanitizer, release or complete language-migration claim is made.

## Independent reproduction

The exact [independent report](independent_tests/REPORT.doc.jsonl),
[portable commands](independent_tests/REPRODUCE.doc.jsonl), first-failure explanations and
sealed test sources are retained here. The acceptance reproduction and
`SOURCE_INPUTS_CURRENT.sha256` bind commit
`3582e86472db945cc441eedb3796ec7f1b13d179`, not arbitrary later HEADs. On that
accepted tree, supply
`--source-manifest runtime/c/callbacks/SOURCE_INPUTS_CURRENT.sha256` to the native
runner instead of the historical candidate manifest; [provenance](PROVENANCE.doc.jsonl#acceptance)
records the acceptance-document distinction. Use absolute runner paths and
fresh output directories. The current standalone incremental-link regression
is [tests/test_build_dependencies.py](tests/test_build_dependencies.py);
it does not refresh the historical native acceptance.
