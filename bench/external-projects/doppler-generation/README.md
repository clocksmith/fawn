# Native full-generation application qualification

This repo-only harness drives the installed `doppler-gpu/compat` API with real
Gemma artifacts on native Vulkan. It owns application inputs, the independent
CPU reference, scoped API observations, controls and candidate admission. Model
math and sampling remain Doppler-owned. It grants no browser, rewriting-quality,
package-release or complete numerical-conformance credit.

The [contract](contract.json), [analysis settings](analysis.json) and
[candidate](candidate.json) are frozen inputs. Their fields and retained producer
outputs are described by
[the experiment schema](../../../config/doppler-generation.schema.json).
Current evidence and its exact local archive custody are retained in the
[application report](../../../reports/benchmarks/amd-vulkan/20261004-doppler-generation/README.md).
This candidate is rejected; its runtime patch must not be mistaken for accepted
production code.

The subsequent [descriptor-retirement experiment](../../../reports/benchmarks/amd-vulkan/20261010-doppler-descriptor-retirement/README.md)
uses [its own frozen policy](retirement-candidate.json) for incremental
complete-generation admission against repaired Doe. Pass that policy explicitly
with `compare.py --candidate-policy`; omission preserves the original first-token
experiment and its historical verdict byte for byte. The new policy checks both
timing controls and unchanged Dawn drift, plus initial/resident tails and RSS.
Neither admission nor regression success automatically promotes performance.
This candidate is also rejected and its runtime patch is archived.

## Current installed Node memory investigation

The separate [memory policy](memory-contract.json) binds one retained generation
case, context capacity, precision, budgets and regression limits. Its
[evidence report](../../../reports/maintenance/20261011-doppler-generation-memory/README.md)
qualifies current installed Doppler through explicitly selected Doe and Dawn
providers. It preserves the historical experiments above.

`run-memory-cohort.py` qualifies each exact package before diagnostic observation
and independent-process measurement. `run-memory.mjs` requires a matching
qualification before measurement; `observe-memory.mjs` separates host RAM,
requested buffers, retained capacity and raw driver observations. GPU activity
is observed outside each measured process through the existing DRM observer.
`analyze-memory.py` retains every process and failed check; `validate-memory.py`
authenticates the report and independent output oracle.

The sampled-logits ownership repair stops active-buffer growth. Primary process
RAM admission fails, foreign Chrome GPU activity disqualifies the timings, and
the Doe load regression bound fails. No material performance claim, browser
contribution or unrelated-application memory transfer is promoted.

## Complete-generation campaign

The additive [complete-generation v2 policy](complete-generation-v2.json) freezes
three cases and complete-generation acceptance for the corrected GLSL baseline.
It selects the retained Q4 Gemma package, not the rejected W8A8 configuration.
Its exact CPU reference can be produced with the existing `reference.py`; the
existing worker supports output qualification using that contract and reference.
New cases still require physical qualification on both providers.

This policy is not executed performance evidence. Historical resident A/B
analysis and single-case candidate admission explicitly reject it. Do not route
it through those gates or credit its frozen thresholds as measured gains.
Published binaries and old policies retain their identities and verdicts.

The campaign has its own runner and analyzer:
- `run-generation.mjs` in `campaign` mode runs one independent process: each
  frozen case once initial, then its warmup and resident requests, followed by
  the existing cancellation, reuse and teardown settlement.
- `run-campaign.py` schedules the frozen balanced order: providers alternate by
  the sample order and identical-byte labels A/B by the control order, until
  each provider and label has its fixed processes. It refuses to start unless
  the GPU is reserved: no foreign DRM client may advance during a preflight
  window, checked with the existing DRM observer, which then watches every
  process. Each sample is a fresh process with empty caches; there are no
  retries, and a failed process stops the campaign with every receipt retained.
- `analyze-campaign.py` admits the cohort as a valid baseline only when:
  - both providers are qualified
  - every receipt is bound to the same contract, providers and reference
  - no foreign GPU activity was observed
  - every per-case and aggregate A/A complete-generation interval lies inside
    the control band

  If any A/A case falls outside the band, it reports the A/A intervals and
  withholds every Doe-versus-Dawn statistic (`doeVersusDawn: withheld`).
  Otherwise it computes the frozen superiority criteria as diagnostics, but
  never promotes performance or sets a claim.

```bash
python3 bench/external-projects/doppler-generation/run-campaign.py --dry-run \
  bench/external-projects/doppler-generation/complete-generation-v2.json x x x
python3 bench/external-projects/doppler-generation/run-campaign.py \
  bench/external-projects/doppler-generation/complete-generation-v2.json \
  "$RUN/providers.json" "$RUN/reference.json" "$RUN"
python3 bench/external-projects/doppler-generation/analyze-campaign.py \
  --root "$RUN" --contract bench/external-projects/doppler-generation/complete-generation-v2.json \
  --out "$RUN/campaign-summary.json"
```

`RUN` must already hold passing `doe-qualification.json` and
`dawn-qualification.json` for the v2 contract. Requested and retained memory come
from the separate memory cohort (`--memory-report`).

## Prepare identical inputs

Use the source commits, dependency lock, model manifest, tokenizer and shard
digests declared in the contract and report. The recorded model conversion's
origin metadata pins the upstream model revision. Re-conversion alone does not
guarantee identical quantized bytes; authenticate the recorded artifacts.

