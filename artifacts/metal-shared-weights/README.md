# Shared model weights across origins

Two pages on different origins, each on its own WebGPU device, read one native
copy of the same model weights. Stock Chrome cannot do this: a WebGPU buffer
belongs to one device.

## Two ways to share

- **At upload (the product path).** `doeNativeShareListedUploads` takes a list
  of SHA-256 hashes. A queue write that fills a whole buffer with listed bytes
  joins the allocation of an earlier upload of the same bytes. The later
  buffer's own allocation is released unwritten, so the second copy is never
  resident. Native test: `make -C runtime/c/native check-metal-shared-uploads`.
- Device isolation is a named check in `browser/run-two-origin.mjs`
  (`destroy-device-mid-run`): page A's device is destroyed while page B is
  part-way through 20,000 steps, each compared with a CPU reference.
- **After load (the first prototype).** `Browser.fawnShareIdenticalBuffers`
  pairs byte-identical buffers that are already loaded and returns the second
  copy. Both copies are resident until the call. It needs the two Chromium
  patches in `browser/patches/`.

Both seal every sharer. A later valid write gives the writer a private copy and
leaves the others unchanged.

### Reproduce with one tensor in a trusted native app

[model-tensor.m](model-tensor.m) accepts a local tensor and its expected
SHA-256. From the repository root, point `STAGE` to a staged Doe C runtime
and `TENSOR` to the tensor file. Use the same binary for both arms.

```sh
cc -O2 -I runtime/c/native/tests -I "$STAGE/include" artifacts/metal-shared-weights/model-tensor.m \
  -L"$STAGE/lib" -lwebgpu_doe_c -Wl,-rpath,"$STAGE/lib" -framework Metal -framework Foundation -o /tmp/model-tensor
for sharing in off on on off off on; do
  DOE_C_TEST_ADAPTER=physical DOE_C_TEST_BACKEND=metal /tmp/model-tensor "$TENSOR" "$SHA256" "$sharing" || exit 1
done
```

On Apple M3 the input was EmbeddingGemma 300M's
`embedding_postprocessor.projections.0.weight`, the first 4,718,592 bytes of
shard 0 in the Doppler Q4K/F16 conversion. SHA-256 was
`09a38c9349faf9fff108449babd59c3ea5006601a2f0213ed12d1eb8224b5f57`.
Two devices in one process uploaded the tensor. Each device's Metal allocation
matched every input byte. After the first device closed, the surviving device
still matched. The table gives the increase in process physical footprint from
before either upload until both buffers were resident, one fresh process per run.

| Listed uploads | Physical allocations | Footprint increase in bytes, three runs |
|---|---:|---|
| Off | 2 | 9,469,976 / 9,437,184 / 9,469,976 |
| On | 1 | 4,718,592 / 4,734,976 / 4,718,592 |

This exercises model loading and release on Metal. The browser generation
measurements below use a different model and have their own controls.
The tested Doe library from revision `8dfe42a5cd` had SHA-256
`c534fce9ddb9d6d6adaf49df58247f137ea404e7d68f3967094d99edee61a91f`.

## What another origin can learn

Sharing by content tells a page something about other origins. Stated here so
it is a decision, not a surprise.

- **What leaks.** A page can upload candidate bytes and observe whether Doe
  joined them to an existing allocation: the upload is faster, GPU memory does
  not grow, and a later write pays for a copy. That answers "does some other
  page in this browser currently hold exactly these bytes".
- **What bounds it.** Only listed hashes are shared, and the list holds public
  model weights. The question a page can answer is therefore "is public model X
  loaded somewhere in this browser right now". Unlisted bytes, which include
  prompts, KV caches, private fine-tunes and any writable buffer, are never
  compared or shared. The byte comparison before joining means a hash collision
  cannot join different data.
- **What does not bound it.** The list does not remove the signal for listed
  models. A page that cares which public model another site uses can find out.
- **Policy before this ships to users.** Sharing is off unless the user turns
  it on in Fawn; no page API can turn it on or query it. The list is fixed by
  Fawn, not supplied by pages. The after-load call shares any identical bytes
  and stays a development tool: it must not be reachable in a release build.
  The regular macOS launcher clears inherited upload-list and trace settings.
  The real-site runner defaults to control arms. The two-origin fixture
  requires `FAWN_TEST_SHARED_WEIGHTS=1` for its development sharing arms.
- **Measured (`timing-terminal.txt`, native, 96 MiB, 15 rounds).**
  - First write to a shared-upload buffer: 0.00 ms as the sole holder against
    8.16 ms when another device shared it. A page could read that in one try.
    The sole holder's write is now copied too: 13.00 ms against 9.19 ms, with
    overlapping ranges. The signal is smaller and needs repeated 96 MiB
    uploads to read, but it is still there.
  - Upload: 43.7 ms when nobody else holds the bytes against 42.9 ms when
    another device does, ranges overlapping. In the browser fixture the page's
    own upload time had the same median, 75.9 ms, for the first and second
    page (9 loads each).
  - Hashing makes a listed-size upload slower than with sharing off (about
    43 ms against 8 ms natively for 96 MiB).
