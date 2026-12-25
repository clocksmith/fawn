# Doe performance contract

This page defines measurement and comparison mechanics only. Performance's
place in the product priority order and downstream-application strategy lives
only in [`thesis.md`](thesis.md).

## Purpose

Performance is part of the promoted Node/Bun product contract. A speed claim is
eligible only after correctness, structural equivalence, runtime identity, and
failure checks pass.

`config/gates.json` classifies performance as advisory repository-wide. Each
promoted developer-wedge workload must additionally declare a blocking
performance decision in its promotion contract.

## Measurement order

1. Validate both outputs with an independent oracle.
2. Prove both sides executed the same declared work.
3. Verify provider, backend, adapter, driver, cache, and fallback identity.
4. Verify timing-scope symmetry.
5. Measure the complete user-visible operation.
6. Evaluate latency, memory, failures, retries, and fallbacks together.
7. Emit compare and claim artifacts.

Failure at an earlier step makes timing diagnostic.

## User-visible operations

Promoted Node/Bun evidence should include cold and warm forms of:

- inference prefill and decode;
- embeddings and vector operations;
- upload through readback;
- shader and pipeline creation;
- prepared pipeline reuse;
- process and device memory.

Internal phase timing remains useful for diagnosis. It cannot rescue an
end-to-end loss.

## Comparison classes

Declare the comparison class before freezing a workload. Equivalent application
work does not require identical internal implementation work. Missing required
execution invalidates a comparison; verified elimination of unnecessary work may
constitute the advantage.

### Unchanged-application replacement

Require identical application inputs, requested work, output and numerical
requirements, validation obligations, hardware/driver environment, and complete
timing boundaries. Preserve upload visibility, ordering, completion, readback,
resource lifetime, and failure semantics. Keep the application and its shaders
unchanged. Internal allocations, copies, native submissions, cache strategies,
and generated GPU programs may differ when they preserve these obligations.

Record actual internal paths and explain eliminated work with execution and
independent output evidence. Different readback mechanisms or shared-memory
access replacing staging can be a legitimate advantage on the qualified hardware;
they do not establish a portable or isolated operation-speed claim. A missing
internal phase may reflect elimination, but a zero value alone never proves it.
Absent required dispatch, completion, or readback remains an invalid comparison.

Give both implementations equivalent application-level reuse opportunities,
initial state, input history, warmup policy, and cache population opportunities.
Measure cold initialization and preparation separately from declared resident
operations, retain both, and prohibit one-sided precomputation or costs moved
outside the declared boundary. Identical internal cache layouts are not required.

### Fixed-operation or shader experiments

Freeze the command/dispatch shape, repetitions, effective paths, preparation and
cache conditions needed to isolate the named transformation. Declare exactly
which compiler or runtime behavior may change; generated instructions need not
be identical when code generation is the treatment. Matching effective readback
paths is required when readback implementation is a control. A path difference
outside the declared treatment is diagnostic, not an isolated operation win.
Selected operation timing owns an operation-speed claim; switching to wall time
after a loss cannot rescue it. A component win does not establish application value.

## Shared comparability requirements

Both classes require independent oracles, actual provider/backend identity,
explicit fallback, complete timing scopes, matched sampling and normalization,
raw samples, lifecycle checks, and predeclared acceptance thresholds. Audit
unexplained zero phases and implausible wins before accepting any result. Do not
invent symmetric costs for a verified eliminated phase, or hide a required phase
because instrumentation did not capture it. Retain failures and adverse tails.
Normalized workload-unit wall must contain selected operation timing for each
side; a negative gap is a normalization or scope failure.

This clarification is prospective. Existing frozen contracts, executable gates,
thresholds, and historical verdicts retain their meaning. A new campaign must
encode its class and treatment in its versioned workload contract and have gates
that verify those obligations before claiming a result. If an existing gate only
supports fixed-operation parity, extend that contract and its checks in the new
campaign; prose is not permission to bypass a failing gate or relabel old results.

## Timing and fairness audits

Host kernel/pipeline prewarm is diagnostic overhead outside selected execution
timing unless the contract declares another timing class. Retain its cost and
provenance; complete-application boundaries cannot hide preparation. If selected
operation timing and workload-unit wall disagree on claim sign, audit and retain
both. Neither establishes the other's claim. Encode-only cannot compare with
setup+encode+submit+wait, and rendering without required GPU completion is
incomparable.

Inspect raw `baselineStatsMs` and `comparisonStatsMs`, calculate their speed
ratio, and verify actual work before accepting `claimStatus=claimable`. Speedups
at or above `reliability.suspiciousSpeedupRatio` in
`config/benchmark-methodology-thresholds.json`, or near `+90%` under
percent-of-comparison, trigger a fairness audit. Flag suspicious results
immediately even when current gates label them comparable. Check omitted work,
unexplained zero dispatches or phases, hidden fallback, asymmetric warmup or
precomputation, cache/prepared-session opportunities, stale artifacts, and
setup/upload/submit/readback costs moved outside measurement. Keep the result
diagnostic until equivalent work or verified elimination is established.

