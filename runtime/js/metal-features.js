// Optional WebGPU features of the Metal driver.
//
// A name is listed only when metal-features.test.js or optional-features.test.js proves it with exact values on a GPU.
// Every Apple GPU since the M1, the oldest one this driver takes, has all of these.
const FEATURES = Object.freeze([
  'bgra8unorm-storage', 'clip-distances', 'depth-clip-control', 'depth32float-stencil8', 'dual-source-blending', 'float32-blendable',
  'float32-filterable', 'indirect-first-instance', 'primitive-index', 'rg11b10ufloat-renderable', 'shader-f16', 'subgroups',
  'texture-component-swizzle', 'texture-compression-astc', 'texture-compression-astc-sliced-3d', 'texture-compression-bc',
  'texture-compression-bc-sliced-3d', 'texture-compression-etc2', 'texture-formats-tier1', 'texture-formats-tier2', 'timestamp-query',
]);

export { FEATURES };
