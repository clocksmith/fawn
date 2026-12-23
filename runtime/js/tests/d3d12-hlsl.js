// Helpers for D3D12 tests with hand-written HLSL. The WGSL compiler has no HLSL for textures and few stage inputs yet, so
// these tests check the driver and not the compiler. The register is the binding, the space is the group, and vertex
// attributes and values between stages are TEXCOORD0 and up. 2D and cube textures are arrays, as DRIVER.md's views are bound.
import { createComputePipeline } from '../d3d12-compute-pass.js';
import { createRenderPipeline } from '../d3d12-render-pipeline.js';
import { C, createBuffer, createTexture, createView, inPass, readBytes, submit } from './d3d12-fixture.js';

const FULL = 'float4 main(uint i : SV_VertexID) : SV_Position { return float4(i == 1 ? 3 : -1, i == 2 ? 3 : -1, 0.5, 1); }';
const WHITE = 'float4 main() : SV_Target0 { return 1; }';
const FIRST = 'cbuffer First : register(b1, space7) { uint first_vertex; uint first_instance; };\n';
const NO_BLEND = Object.freeze({ format: 'rgba8unorm', writeMask: 15, blend: null });
const KEEP = Object.freeze({ compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' });
const PRIMITIVE = Object.freeze({ topology: 'triangle-list', stripIndexFormat: null, frontFace: 'ccw', cullMode: 'none', unclippedDepth: false });
const VERTEX = 1, FRAGMENT = 2, COMPUTE = 4;

/** The parts of a driver that pipelines use, with shaders that are HLSL already. */
function withHLSL({ native, device, shaders }) {
  const get = ({ hlsl, profile }) => ({ handle: shaders.source(hlsl, 'main', profile), hasFirst: hlsl.includes('register(b1, space7)') });
  return { native, device, shaders: { get, command: (...words) => shaders.command(...words) } };
}
/** `inputs` lists the WGSL builtins that the shader reads. */
const stageOf = (hlsl, profile, inputs = []) => ({ stage: { hlsl, profile, reflection: { inputs: inputs.map((builtin) => ({ builtin })), outputs: [] } } });

const depthState = (rest) => ({ format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always', stencilFront: KEEP, stencilBack: KEEP,
  stencilReadMask: 0xffffffff, stencilWriteMask: 0xffffffff, depthBias: 0, depthBiasSlopeScale: 0, depthBiasClamp: 0, ...rest });

function pipeline(driver, { vertex = FULL, fragment = WHITE, inputs = [], buffers = [], targets = [NO_BLEND], primitive = {}, depthStencil = null,
  multisample = {}, layouts = [], immediateSize = 0 } = {}) {
  return createRenderPipeline(withHLSL(driver), { layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: layouts, immediateSize }),
    vertex: { ...stageOf(vertex, 'vs_6_0', inputs), buffers }, primitive: { ...PRIMITIVE, ...primitive }, depthStencil,
    multisample: { count: 1, mask: 0xffffffff, alphaToCoverageEnabled: false, ...multisample },
    fragment: fragment && { ...stageOf(fragment, 'ps_6_0'), targets } });
}

/** Bind group entries are `{ kind, buffer | view | sampler }` plus what the layout needs, at bindings 0 and up. */
function bind(driver, entries, visibility) {
  const layout = driver.createBindGroupLayout({ label: '', entries: entries.map(({ kind, type = 'storage', access }, binding) =>
    ({ binding, visibility, kind, type, access, hasDynamicOffset: false, minBindingSize: 0 })) });
  const group = driver.createBindGroup({ label: '', layout, entries: entries.map(({ buffer = null, view = null, sampler = null }, binding) =>
    ({ binding, buffer, offset: 0, size: buffer?.size ?? 0, view, sampler })) });
  return { layout, group };
}

/** Run one workgroup of `body`. */
function runHLSL(driver, declarations, body, entries) {
  const { layout, group } = bind(driver, entries, COMPUTE);
  const { stage } = stageOf(`${declarations}\n[numthreads(1, 1, 1)] void main() { ${body} }`, 'cs_6_0');
  const pipelineState = createComputePipeline(withHLSL(driver), { layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: [layout], immediateSize: 0 }), compute: stage });
  submit(driver, ...inPass(C.SET_COMPUTE_PIPELINE, pipelineState, C.SET_BIND_GROUP, 0, group, 0, C.DISPATCH, 1, 1, 1));
}