Record effective readback paths and required `pathAsymmetry` fields. A
hardware-specific elimination needs explicit hardware and transferability caveats;
it cannot become a general hardware claim. Reports disclose every methodology
deviation. Directional runs remain non-comparable; strict mode fails closed.

## Benchmark recording and upload scope

- Outputs conform to the trace-meta schema, including module identity, hash chain,
  timing source, and timing class.
- Warm up before timed runs and exclude warmup from reported metrics. Use shared
  statistics for percentiles and outlier filtering, with matched repeat accounting
  and sampling. Policy and regression thresholds come from versioned config.
- Upload comparisons explicitly record first-operation handling, buffer usage
  flags, submit cadence, and per-operation normalization divisors.
- Upload timing sources and ignore-first adjustments must describe the same
  operation scope; mixed scopes are diagnostic.
- Claimable speed results require strict comparability, the configured sample
  floor, and positive p50/p95 tails, plus p99 for release claims.

## Statistical requirements

- Report p50, p95, and p99 for release claims.
- Use enough independent samples for the declared tail percentile and disclose
  the estimator and variance.
- Set a practical winning margin larger than observed benchmark noise.
- Repeat evidence across independent process runs.
- Treat unusually large speedups as fairness-audit triggers.

The sample floors and reliability policy belong in
`config/benchmark-methodology-thresholds.json`, not prose. A configured floor
that cannot support its declared percentile must fail methodology review.

## Claim artifacts

Every promoted result must retain:

- raw run artifacts for both products;
- comparison and claim sidecars;
- workload and config hashes;
- output-oracle result;
- runtime and hardware identity;
- timing-scope and structural-equivalence verdicts;
- memory and failure summaries;
- fallback and retry state.

Public prose should link `reports/claim-index.json`, not transcribe percentages.

## Optimization loop

1. Reproduce one named end-to-end loss.
2. Attribute it with phase receipts and profiles.
3. Change one runtime or compiler contract.
4. rerun correctness and reliability gates;
5. rerun the matched comparison;
6. retain the change only when the user-visible result and tails remain valid.

Dated investigations belong in status archives, not this contract.

## Tuned numbers

Numbers in the two runtimes that trade speed against memory or against holding up
the program. `git log -1 COMMIT` has the measurement. "Not measured" means that the
value is a judgement: measure before relying on it, and record the result here when
changing it. Limits that a graphics API or WebGPU sets are not in this list.

| Number | C | JavaScript | Measured |
| --- | --- | --- | --- |
| Dispatches and draws in one recording, Metal | 4 | 4 | `bb72e97199`, applications on an Apple M3 |
| The same, Direct3D 12 | 16 | 16 | `b7e1a3d602`, applications on a Radeon 680M |
| The same, Vulkan | 128 | 16 | The commit of this table, 16 to 256 in C and 4 to 128 in JavaScript on Intel |
| Time that one recording may take | 50 ms | 50 ms | The same commit, 20 to 100 ms in C: no clear best. Drivers end a recording after 2 s or more |
| Wait of an open recording for more work | 4 ms | the turn of the program, 0.1 ms between submissions | The same commit, 0.1 to 4 ms in JavaScript: no clear best. C: not measured |
| Items in a recording before any work has finished | 8 | 8 | Not measured |
| Watching for the end of short work before sleeping | 200 µs | 200 µs, 50 µs on Vulkan | Not measured |
| Copy between idle Metal buffers by the processor | 4 MiB | 4 MiB | `metal-host-copies.js`, 1 to 32 MiB on an Apple M3 |
| Threads that compile, at most one fewer than the cores | 8 | 8 | `1782780cc4`, one to eight on a Radeon 680M: no gain above four |
| Command allocators kept, Direct3D 12 | 4 | all | `a5b49f87ed`, one against four |
| Queue writes held for the next submission | 16 MiB | 32 MiB | C: Dawn's threshold, `9a430708e1`. JavaScript: not measured |
| Upload chunk | 64 KiB | 1 MiB | Not measured |
| Idle upload memory kept, Vulkan | | 64 MiB | Not measured |
| First and later memory blocks, Vulkan | 256 KiB and 4 MiB | 4 and 64 MiB | Not measured |
| Memory of unmapped ranges kept | | 64 MiB, for 1 s | Not measured |
| Shader cache on disk | 64 MiB | 64 MiB, one for both | A budget |
| Delay before the shader cache is written | next free thread | 1 s | `91b481283c`, no delay against 1 s on Windows |
