#!/usr/bin/env node
// Batch-update browser cells in webgpu-spec-index.jsonl based on browser test evidence.
//
// Browser backend = Chromium Track A, where Fawn replaces Dawn as the WebGPU
// implementation.
//
// Evidence sources:
//   - browser/chromium/scripts/webgpu-playwright-smoke.mjs
//   - browser/chromium/scripts/webgpu-playwright-layered-bench.mjs
//   - browser/chromium/artifacts/ (passing Doe mode results)
//
// Classification rules:
//   - "implemented"  = API exercised and verified in browser Playwright tests
//   - "partial"      = runtime implements but browser test hasn't fully exercised it
//   - "unreviewed"   = no browser evidence at all
//   - "out_of_scope" = not applicable to browser path
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SPEC_INDEX_PATH = 'config/webgpu-spec-index.jsonl';

// ---------------------------------------------------------------------------
// Interfaces with browser test evidence for implementation status.
// ---------------------------------------------------------------------------

const INTERFACE_IMPLEMENTED = new Set([
  'GPU',
  'GPUAdapter',
  'GPUBuffer',
  'GPUBindGroup',
  'GPUBindGroupLayout',
  'GPUCanvasContext',
  'GPUCommandBuffer',
  'GPUCommandEncoder',
  'GPUComputePassEncoder',
  'GPUComputePipeline',
  'GPUDevice',
  'GPUMapMode',
  'GPUQueue',
  'GPURenderBundle',
  'GPURenderBundleEncoder',
  'GPURenderPassEncoder',
  'GPURenderPipeline',
  'GPUSampler',
  'GPUShaderModule',
  'GPUShaderStage',
  'GPUTexture',
  'GPUTextureView',
  'GPUBufferUsage',
  'GPUTextureUsage',
]);

const INTERFACE_PARTIAL = new Set([
  'GPUAdapterInfo',
  'GPUComputePipelineDescriptor',
  'GPUPipelineLayout',
  'GPURenderPipelineDescriptor',
  'GPUSupportedLimits',
]);

const DICT_IMPLEMENTED = new Set([
  'GPUBindGroupDescriptor',
  'GPUBindGroupEntry',
  'GPUBindGroupLayoutDescriptor',
  'GPUBindGroupLayoutEntry',
  'GPUBlendComponent',
  'GPUBlendState',
  'GPUBufferBinding',
  'GPUBufferBindingLayout',
  'GPUBufferDescriptor',
  'GPUCanvasConfiguration',
  'GPUColorDict',
  'GPUColorTargetState',
  'GPUComputePassDescriptor',
  'GPUDeviceDescriptor',
  'GPUExtent3DDict',
  'GPUFragmentState',
  'GPUMultisampleState',
  'GPUPrimitiveState',
  'GPURenderBundleEncoderDescriptor',
  'GPURenderPassColorAttachment',
  'GPURenderPassDescriptor',
  'GPUSamplerDescriptor',
  'GPUShaderModuleDescriptor',
  'GPUTexelCopyBufferInfo',
  'GPUTexelCopyTextureInfo',
  'GPUTextureDescriptor',
  'GPUVertexState',
]);

const DICT_PARTIAL = new Set([
  'GPUDepthStencilState',
  'GPUPipelineLayoutDescriptor',
  'GPURenderPassDepthStencilAttachment',
  'GPURenderPassLayout',
  'GPUStencilFaceState',
  'GPUTextureBindingLayout',
  'GPUTextureViewDescriptor',
  'GPUStorageTextureBindingLayout',
  'GPUSamplerBindingLayout',
]);

const ALL_IMPLEMENTED_INTERFACES = new Set([...INTERFACE_IMPLEMENTED, ...DICT_IMPLEMENTED]);
const ALL_PARTIAL_INTERFACES = new Set([...INTERFACE_PARTIAL, ...DICT_PARTIAL]);

function pairKey(parent, name) {
  return `${parent}\0${name}`;
}

function pairSet(pairs) {
  return new Set(pairs.map(([parent, name]) => pairKey(parent, name)));
}

// ---------------------------------------------------------------------------
// Member-level overrides: [InterfaceName, MemberName] -> implemented
// ---------------------------------------------------------------------------