- **Not done.** No measurement from inside a page of the write signal, no
  measurement on the real sites, and no padding to a fixed time. This is the
  open item before shipping.

## A larger model: Phi 3.5 Mini on a 24 GiB Mac

`browser/phi-sequential-receipt.json` (terminal log beside it): the same two
public sites load `Phi-3.5-mini-instruct-q4f32_1-MLC` one after the other and
answer four prompts in turn, in stock Chrome 158, Doe with sharing off and Doe
with sharing at upload (`ARMS=stock-chrome,doe-sharing-off,doe-upload-sharing`).

| Arm | Whole browser, no tabs | Whole browser, both loaded | GPU process peak, second site loading | GPU process, both loaded |
|---|---|---|---|---|
| Stock Chrome 158 | 200 MiB | 12,370 MiB | 11,565 MiB | 11,459 MiB |
| Doe, sharing off | 242 MiB | 12,438 MiB | 11,613 MiB | 11,537 MiB |
| Doe, sharing at upload | 240 MiB | 10,256 MiB | 9,353 MiB | 9,285 MiB |

- All 260 listed buffers (2,277 MiB) joined the first site's allocations. The
  whole browser settles 2,114 MiB below stock Chrome and 2,182 MiB below the
  same Doe build with sharing off.
- Site A's four replies at temperature 0 are identical in all three arms. No
  GPU errors, refused writes or private copies in any arm.
- Site B's replies are not established: some captures are empty in every arm,
  stock Chrome included, because the harness took the empty "Assistant:" line
  as a finished reply. The harness now waits for reply text.
- Both sites fit in stock Chrome on this Mac, so this is "the same two apps
  in about 2.1 GiB less memory", not "two apps fit where only one did".
- The answers above were sequential.

### Both sites generating at once

`browser/phi-concurrent-<arm>-receipt.json`, one per arm, with
`phi-concurrent-terminal.txt` and `phi-concurrent-host-memory.txt`. After both
sites load, `CONCURRENT_PROMPT` sends one 150-word prompt to both at once. Each
arm ran alone on the Mac, started only at normal memory pressure with swap not
growing.

| Arm | Whole-browser peak, concurrent step | GPU process peak | Intervals both sites' text grew | Span of those intervals | Swap in use at arm start |
|---|---|---|---|---|---|
| Stock Chrome 158 | 12,511 MiB | 11,577 MiB | 11 of 19 | 1.8 s to 47.3 s | 495 MiB |
| Doe, sharing off | 12,624 MiB | 11,652 MiB | 10 of 27 | 12.1 s to 66.1 s | 4,788 MiB |
| Doe, sharing at upload | 10,387 MiB | 9,348 MiB | 12 of 28 | 1.1 s to 54.7 s | 3,547 MiB |

- Both sites produced text in the same intervals in every arm, so the
  generation overlapped. With sharing, the whole-browser peak for the step is
  2,124 MiB below stock Chrome and 2,237 MiB below Doe with sharing off.
- The peak covers the whole concurrent step. The retained receipts do not
  timestamp memory samples. New runs record each sample's start and end relative
  to the prompt step, alongside the page-text timeline. The browser estimate
  sums footprint readings from the browser and its direct children in sequence.
- The pages were read much less often than twice a second while generating:
  gaps between readings ran from 2 s to 15 s. The overlap is established; its
  exact start and end are not.
- Reply times (`msToReply`) are recorded but are not a comparison: the arms
  started with different swap in use, and free memory fell to 4 to 8 percent
  in every arm.
- Site A's first answer matches in full across all three arms. The captured
  prefixes of its three later answers and concurrent story also match. The
  old runner clipped each capture at 400 characters. Site B produced text
  in every arm, with different answers. Its old six-second quiet check could
  finish during a pause. New runs retain the full turns and wait for the
  site's Send button to become available again after streaming.
  No GPU errors, refused writes or private copies were recorded. 260 buffers
  (2,277 MiB) joined.
- An earlier attempt at this run ended when the host logged out under memory
  pressure from other jobs. Nothing from it is recorded here.
- The receipt is rewritten after each arm (`armsPlanned`, `complete`), so an
  interrupted run keeps the arms it finished.

### Larger workload on the same 24 GiB Mac

