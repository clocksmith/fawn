# Reports

## Benchmark evidence navigation

The existing benchmark cube's [CURRENT](benchmarks/CURRENT.md) is the readable
benchmark projection across native runtime, browser integration, compiler,
application and workspace evidence. Its [index.json](benchmarks/index.json)
preserves individual executions and failures as well as aggregates. CURRENT is
the family front page; generated `benchmarks/families/` pages provide complete
aggregate histories. The compact v4 index expands through
`bench.inventory.storage.load_inventory`; expanded v2 export remains available. Unknown
dates, machines, builds and qualification remain explicit; retained historical
wins do not qualify another binary or current source.
The front page separates observed machines from unbound historical evidence,
shows the newest dated campaign without pooling older wins, and distinguishes
unknown outcomes from statistically inconclusive comparisons. Older qualified
results remain separate; complete history lives behind the family links.

Follow one flow: register retained evidence paths/checksums and provenance in
[sources.json](benchmarks/sources.json), run `python3 bench/cli.py inventory`,
then inspect CURRENT. `python3 bench/cli.py inventory --check` detects stale
generated output without measurement. The [benchmark front door](../bench/README.md)
documents adapters, clock separation, current-source targeting and v1 migration.
Keep dated reports as historical evidence rather than competing current-result
prose. [claim-index.json](claim-index.json) remains the narrower publication
authority index; discovery in the cube grants no public claim authority.

## Retention

Reports retain evidence needed to assess a release, qualification decision or
regression fixture. They are not an engineering diary or a test-output directory.

Default to ignored `bench/out/` for logs, screenshots, intermediate candidates,
local smoke results and debugging output. Routine edits need relevant checks;
they do not need a new dated folder, permanent README or archived status entry.
Fawn visual tuning uses its existing tests and ignored output directory.

Retain an artifact when it has a concrete consumer: a named gate or regression
fixture, a source-bound qualification acceptance/rejection, or a pinned release
decision. Retain the failures required to assess that decision alongside the
accepted result. A routine passing test alone does not qualify for retention.
The owning record names the consumer, source identity and evidence limits.

Reusable harnesses belong in their owning test/tool directory. Release receipts
belong in `releases/`; benchmark and qualification evidence use their existing
governed locations. Existing schema-registered and claim-indexed artifacts keep
their identities and paths unless every consumer is deliberately migrated.

Before pruning, check code, schema, gate and claim dependencies. Historical
documentation may link to immutable Git versions of retired routine reports;
do not turn old results into new results or rewrite their meaning. Keep local
debugging copies in ignored storage when useful. Do not force-add routine output
to bypass the ignore policy.

## Retired local workspaces