const MEMBER_IMPLEMENTED = pairSet([
  ['GPU', 'requestAdapter'],
  ['GPU', 'getPreferredCanvasFormat'],
  ['GPU', 'wgslLanguageFeatures'],
  ['GPUAdapter', 'requestDevice'],
  ['GPUAdapter', 'features'],
  ['GPUAdapter', 'info'],
  ['GPUAdapter', 'limits'],
  ['GPUDevice', 'createBuffer'],
  ['GPUDevice', 'createTexture'],
  ['GPUDevice', 'createSampler'],
  ['GPUDevice', 'createShaderModule'],
  ['GPUDevice', 'createComputePipeline'],
  ['GPUDevice', 'createComputePipelineAsync'],
  ['GPUDevice', 'createRenderPipeline'],
  ['GPUDevice', 'createBindGroup'],
  ['GPUDevice', 'createBindGroupLayout'],
  ['GPUDevice', 'createCommandEncoder'],
  ['GPUDevice', 'createRenderBundleEncoder'],
  ['GPUDevice', 'features'],
  ['GPUDevice', 'limits'],
  ['GPUDevice', 'queue'],
  ['GPUDevice', 'label'],
  ['GPUQueue', 'submit'],
  ['GPUQueue', 'writeBuffer'],
  ['GPUQueue', 'writeTexture'],
  ['GPUQueue', 'onSubmittedWorkDone'],
  ['GPUQueue', 'label'],
  ['GPUBuffer', 'mapAsync'],
  ['GPUBuffer', 'getMappedRange'],
  ['GPUBuffer', 'unmap'],
  ['GPUBuffer', 'destroy'],
  ['GPUBuffer', 'size'],
  ['GPUBuffer', 'usage'],
  ['GPUBuffer', 'label'],
  ['GPUTexture', 'createView'],
  ['GPUTexture', 'destroy'],
  ['GPUTexture', 'width'],
  ['GPUTexture', 'height'],
  ['GPUTexture', 'depthOrArrayLayers'],
  ['GPUTexture', 'format'],
  ['GPUTexture', 'sampleCount'],
  ['GPUTexture', 'mipLevelCount'],
  ['GPUTexture', 'dimension'],
  ['GPUTexture', 'usage'],
  ['GPUTexture', 'label'],
  ['GPUTextureView', 'label'],
  ['GPUShaderModule', 'label'],
  ['GPUComputePipeline', 'getBindGroupLayout'],
  ['GPUComputePipeline', 'label'],
  ['GPURenderPipeline', 'getBindGroupLayout'],
  ['GPURenderPipeline', 'label'],
  ['GPUCommandEncoder', 'beginComputePass'],
  ['GPUCommandEncoder', 'beginRenderPass'],
  ['GPUCommandEncoder', 'copyBufferToBuffer'],
  ['GPUCommandEncoder', 'copyTextureToBuffer'],
  ['GPUCommandEncoder', 'finish'],
  ['GPUCommandEncoder', 'label'],
  ['GPUComputePassEncoder', 'setPipeline'],
  ['GPUComputePassEncoder', 'setBindGroup'],
  ['GPUComputePassEncoder', 'dispatchWorkgroups'],
  ['GPUComputePassEncoder', 'end'],
  ['GPUComputePassEncoder', 'label'],
  ['GPURenderPassEncoder', 'setPipeline'],
  ['GPURenderPassEncoder', 'setBindGroup'],
  ['GPURenderPassEncoder', 'draw'],
  ['GPURenderPassEncoder', 'end'],
  ['GPURenderPassEncoder', 'executeBundles'],
  ['GPURenderPassEncoder', 'setViewport'],
  ['GPURenderPassEncoder', 'setScissorRect'],
  ['GPURenderPassEncoder', 'label'],
  ['GPURenderBundleEncoder', 'setPipeline'],
  ['GPURenderBundleEncoder', 'draw'],
  ['GPURenderBundleEncoder', 'finish'],
  ['GPURenderBundleEncoder', 'label'],
  ['GPURenderBundle', 'label'],
  ['GPUSampler', 'label'],
  ['GPUBindGroup', 'label'],
  ['GPUBindGroupLayout', 'label'],
  ['GPUCommandBuffer', 'label'],
  ['GPUCanvasContext', 'configure'],
  ['GPUCanvasContext', 'getCurrentTexture'],
  ['GPUCanvasContext', 'canvas'],
  ['GPUMapMode', 'READ'],
  ['GPUBufferUsage', 'COPY_DST'],
  ['GPUBufferUsage', 'COPY_SRC'],
  ['GPUBufferUsage', 'STORAGE'],
  ['GPUBufferUsage', 'MAP_READ'],
  ['GPUBufferUsage', 'MAP_WRITE'],
  ['GPUTextureUsage', 'RENDER_ATTACHMENT'],
  ['GPUTextureUsage', 'COPY_SRC'],
  ['GPUTextureUsage', 'COPY_DST'],
  ['GPUTextureUsage', 'TEXTURE_BINDING'],
  ['GPUShaderStage', 'COMPUTE'],
  ['GPUShaderStage', 'VERTEX'],
  ['GPUShaderStage', 'FRAGMENT'],
]);