/** Evaluate `count` floats of HLSL that may use texture `t` and sampler `s`. */
async function evaluate(driver, { view, sampler, type = 'Texture2DArray<float4>' }, expressions) {
  const buffer = createBuffer(driver, expressions.length * 4), entries = [{ kind: 'buffer', buffer }, { kind: 'texture', view }];
  if (sampler) entries.push({ kind: 'sampler', sampler });
  runHLSL(driver, `RWStructuredBuffer<float> o : register(u0); ${type} t : register(t1);${sampler ? ` ${sampler.isComparison ? 'SamplerComparisonState' : 'SamplerState'} s : register(s2);` : ''}`,
    expressions.map((expression, i) => `o[${i}] = ${expression};`).join(' '), entries);
  return [...new Float32Array((await readBytes(driver, buffer, buffer.size)).buffer)];
}
const createSampler = (driver, rest = {}) => ({ ...driver.createSampler({ label: '', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
  addressModeW: 'clamp-to-edge', magFilter: 'nearest', minFilter: 'nearest', mipmapFilter: 'nearest', lodMinClamp: 0, lodMaxClamp: 32,
  compare: null, maxAnisotropy: 1, ...rest }), isComparison: Boolean(rest.compare) });

const color = (view, rest = {}) => ({ view, depthSlice: 0, resolveTarget: null, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0], ...rest });
const depth = (view, rest = {}) => ({ view, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1, depthReadOnly: false,
  stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 0, stencilReadOnly: false, ...rest });
const pass = (colorAttachments, rest = {}) => ({ label: '', width: 4, height: 4, sampleCount: 1, colorAttachments, depthStencilAttachment: null,
  timestampWrites: null, occlusionQuerySet: null, occlusionQueries: [], bindGroups: [], buffers: [], ...rest });
const render = (driver, description, ...commands) => submit(driver, C.BEGIN_RENDER_PASS, description, ...commands, C.END_RENDER_PASS);

/** Tight bytes of one mip of a texture. */
async function pixels(driver, texture, [width, height, layers = 1] = [texture.width, texture.height], mipLevel = 0, aspect = 'all') {
  const bytes = aspect === 'stencil-only' ? 1 : texture.info.bytes || 4, row = width * bytes, buffer = createBuffer(driver, 256 * height * layers);
  submit(driver, C.COPY_TEXTURE_TO_BUFFER, { texture, mipLevel, aspect, x: 0, y: 0, z: 0, width, height, depth: layers, buffer, offset: 0, bytesPerRow: 256, rowsPerImage: height });
  const all = await readBytes(driver, buffer, 256 * height * layers);
  return Uint8Array.from(Array.from({ length: height * layers }, (_, y) => [...all.subarray(y * 256, y * 256 + row)]).flat());
}
/** Which RGBA8 pixels have red, as rows of # and dots. */
const picture = (bytes, width) => Array.from({ length: bytes.length / 4 / width }, (_, y) =>
  Array.from({ length: width }, (_, x) => (bytes[(y * width + x) * 4] ? '#' : '.')).join(''));

/** A buffer that holds a typed array. Its size is a multiple of four. */
function bufferWith(driver, data) {
  const buffer = createBuffer(driver, Math.ceil(data.byteLength / 4) * 4);
  driver.writeBuffer(buffer, 0, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return buffer;
}
const target = (driver, size = [4, 4], format = 'rgba8unorm', rest = {}) => {
  const texture = createTexture(driver, format, size, { usage: 0x17, ...rest });
  return { texture, view: createView(driver, texture) };
};
function upload(driver, texture, bytes, [width, height, depthOrLayers = 1], bytesPerRow, { mipLevel = 0, z = 0 } = {}) {
  driver.writeTexture({ texture, mipLevel, aspect: 'all', x: 0, y: 0, z, width, height, depth: depthOrLayers }, bytes,
    { offset: 0, bytesPerRow, rowsPerImage: height / (texture.info.blockHeight ?? 1) });
}

export { COMPUTE, FIRST, FRAGMENT, FULL, KEEP, NO_BLEND, PRIMITIVE, VERTEX, WHITE, bind, bufferWith, color, createSampler, depth, depthState, evaluate, pass, picture,
  pipeline, pixels, render, runHLSL, target, upload };