Both sites must select `Llama-3.1-8B-Instruct-q4f32_1-MLC`, load the model
and answer concurrently while both remain open. The fixed prompt asks each
site to convert a warehouse manifest to JSON. The scorer checks all eight
names and integer counts in both complete replies, accepts any key order,
and rejects duplicate keys, missing entries, Markdown fences and added
commentary. The timeline must show a positive interval where both replies
grew after both partial replies were already visible. For upload sharing,
the scored floor is 4,014,997,504 joined bytes (80% of the 5,018,746,880
eligible decoded weight bytes). This counts logged joins; memory footprints
are recorded separately.

Run from `artifacts/metal-shared-weights/browser` on the test Mac. Set
`PLAYWRIGHT` to the installed Playwright module. For the stock control use
a dedicated, unpatched Chrome for Testing or Chromium 158 app and point
`CHROME_BINARY` at its executable in `Contents/MacOS`. For unbranded Chromium,
set `STOCK_CHROMIUM_SHA256` to the executable digest from the independently
obtained stock distribution. For Google's ad-hoc signed Chrome for Testing
158.0.8127.107 mac-arm64, set `STOCK_CFT_ARCHIVE` to the [original ZIP](https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.107/mac-arm64/chrome-mac-arm64.zip).
The runner verifies the archive SHA-256 and the installed bundle's files and
symlinks. Other Chrome for Testing builds use the Google signing identity.
The runner rejects the regular Chrome and Fawn launchers, checks the live
stock DevTools protocol for Fawn commands, and records the executable digest
and browser version. Use the same stock build in all three stock runs.

```sh
export FAWN_HEADLESS=0 MODEL=Llama-3.1-8B-Instruct-q4f32_1-MLC SITE_A_TEMPERATURE=0
export CONCURRENT_PROMPT="$(python3 score-capacity.py --prompt)"
ARMS=stock-chrome SINGLE_SITE=A node run-real-model.mjs stock-a.json
ARMS=stock-chrome SINGLE_SITE=B node run-real-model.mjs stock-b.json
python3 score-capacity.py stock-a.json stock-b.json
```

Continue to the paired stock run after both controls score `control-correct`.

```sh
ARMS=stock-chrome node run-real-model.mjs stock.json
python3 score-capacity.py stock.json
```

Each single-site control opens just its selected site, warms up the model,
submits the same manifest prompt, and records the full assistant reply for
scoring. The runner uses a dedicated browser profile per arm and single-site
control under `SCRATCH`. Prewarm each profile equivalently before comparison.

For the paired Fawn runs, set `FAWN_REAL_BINARY` to the patched executable
(`Contents/MacOS/Chromium-real` in a wrapped app) and `FAWN_DOE_LIB` to its
compatible Doe library. The normal Fawn launcher clears experimental upload
settings. The runner rejects that wrapper before launching. The
[verified 8B upload list](browser/Llama-3.1-8B-Instruct-q4f32_1-MLC.sha256)
contains 260 distinct tensor hashes. Its SHA-256 is
`8af303f8bc4f3c8b7325623a3b60f67eb9d600bba95a6762481fb93ecf0fcfa3`.
The [provenance record](browser/Llama-3.1-8B-Instruct-q4f32_1-MLC.provenance.json)
pins the publisher revision, shard verification and independent decoder check.
Stage this exact file at a path readable by the sandboxed GPU process and set
`FAWN_UPLOAD_LIST` to its absolute path.

```sh
ARMS=doe-sharing-off node run-real-model.mjs off.json
ARMS=doe-upload-sharing node run-real-model.mjs shared.json
python3 score-capacity.py off.json shared.json
```

Pin the model and site versions, match cache warmth, memory pressure and
starting swap, then reverse arm order and site load order (`FIRST=B`) for
the repeat. A launch abort records the full browser stderr, exit code or
signal, and failure stage in that arm's receipt.

A capacity result requires both full answers in the sharing arm, observed
upload reuse, and a repeatable workload-level failure on stock Chrome.
The sharing-off arm tests whether reuse accounts for the difference. A
successful stock run answers the capacity question for this workload. A
browser launch abort, a timeout alone or an incorrect answer cannot establish
memory exhaustion.

## Limits

- The upload's transfer memory, about the size of the upload, stays mapped in
  the GPU process per page in every arm and in stock Chrome ("shared memory"
  in `regionsAfterB`). Sharing removes the second GPU buffer, not that.

- Metal only.
- Load-time sharing covers `queue.writeBuffer` of a whole buffer of at least
  64 KiB. Uploads through mapped buffers or partial writes are not matched.
  WebLLM uploads every weight buffer with one whole-buffer write.
- Every whole-buffer write of at least 64 KiB is hashed while a list is set.
- In the browser the list reaches the GPU process through the
  `DOE_SHARED_UPLOAD_LIST` environment variable and a file staged in the app
  bundle. A Fawn setting is not built.
- The SmolLM2 list was taken from an upload trace of two public sites, not
  computed from the published model files.