const MEMBER_PARTIAL = pairSet([
  ['GPUDevice', 'createPipelineLayout'],
  ['GPUDevice', 'createQuerySet'],
  ['GPUDevice', 'createRenderPipelineAsync'],
  ['GPUDevice', 'destroy'],
  ['GPUDevice', 'pushErrorScope'],
  ['GPUDevice', 'popErrorScope'],
  ['GPUDevice', 'addEventListener'],
  ['GPUDevice', 'removeEventListener'],
  ['GPUDevice', 'adapterInfo'],
  ['GPUDevice', 'lost'],
  ['GPUDevice', 'onuncapturederror'],
  ['GPUBuffer', 'mapState'],
  ['GPUComputePassEncoder', 'dispatchWorkgroupsIndirect'],
  ['GPURenderPassEncoder', 'drawIndexed'],
  ['GPURenderPassEncoder', 'drawIndirect'],
  ['GPURenderPassEncoder', 'drawIndexedIndirect'],
  ['GPURenderPassEncoder', 'setVertexBuffer'],
  ['GPURenderPassEncoder', 'setIndexBuffer'],
  ['GPURenderPassEncoder', 'setBlendConstant'],
  ['GPURenderPassEncoder', 'setStencilReference'],
  ['GPURenderPassEncoder', 'beginOcclusionQuery'],
  ['GPURenderPassEncoder', 'endOcclusionQuery'],
  ['GPURenderPassEncoder', 'insertDebugMarker'],
  ['GPURenderPassEncoder', 'pushDebugGroup'],
  ['GPURenderPassEncoder', 'popDebugGroup'],
  ['GPURenderBundleEncoder', 'drawIndexed'],
  ['GPURenderBundleEncoder', 'drawIndirect'],
  ['GPURenderBundleEncoder', 'drawIndexedIndirect'],
  ['GPURenderBundleEncoder', 'setBindGroup'],
  ['GPURenderBundleEncoder', 'setVertexBuffer'],
  ['GPURenderBundleEncoder', 'setIndexBuffer'],
  ['GPURenderBundleEncoder', 'insertDebugMarker'],
  ['GPURenderBundleEncoder', 'pushDebugGroup'],
  ['GPURenderBundleEncoder', 'popDebugGroup'],
  ['GPUCommandEncoder', 'copyBufferToTexture'],
  ['GPUCommandEncoder', 'copyTextureToTexture'],
  ['GPUCommandEncoder', 'clearBuffer'],
  ['GPUCommandEncoder', 'resolveQuerySet'],
  ['GPUCommandEncoder', 'insertDebugMarker'],
  ['GPUCommandEncoder', 'pushDebugGroup'],
  ['GPUCommandEncoder', 'popDebugGroup'],
  ['GPUComputePassEncoder', 'insertDebugMarker'],
  ['GPUComputePassEncoder', 'pushDebugGroup'],
  ['GPUComputePassEncoder', 'popDebugGroup'],
  ['GPUCanvasContext', 'unconfigure'],
  ['GPUCanvasContext', 'getConfiguration'],
  ['GPUQueue', 'copyExternalImageToTexture'],
  ['GPUMapMode', 'WRITE'],
  ['GPUBufferUsage', 'INDEX'],
  ['GPUBufferUsage', 'INDIRECT'],
  ['GPUBufferUsage', 'VERTEX'],
  ['GPUBufferUsage', 'UNIFORM'],
  ['GPUBufferUsage', 'QUERY_RESOLVE'],
  ['GPUTextureUsage', 'STORAGE_BINDING'],
  ['GPUTextureUsage', 'TRANSIENT_ATTACHMENT'],
]);

