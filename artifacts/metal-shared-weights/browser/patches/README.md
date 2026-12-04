# Browser-side shared buffers (draft, not yet built)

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

Checked so far: `BufferWGPU.cpp`, `BackendWGPU.cpp`, `DawnNative.cpp` and
`webgpu_decoder_impl.cc` pass a syntax-only compile with the build's own
flags. Not checked: the wire-server files, `gpu_service_impl.cc`,
`stub_gpu_service.cc` and `browser_handler.cc`, which need headers the build
generates from the changed template, `.mojom` and `.pdl`. Nothing here has
been linked or run.

Known limits: Metal only; a page that writes a shared buffer gets a
validation error from Doe; pairing is by size and then Doe's byte comparison,
so it is quadratic in the number of large buffers.

Run the arms with `FAWN_BINARY` and `FAWN_DOE_LIB` set for
`../run-two-origin.mjs`.
