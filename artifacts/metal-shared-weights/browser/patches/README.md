# Browser-side shared buffers

Two patches that let the browser, with no call from either page, make
byte-identical WebGPU buffers of two pages use one native Doe allocation.

- `dawn-fawn-shared-buffers.patch`: the wire server lists its live buffers;
  the WebGPU backend loads `doeNativeAdoptSharedMetalBuffers` and
  `doeNativeMetalBufferAllocation` from Doe; `dawn::native` exposes
  `FawnDescribeSharableBuffer` and `FawnAdoptSharedBuffer`.
- `chromium-fawn-shared-buffers.patch`: the GPU process keeps a list of live
  WebGPU decoders and pairs same-sized sharable buffers across them; the
  DevTools command `Browser.fawnShareIdenticalBuffers {minBytes, share}`
  returns `{ok, buffers, allocations, adopted, message}`. With `share: false`
  it only counts.

Base: Chromium `4a6fb38567` and Dawn `758e5e6a9` with the runtime,
command-batch and Metal-checkpoint patch sets from `browser/chromium/patches`
at Fawn `78987b0188`, applied in that order. Both patches apply cleanly on it.

Built and run 2026-12-04 on that base in `out/fawn_ckpt` (sandbox on, Doe
library staged in the app bundle). Receipt: `../fawn-arms-receipt.json`,
three repeats of each arm and ending, 96 MiB buffer per page:

- sharing off: 2 native allocations; GPU process about 423 MiB with both loaded.
- sharing on, same binary: 2 allocations become 1; about 423 MiB falls to
  about 327 MiB; both pages keep matching the CPU reference; B keeps matching
  after A's device is destroyed and after A's tab is closed. 6 of 6 pass.
- same binary on Dawn: the call finds nothing to share.

Not yet explained: after sharing, B still costs about 98 MiB over A alone, so
each page holds roughly one more copy-sized amount besides the native buffer.

Known limits: Metal only; a page that writes a shared buffer gets a
validation error from Doe; pairing is by size and then Doe's byte comparison,
so it is quadratic in the number of large buffers.

Run the arms with `FAWN_BINARY` and `FAWN_DOE_LIB` set for
`../run-two-origin.mjs`.
