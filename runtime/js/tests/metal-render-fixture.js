// Helpers for tests that render with hand-written Metal shaders.
import { buildRenderPipeline } from '../metal-render-pipeline.js';
import { C, createBuffer, createTexture, createView, readBytes, submit } from './metal-fixture.js';

const HEADER = '#include <metal_stdlib>\nusing namespace metal;\n';
const FULL = 'vertex float4 doe_v(uint i [[vertex_id]]) { return float4(i == 1 ? 3 : -1, i == 2 ? 3 : -1, 0.5, 1); }';
const WHITE = 'fragment float4 doe_f() { return float4(1); }';
const NO_BLEND = { format: 'rgba8unorm', writeMask: 15, blend: null };
const KEEP = Object.freeze({ compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' });
const PRIMITIVE = Object.freeze({ topology: 'triangle-list', stripIndexFormat: null, frontFace: 'ccw', cullMode: 'none', unclippedDepth: false });
const depthState = (rest) => ({ format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always', stencilFront: KEEP, stencilBack: KEEP,
  stencilReadMask: 0xffffffff, stencilWriteMask: 0xffffffff, depthBias: 0, depthBiasSlopeScale: 0, depthBiasClamp: 0, ...rest });

function pipeline(driver, { vertex = FULL, fragment = WHITE, buffers = [], targets = [NO_BLEND], primitive = {}, depthStencil = null, multisample = {}, layouts = [] }) {
  const compile = (source, name) => ({ handle: driver.functions.source(HEADER + source, name), usesBufferSizes: false });
  return buildRenderPipeline(driver, { layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: layouts, immediateSize: 0 }),
    vertex: { buffers }, primitive: { ...PRIMITIVE, ...primitive }, depthStencil, multisample: { count: 1, mask: 0xffffffff, alphaToCoverageEnabled: false, ...multisample },
    fragment: fragment && { targets } }, { vertex: compile(vertex, 'doe_v'), fragment: fragment && compile(fragment, 'doe_f') });
}

const color = (view, rest = {}) => ({ view, depthSlice: 0, resolveTarget: null, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0], ...rest });
const depth = (view, rest = {}) => ({ view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1, depthReadOnly: false,
  stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 0, stencilReadOnly: false, ...rest });
const pass = (colorAttachments, rest = {}) => ({ label: '', width: 4, height: 4, sampleCount: 1, colorAttachments, depthStencilAttachment: null,
  timestampWrites: null, occlusionQuerySet: null, occlusionQueries: [], bindGroups: [], buffers: [], ...rest });
const render = (driver, description, ...commands) => submit(driver, C.BEGIN_RENDER_PASS, description, ...commands, C.END_RENDER_PASS);

/** Tight bytes of one mip of a color or 32-bit depth texture. */
async function pixels(driver, texture, [width, height, layers = 1] = [texture.width, texture.height], mipLevel = 0) {
  const row = width * (texture.info.bytes || 4), buffer = createBuffer(driver, 256 * height * layers);
  submit(driver, C.COPY_TEXTURE_TO_BUFFER, { texture, mipLevel, aspect: 'all', x: 0, y: 0, z: 0, width, height, depth: layers, buffer, offset: 0,
    bytesPerRow: 256, rowsPerImage: height });
  const bytes = await readBytes(driver, buffer, 256 * height * layers);
  return Uint8Array.from(Array.from({ length: height * layers }, (_, y) => [...bytes.subarray(y * 256, y * 256 + row)]).flat());
}
/** Which RGBA8 pixels have red, drawn as rows of # and dots. */
const picture = (bytes, width) => Array.from({ length: bytes.length / 4 / width }, (_, y) =>
  Array.from({ length: width }, (_, x) => (bytes[(y * width + x) * 4] ? '#' : '.')).join(''));
const floatBuffer = (driver, ...values) => {
  const buffer = createBuffer(driver, values.length * 4);
  driver.writeBuffer(buffer, 0, new Uint8Array(Float32Array.from(values).buffer));
  return buffer;
};
const target = (driver, size = [4, 4], format = 'rgba8unorm', rest = {}) => {
  const texture = createTexture(driver, format, size, { usage: 0x17, ...rest });
  return { texture, view: createView(driver, texture) };
};

export { FULL, HEADER, KEEP, NO_BLEND, PRIMITIVE, color, depth, depthState, floatBuffer, pass, picture, pipeline, pixels, render, target };
