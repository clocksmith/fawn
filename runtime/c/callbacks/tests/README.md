# Callback developer checks

These focused checks are developer evidence, not independent acceptance.
The same public API/archive is used by C11 and restricted C++17 consumers.

```
make -C runtime/c/futures all
make -C runtime/c/callbacks check
```

Run the incremental-link regression separately:

```
python3 runtime/c/callbacks/tests/test_build_dependencies.py
```

It builds the real futures owner and existing C/C++ tests with GCC/G++, checks
an initial no-op, then replaces the selected archive with a byte-different,
strictly newer build and requires both test executables to relink and pass.
The callback object/archive must stay unchanged. Output is temporary unless a
fresh `--output-dir` is supplied; `--makefile` selects a preserved negative
control. Changing the `FUTURES_ARCHIVE` pathname requires a fresh `BUILD`
directory, since Make tracks file timestamps, not variable-value changes.

The C test checks validation precedence, failed allocation/layout without ID or
resource transfer, over-alignment, allocator-token copy and exact free pairing,
inline payload-copy lifetime, all delivery modes, self-wait while registered,
last-reference destruction after the outer queue call, and actual pthread
publication. Ownerless reentry establishes callback-before-legacy-ID order.

`test_faults.c` replaces five futures functions at the accepted queue boundary;
`make check-faults` renames the calls at compile time, so any linker will do. It injects
identity exhaustion, registration failure, post-publication/post-retirement
SYSTEM_ERROR, and completion-deinit failure. Each case must abort with its named
operation and status; a normal return is never acceptance. The author receipt
records the link flags and subprocess results of its own earlier run. Fault
wrappers do not implement a second completion queue.

Actual Metal-unavailable RequestAdapter and ownerless native error APIs
are exercised by `integration/native_consumer.c`, not by fake backend objects.
Successful adapter/device/resource or physical completion is not established.