// ---------------------------------------------------------------------------
// String unions exercised in browser tests
// ---------------------------------------------------------------------------

const STRING_UNION_IMPLEMENTED = new Set([
  'GPUAutoLayoutMode',
  'GPULoadOp',
  'GPUStoreOp',
  'GPUPrimitiveTopology',
  'GPUFilterMode',
  'GPUCanvasAlphaMode',
  'GPUTextureDimension',
]);

const STRING_UNION_PARTIAL = new Set([
  'GPUAddressMode',
  'GPUBlendFactor',
  'GPUBlendOperation',
  'GPUBufferBindingType',
  'GPUBufferMapState',
  'GPUCompareFunction',
  'GPUCullMode',
  'GPUFrontFace',
  'GPUIndexFormat',
  'GPUMipmapFilterMode',
  'GPUTextureAspect',
  'GPUTextureFormat',
  'GPUTextureSampleType',
  'GPUTextureViewDimension',
  'GPUVertexFormat',
  'GPUVertexStepMode',
  'GPUFeatureName',
  'GPUPowerPreference',
  'GPUQueryType',
  'GPUSamplerBindingType',
  'GPUStencilOperation',
  'GPUStorageTextureAccess',
  'GPUErrorFilter',
]);

const STRING_VALUE_IMPLEMENTED = pairSet([
  ['GPUAutoLayoutMode', 'auto'],
  ['GPULoadOp', 'clear'],
  ['GPULoadOp', 'load'],
  ['GPUStoreOp', 'store'],
  ['GPUStoreOp', 'discard'],
  ['GPUPrimitiveTopology', 'triangle-list'],
  ['GPUFilterMode', 'nearest'],
  ['GPUFilterMode', 'linear'],
  ['GPUCanvasAlphaMode', 'opaque'],
  ['GPUCanvasAlphaMode', 'premultiplied'],
  ['GPUTextureDimension', '2d'],
  ['GPUTextureFormat', 'rgba8unorm'],
  ['GPUTextureFormat', 'bgra8unorm'],
  ['GPUTextureFormat', 'rgba8unorm-srgb'],
  ['GPUTextureFormat', 'bgra8unorm-srgb'],
  ['GPUBufferBindingType', 'storage'],
  ['GPUBufferBindingType', 'uniform'],
  ['GPUTextureSampleType', 'float'],
  ['GPUTextureViewDimension', '2d'],
  ['GPUTextureAspect', 'all'],
]);

function getBrowser(row) {
  if (!row.browser || typeof row.browser !== 'object') {
    row.browser = {};
  }
  return row.browser;
}

export function updateInterface(row) {
  const name = row.name;
  const browser = getBrowser(row);
  const status = browser.impl ?? 'unreviewed';

  if (ALL_IMPLEMENTED_INTERFACES.has(name)) {
    if (status === 'unreviewed' || status === 'partial' || status === 'not_wired') {
      browser.impl = 'implemented';
      browser.notes = ['Verified via Playwright browser smoke and layered bench.'];
      if ((browser.correct ?? 'unreviewed') === 'unreviewed') {
        browser.correct = 'integration';
      }
      if ((browser.perf ?? 'unreviewed') === 'unreviewed') {
        browser.perf = 'diagnostic';
      }
    }
  } else if (ALL_PARTIAL_INTERFACES.has(name)) {
    if (status === 'unreviewed' || status === 'not_wired') {
      browser.impl = 'partial';
      browser.notes = ['Runtime implements but browser test coverage is incomplete.'];
      if ((browser.correct ?? 'unreviewed') === 'unreviewed') {
        browser.correct = 'integration';
      }
    }
  }
}