The provider manifest declares installed module paths, provider archives, native
files and build metadata. Stage the C package with
`python3 bench/tools/stage_doe_c_package.py`, rebuild the existing NAPI addon, and archive the explicit provider files.
Authenticate every archive and loaded native file before qualification. Source
metadata on a published Dawn archive is distinct from building Dawn from source.
The recorded Doppler dependency symlink is explicit and prevents isolated-package
qualification claims.

Use the CPU library versions in the retained reference. `reference.py` loads the
exact recorded tensors, upstream GGUF dequantization and Transformers Gemma; it
does not import Doppler inference or sampling. From the repository root:

```bash
python3 bench/external-projects/doppler-generation/reference.py \
  --contract bench/external-projects/doppler-generation/contract.json \
  --out "$RUN/reference.json"
node bench/external-projects/doppler-generation/run-generation.mjs \
  bench/external-projects/doppler-generation/contract.json \
  "$RUN/providers.json" "$RUN/reference.json" dawn "$RUN/dawn-qualification.json"
node bench/external-projects/doppler-generation/run-generation.mjs \
  bench/external-projects/doppler-generation/contract.json \
  "$RUN/providers.json" "$RUN/reference.json" doe "$RUN/doe-qualification.json"
```

`RUN` names an existing scratch directory with the declared provider manifest.
The workload binds the model's absolute host custody path. Preserve that path or
freeze a new contract and reference for another host; changed inputs cannot reuse
these qualifications. The harness fails exact output or stopping mismatches and
requires cancellation settlement followed by a correct fresh generation.

## Profile, then confirm without observers

Invoke `run-generation.mjs` with the final positional mode `profile` to observe
API intervals. Qualification receipts for both providers must exist next to the
output and match its contract and provider manifest. API observations include
overlapping promises and downstream work; they are not pure GPU timestamps.
The observer records buffer destruction and preserves returned values, thrown
errors and rejected promises while recording their stacks. Observations never
enter an uninstrumented timing cohort.

```bash
node bench/external-projects/doppler-generation/run-cohort.mjs \
  bench/external-projects/doppler-generation/contract.json \
  "$RUN/providers.json" "$RUN/reference.json" "$RUN" baseline
python3 bench/external-projects/doppler-generation/analyze.py \
  --root "$RUN" --contract bench/external-projects/doppler-generation/contract.json \
  --cohort baseline --out "$RUN/baseline-summary.json"
```

The cohort uses sequential physical-GPU processes, frozen balanced provider
ordering, fresh shader-cache directories, resident A/B labels, and no observers.
OS file cache remains uncontrolled. The analysis declares interpolated quantiles
and process-paired control uncertainty; do not substitute another percentile or
pool frames as independent processes. Acquisition, stream, prefill/decode,
completion and cleanup remain separately retained in raw receipts.

Prepare and qualify a candidate in a distinct scratch directory with its own
provider manifest and qualification receipts before calling `run-cohort.mjs`.
Apply unchanged limits with `compare.py --baseline ... --candidate ...
--contract ... --out ...`. Failed admission closes this candidate without
performance promotion. Regression success cannot rescue failed controls or
first-token criteria. `attribute.py` computes interval unions for profiles;
`validate.py` authenticates retained compressed evidence and schema definitions.

The existing public tooling manifest classifies these entrypoints as internal.
They do not publish packages, deploy a browser, or reopen retired comparisons.

## Standalone installed execution

The separate installation check reuses the unchanged generation runner and CPU
oracle. It relocates only model custody and the contract identity into a new
consumer directory. It preserves the original experiment and grants no
performance credit. See the [installation report](../../../reports/benchmarks/amd-vulkan/20261005-installed-generation/README.md).

Prepare on the artifact custodian's Linux x64 Vulkan host:

```bash
python3 bench/external-projects/doppler-generation/installed-generation.py prepare \
  --destination "$CONSUMER" \
  --contract bench/external-projects/doppler-generation/contract.json \
  --providers reports/benchmarks/amd-vulkan/20261004-doppler-generation/providers.json \
  --reference reports/benchmarks/amd-vulkan/20261004-doppler-generation/reference.json
```

`CONSUMER` is a new directory outside the checkouts. Preparation authenticates
the existing archives, installs their declared required dependencies through npm,
checks every shipped file, copies verified model files, and retains a lockfile,
dependency inventory and private npm cache. Optional automatic provider packages
and installation scripts are omitted: these retained provider archives already
contain the exact native library and addon. This is an explicit source-bound
snapshot installation, not qualification of registry platform packages.

Once prepared, the directory can be transferred intact. Run its copied tool:

```bash
python3 "$CONSUMER/harness/installed-generation.py" run --destination "$CONSUMER"
python3 "$CONSUMER/harness/installed-generation.py" verify --destination "$CONSUMER"
```

Execution requires Bubblewrap, Python, Node/npm under `/usr/bin`, and the physical
AMD Vulkan driver/device. The namespace exposes read-only `/usr`, `/lib`,
`/lib64` where present, `/etc`, and `/sys`, plus host `/dev` and private `/proc`.
It hides the workspace and host temporary directories, clears the environment,
and disables external networking. The consumer directory is writable. This is
dependency-isolation evidence, not a hardened sandbox for hostile programs.

Offline `npm ci` first reconstructs the dependency tree from its retained cache.
Fresh Doe runs exercise complete outputs, stopping, cancellation and reuse;
the pinned Dawn control uses the same workload. Native paths are confirmed from
the running process's shared objects. Missing-library, incompatible-package and
missing-model checks must fail at their named boundaries. Original oracle values
are unchanged and rechecked during evidence verification. Timings are incidental
observations, not a renewed optimization experiment.
