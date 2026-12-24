// The optional WebGPU features a Vulkan device can offer. A feature is offered only when the device has every part
// of it.
//
// What a feature asks of texture formats is read from the shared format table, so the two cannot disagree.
import { FORMAT_FEATURE } from './vulkan-names.js';
import { TEXTURE_FORMATS } from './texture-formats.js';

const SAMPLES = 4;
// Vulkan format features behind the capability letters of texture-formats.js. M and S are about sample counts.
const NEEDED_BY_CAPABILITY = Object.freeze({
  R: FORMAT_FEATURE.COLOR, B: FORMAT_FEATURE.BLEND, F: FORMAT_FEATURE.SAMPLED | FORMAT_FEATURE.LINEAR,
  W: FORMAT_FEATURE.STORAGE, O: FORMAT_FEATURE.STORAGE, X: FORMAT_FEATURE.STORAGE,
});
const SHADER_STAGES = Object.freeze({ FRAGMENT: 0x10, COMPUTE: 0x20 });
// Basic, vote, arithmetic, ballot, shuffle, relative shuffle and quad: what WGSL's subgroup built-ins compile to.
const SUBGROUP_OPERATIONS = 0xbf;
const SUBGROUP_STAGES = SHADER_STAGES.FRAGMENT | SHADER_STAGES.COMPUTE;

// Features that need nothing but Vulkan features.
const NATIVE = Object.freeze({
  'depth-clip-control': ['depthClamp', 'depthClipEnable'],
  'indirect-first-instance': ['drawIndirectFirstInstance'],
  'shader-f16': ['shaderFloat16', 'storageBuffer16BitAccess'],
  'clip-distances': ['shaderClipDistance'],
  'dual-source-blending': ['dualSrcBlend'],
  'primitive-index': ['geometryShader'], // SPIR-V ties PrimitiveId in a fragment shader to this one
});
// Features that also need Vulkan formats to do more. The table says which ones.
const FORMATS = Object.freeze({
  'bgra8unorm-storage': ['shaderStorageImageWriteWithoutFormat'],
  'depth32float-stencil8': [],
  'float32-blendable': [],
  'float32-filterable': [],
  'rg11b10ufloat-renderable': [],
  'texture-compression-astc': ['textureCompressionASTC_LDR'],
  'texture-compression-bc': ['textureCompressionBC'],
  'texture-compression-etc2': ['textureCompressionETC2'],
  'texture-formats-tier1': ['shaderStorageImageExtendedFormats'],
  'texture-formats-tier2': ['shaderStorageImageExtendedFormats'],
});
const SLICED_3D = Object.freeze({
  'texture-compression-bc-sliced-3d': 'texture-compression-bc',
  'texture-compression-astc-sliced-3d': 'texture-compression-astc',
});

/** `describe(name)` returns `{ features, sampleCounts, is3D }` for a WebGPU format with optimal tiling. */
function webgpuFeatures(adapter, describe) {
  const has = names => names.every(name => adapter.features.has(name));

  const formatCan = (info, capabilities) => {
    const { features, sampleCounts } = describe(info.name);
    if (!info.hasColor) {
      return Boolean(features & FORMAT_FEATURE.DEPTH_STENCIL) && Boolean(features & FORMAT_FEATURE.SAMPLED);
    }
    let needed = FORMAT_FEATURE.SAMPLED;
    for (const letter of capabilities) needed |= NEEDED_BY_CAPABILITY[letter] ?? 0;
    return (features & needed) === needed && (!/[MS]/.test(capabilities) || Boolean(sampleCounts & SAMPLES));
  };
  const formatsCan = feature => Object.values(TEXTURE_FORMATS).every(info => {
    if (info.feature === feature) return formatCan(info, info.caps);
    return info.extra[feature] === undefined || formatCan(info, info.extra[feature]);
  });

  const features = new Set(['texture-component-swizzle']);
  for (const [name, needed] of Object.entries(NATIVE)) if (has(needed)) features.add(name);
  for (const [name, needed] of Object.entries(FORMATS)) if (has(needed) && formatsCan(name)) features.add(name);
  // A tier includes the features below it.
  if (!features.has('rg11b10ufloat-renderable')) features.delete('texture-formats-tier1');
  if (!features.has('texture-formats-tier1')) features.delete('texture-formats-tier2');
  for (const [name, base] of Object.entries(SLICED_3D)) {
    if (
      features.has(base) &&
      Object.values(TEXTURE_FORMATS).every(info => info.sliced3DFeature !== name || describe(info.name).is3D)
    ) {
      features.add(name);
    }
  }
  if (adapter.timestampBits > 0 && adapter.timestampPeriod > 0) features.add('timestamp-query');
  const { stages, operations } = adapter.subgroups;
  if (
    (stages & SUBGROUP_STAGES) === SUBGROUP_STAGES &&
    (operations & SUBGROUP_OPERATIONS) === SUBGROUP_OPERATIONS &&
    has(['shaderSubgroupExtendedTypes'])
  ) {
    features.add('subgroups');
  }
  return [...features].sort();
}

export { webgpuFeatures };
