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