The dated compute-program experiment workspaces retired during repository
cleanup remain byte-for-byte retrievable from
[the preceding source tree](https://github.com/doerun/doe/tree/cf89bce7b9ed096c7d406cffe62dfa9e386e7902/bench/out/compute-program).
This includes their failed runs, raw tensor outputs, source snapshots and
reproduction scripts. Historical logs and patches keep their original paths;
reproduce them against that commit rather than treating them as current inputs.
Active configuration, release and fixture consumers remain tracked, including
the calibration-bound `20260907-command-storage-applications/fixtures/holoscript_lif/`
subtree. Retirement changes storage and navigation, never historical verdicts.

Raw run output over 100 KB under `bench/out/` that no code, configuration, test or
report names by path was retired on 2026-12-23: 415 files, 616 MB. They remain in
[the preceding source tree](https://github.com/clocksmith/fawn/tree/3d0479d23/bench/out).
Kept summaries still name 173 of them; restore one with
`git checkout 9d1cdc13a -- <path>`. No verdict or claim changed.

New local output stays ignored. The existing ignore-policy checker runs in CI
against the event's commit range and locally against staged additions:
`python3 bench/tools/check_no_new_tracked_under_gitignore.py`.
A legitimate new fixture needs a narrow ignore exception and a named consumer.
Do not force-add a run directory or duplicate source/package downloads.

The retired tracked `.cache/fawn-m3-current` and `.cache/fawn-m3-proc-fix`
libraries remain retrievable from the
[retained source revision](https://github.com/clocksmith/fawn/tree/f8bac849db7c68295cc3ef58240bf0e6204bed5c/.cache).
The rejected browser comparison in
`browser/chromium/artifacts/20261016-m3-current/` keeps its original library
paths, hashes, lookup observations and rejection verdict. Those records are
historical evidence; reproducing them requires that revision's cache binaries
and source, rather than a current runtime at the old path.

## Existing governed artifacts

- `refactors/` contains schema-backed characterization receipts for structural
  changes. A receipt distinguishes preserved cases from explicit contract
  tightening and binds the before/after source identities.

- `claim-index.json` lists the benchmark receipt paths that support the public
  README claim charts without requiring broad historical `bench/out` retention.
  `claim-indexed` entries must carry `comparisonStatus=comparable`,
  `claimStatus=claimable`, and a claim sidecar path. Diagnostic and status-only
  entries may stay visible, but they are not public speed claims.
  Chromium browser release rows use the typed `browserRelease` object to bind
  the release bundle, runtime frontier, release archive path/SHA-256, release
  archive manifest path/SHA-256, public download URL, package inputs,
  provenance, public download, proof surface, launch, finalizer, finalizer
  check, and readiness report evidence before a browser build can become
  claim-indexed. The claim-index gate also checks those paths, the archive and
  manifest bytes, clean package-input/provenance preflight state, provenance
  component refs for package-input/public-download/proof-surface/check/launch
  receipts, public HTTPS download URL validity, public download GET observation
  identity/status/served-length evidence, nested release identity, release
  artifact bundle component summaries, archive-manifest/package-input/
  provenance/public-download/proof-surface/launch identity against the release
  bundle's browser product, platform, and packaged member paths, manifest
  member hashes, package-input browser binary/Doe runtime/Dawn fallback runtime/
  shader compiler refs against the release bundle artifacts, manifest
  `sourcePackageInputs` refs when present, and the readiness-exposed receipt
  hashes against the Chromium browser row in the named readiness report. Loaded runtime
  frontier bundles must be claimable with no `claimBlockers`,
  `claimBlockerSummary`, `failures`, or nonzero summary counts, and must bind
  the same proof-surface Doe runtime identity, promotable release-bundle
  promotion receipt, and release-candidate artifact bundle path/verified-file
  state named by the browser release evidence.
  Claim-indexed Chromium rows must bind a passing proof-surface checker report
  with no failures, file verification, and public URL enforcement; that report's
  `surfacePath` and `surfaceSha256` must match the exact proof surface named by
  `browserRelease.proofSurfacePath`.
  The finalizer report must pass with no failures, `summary.failureCount=0`,
  `summary.claimabilityStatus` matching the runtime frontier bundle,
  `summary.releaseBundleIdentitySha256` matching the release bundle identity
  projection, output refs bound to the exact release bundle/runtime frontier
  paths and bytes named by `browserRelease`, and an input ref bound to the
  exact package-input receipt.
  The finalizer-check receipt must pass with `finalizerStatus=pass`, file
  verification, `requirePass=true`, and no failures, and must bind
  `finalizerReportPath`/`finalizerReportSha256` to the exact finalizer report
  named by `browserRelease.finalizerReportPath`.
  Claim-indexed Chromium rows must also bind a launch receipt proving a packaged
  Doe WebGPU launch whose `proofSurface.path`/`proofSurface.sha256`/
  `proofSurface.kind` match the exact published proof surface named by
  `browserRelease.proofSurfacePath`, plus a loaded `about:doe` proof page,
  loaded public HTTPS gallery page, same-page Dawn/Doe comparison mode,
  side-by-side Dawn/Doe receipt emission, and observed proof/gallery/Dawn/Doe
  receipt IDs. The launch receipt must match the loaded proof surface's proof
  page, loaded gallery page, comparison row, receipt IDs, and active backend,
  including proof/gallery receipt IDs loaded from the proof-surface diagnostic
  and public-gallery receipt payloads.
  The loaded proof surface itself must also
  expose `about:doe` Doe diagnostics, compiler path, TSIR/HostPlan/CSL status,
  hidden-fallback-disabled state, recent execution receipt coverage for
  proof-page payloads, gallery receipts, and comparison receipts, with no
  unbacked recent receipt IDs, public hosted gallery pages for
  compute/rendering/tensor/shader-edge/benchmark-trace categories, no
  unrecognized gallery categories, and same-page Dawn/Doe comparison parity.
  The proof-surface diagnostics `compilerPath` must match the release bundle
  `shaderCompiler.path`, and the loaded `runtimeIdentityPath` artifact's
  provider or runtime-selection hashes must match the release bundle browser
  binary, Doe runtime, and Dawn fallback runtime hashes.
  The same-page runner
  gallery artifact must visibly show the comparison ID, workload ID, runner
  page/scope/modes, side-by-side receipt emission, comparison artifact path, and
  both Dawn/Doe receipt IDs and payload links. The same-page
  `comparisonArtifact` must also be loaded and hash-matched as a strict
  browser smoke report with valid report-hash and mode-result hash-chain
  evidence. Its runtime-selection hashes must match the release bundle browser
  binary, Dawn fallback runtime, and Doe runtime artifacts, and both Dawn and
  Doe execution receipt command evidence must name that comparison artifact
  path and hash-bind either the comparison artifact file or report hash.
  Referenced execution
  receipt refs must be unambiguous, and receipt files must hash-match their
  proof-surface artifact refs and expose receipt ID, workload ID, WGSL source
  shader text/hash aliases/entry point, lowering path bound to selected runtime, backend identity matching
  selected runtime, driver/device identity, command-graph or flight-recorder SHA evidence,
  exactly one output or frame SHA-256, complete command coverage, clean
  no-hidden-fallback runtime selector/fallback state, and numeric
  setup/encode/submit-wait timing phases.
  Loaded Dawn/Doe comparison receipt payloads must also match the comparison
  workload ID plus source text/hash/language/entry point, driver, device,
  command evidence, output/frame hash and identity kind, command coverage, and
  timing-class identity, and `comparisonPolicy` declarations must match the
  loaded receipt evidence. The proof-page diagnostic
  receipt must
  hash-match its artifact ref and bind the proof-page artifact hash/byte length,
  `about:doe` URL, runtime identity path, diagnostics, release provenance, and
  recent receipt IDs exposed by the proof surface; the proof-page artifact must
  visibly show those diagnostics, release provenance, recent receipt IDs, and
  every recent receipt payload link.
  Public gallery receipt files must also hash-match their artifact refs and bind
  the hosted URL, HTTP 200 status, gallery artifact hash/byte length, workload
  contract, workload IDs, receipt IDs, and receipt artifact paths exposed by the
  proof surface; gallery `workloadIds` must exactly match the unique workload
  IDs from the linked execution receipt payloads, gallery `receiptIds` must
  exactly match the linked execution receipt artifact IDs, and the gallery
  artifact itself must visibly show the category, workload contract, workload
  IDs, receipt IDs, and receipt artifact links.
