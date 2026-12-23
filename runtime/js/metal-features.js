// Optional WebGPU features of the Metal driver.
//
// A name is listed only when metal-features.test.js proves it with exact values on a GPU. Features that need something
// the WGSL compiler lacks stay out, even where Metal has them. Every Apple GPU since the M1 has all of these.
const FEATURES = Object.freeze([
  'depth-clip-control', 'depth32float-stencil8', 'float32-blendable', 'float32-filterable', 'indirect-first-instance',
  'rg11b10ufloat-renderable', 'texture-component-swizzle', 'texture-compression-astc', 'texture-compression-astc-sliced-3d',
  'texture-compression-bc', 'texture-compression-bc-sliced-3d', 'texture-compression-etc2', 'timestamp-query',
]);

export { FEATURES };