export function updateMember(row) {
  const key = pairKey(row.parent, row.name);
  const browser = getBrowser(row);
  const status = browser.impl ?? 'unreviewed';

  if (MEMBER_IMPLEMENTED.has(key)) {
    if (status === 'unreviewed' || status === 'partial' || status === 'not_wired') {
      browser.impl = 'implemented';
      if ((browser.correct ?? 'unreviewed') === 'unreviewed') {
        browser.correct = 'integration';
      }
      if ((browser.perf ?? 'unreviewed') === 'unreviewed') {
        browser.perf = 'diagnostic';
      }
    }
  } else if (MEMBER_PARTIAL.has(key)) {
    if (status === 'unreviewed' || status === 'not_wired') {
      browser.impl = 'partial';
      browser.notes = ['Runtime supports; browser test not yet exercised.'];
    }
  }
}

export function updateUnion(row) {
  const name = row.name;
  const browser = getBrowser(row);
  const status = browser.impl ?? 'unreviewed';

  if (STRING_UNION_IMPLEMENTED.has(name)) {
    if (status === 'unreviewed' || status === 'partial' || status === 'not_wired') {
      browser.impl = 'implemented';
      browser.notes = ['Exercised in browser Playwright tests.'];
      if ((browser.correct ?? 'unreviewed') === 'unreviewed') {
        browser.correct = 'integration';
      }
      if ((browser.perf ?? 'unreviewed') === 'unreviewed') {
        browser.perf = 'not_meaningful';
      }
    }
  } else if (STRING_UNION_PARTIAL.has(name)) {
    if (status === 'unreviewed' || status === 'not_wired') {
      browser.impl = 'partial';
      browser.notes = ['Some values exercised in browser tests; full coverage pending.'];
      if ((browser.correct ?? 'unreviewed') === 'unreviewed') {
        browser.correct = 'integration';
      }
    }
  }
}

export function updateValue(row) {
  const key = pairKey(row.parent, row.name);
  const browser = getBrowser(row);
  const status = browser.impl ?? 'unreviewed';

  if (STRING_VALUE_IMPLEMENTED.has(key)) {
    if (status === 'unreviewed' || status === 'partial' || status === 'not_wired') {
      browser.impl = 'implemented';
      if ((browser.correct ?? 'unreviewed') === 'unreviewed') {
        browser.correct = 'integration';
      }
      if ((browser.perf ?? 'unreviewed') === 'unreviewed') {
        browser.perf = 'not_meaningful';
      }
    }
  }
}

export function countBrowserStatuses(rows) {
  const counts = {};
  for (const row of rows) {
    const kind = row.kind;
    if (kind === 'interface' || kind === 'member' || kind === 'union' || kind === 'value') {
      const s = row.browser?.impl ?? 'unreviewed';
      counts[s] = (counts[s] ?? 0) + 1;
    }
  }
  return counts;
}

export function updateRows(rows) {
  for (const row of rows) {
    const kind = row.kind;
    if (kind === 'header') {
      row.lastUpdated = '2026-03-17';
    } else if (kind === 'interface') {
      updateInterface(row);
    } else if (kind === 'member') {
      updateMember(row);
    } else if (kind === 'union') {
      updateUnion(row);
    } else if (kind === 'value') {
      updateValue(row);
    }
  }
  return rows;
}

export function main(argv = process.argv.slice(2)) {
  let specIndexPath = SPEC_INDEX_PATH;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      console.log('usage: update-browser-spec-index.mjs [--spec-index PATH]');
      return 0;
    }
    if (arg === '--spec-index' && i + 1 < argv.length) {
      specIndexPath = argv[++i];
      continue;
    }
    if (arg.startsWith('--spec-index=')) {
      specIndexPath = arg.slice('--spec-index='.length);
      continue;
    }
    console.error(`error: unrecognized argument: ${arg}`);
    return 2;
  }

  const lines = readFileSync(specIndexPath, 'utf8').split(/\r?\n/).filter((line) => line.length > 0);
  const rows = lines.map((line) => JSON.parse(line));

  console.log('Before update:');
  const before = countBrowserStatuses(rows);
  for (const s of Object.keys(before).sort()) {
    console.log(`  ${s}: ${before[s]}`);
  }

  updateRows(rows);

  console.log('\nAfter update:');
  const after = countBrowserStatuses(rows);
  for (const s of Object.keys(after).sort()) {
    console.log(`  ${s}: ${after[s]}`);
  }

  const output = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(specIndexPath, output, 'utf8');

  console.log(`\nBrowser spec index updated in ${specIndexPath}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
