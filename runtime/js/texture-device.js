// WebGPU color textures, views and queue/encoder transfers for the selected native backend.
import { MAX_EXPERIMENT_BUFFER_BYTES } from './buffer-core.js';
import { supportsColorTarget } from './render-device.js';
import { convertSamplerDescriptor, validateSamplerDescriptor } from './sampler-descriptor.js';

const SRC = 1, DST = 2, BINDING = 4, RENDER_ATTACHMENT = 16;
function requireValue(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { code: 'DOE_JS_VALIDATION' });
}
function integer(value, maximum = 0xffffffff) { return Number.isSafeInteger(value) && value >= 0 && value <= maximum; }
function dimensions(value, defaults) {
  if (Array.isArray(value)) return [value[0] ?? defaults[0], value[1] ?? defaults[1], value[2] ?? defaults[2]];
  return [value?.width ?? defaults[0], value?.height ?? defaults[1], value?.depthOrArrayLayers ?? defaults[2]];
}
function validateDefaults(descriptor, defaults) {
  for (const [key, value] of Object.entries(defaults)) {
    requireValue((descriptor[key] ?? value) === value, `Unsupported ${key}`);
  }
}

export function createTextureSurface(core, errors, assertOpen) {
  const textures = new WeakMap();
  const views = new WeakMap();
  function createTexture(descriptor) {
    assertOpen();
    const { format, usage, label = '', dimension = '2d', mipLevelCount = 1, sampleCount = 1 } = descriptor;
    const [width, height, depth] = dimensions(descriptor.size, [undefined, 1, 1]);
    const texelBytes = core.colorTransferBytes ? core.colorTransferBytes(format) : (format === 'rgba8unorm' ? 4 : 0);
    const createInfo = { width, height, depthOrArrayLayers: depth, dimension, mipLevelCount, sampleCount, format, usage };
    const texture = { label: String(label), ...createInfo,
      createView(desc = {}) {
        assertOpen();
        const view = { label: String(desc.label ?? '') };
        try {
          if (!core.colorTransferBytes) {
            validateDefaults(desc, { format, dimension: '2d', aspect: 'all', baseMipLevel: 0,
              mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1 });
          }
          const viewUsage = desc.usage === undefined || desc.usage === 0 ? usage : desc.usage;
          requireValue(integer(viewUsage) && !(viewUsage & ~usage), 'Unsupported view usage');
          const handle = core.createView(textures.get(texture)?.handle, desc);
          views.set(view, { handle, usage: viewUsage, format: desc.format ?? format, width, height });
        } catch (error) { errors.capture(error); }
        return view;
      },
      destroy() { textures.get(texture)?.handle.destroy(); },
    };
    try {
      if (!core.colorTransferBytes) {
        validateDefaults(descriptor, { dimension: '2d', mipLevelCount: 1, sampleCount: 1 });
        requireValue(depth === 1, 'Expected a single-layer texture');
      }
      const maximum = core.colorTransferBytes ? (dimension === '3d' ? 2048 : 8192) : 4096;
      requireValue(['1d', '2d', '3d'].includes(dimension) && texelBytes > 0, 'Unsupported texture dimension or format');
      requireValue(integer(width, maximum) && width && integer(height, dimension === '1d' ? 1 : maximum) && height &&
        integer(depth, dimension === '3d' ? maximum : dimension === '1d' ? 1 : 256) && depth, 'Invalid texture dimensions');
      const largest = Math.max(width, height, dimension === '3d' ? depth : 1);
      requireValue(sampleCount === 1 && integer(mipLevelCount, 1 + Math.floor(Math.log2(largest))) &&
        mipLevelCount && (dimension !== '1d' || mipLevelCount === 1), 'Invalid mip or sample count');
      const supported = SRC | DST | BINDING |
        (core.supportsRenderPass && supportsColorTarget(format) && dimension === '2d' &&
          depth === 1 && mipLevelCount === 1 ? RENDER_ATTACHMENT : 0);
      requireValue(integer(usage) && usage && !(usage & ~supported), 'Unsupported texture usage');
      requireValue(!descriptor.viewFormats?.some(value => value !== format), 'Alternate view formats are unsupported');
      let allocationBytes = 0;
      for (let mip = 0; mip < mipLevelCount; mip++) {
        allocationBytes += Math.max(1, width >> mip) * Math.max(1, height >> mip) *
          (dimension === '3d' ? Math.max(1, depth >> mip) : depth) * texelBytes;
      }
      if (allocationBytes > MAX_EXPERIMENT_BUFFER_BYTES) {
        throw Object.assign(new Error('Texture exceeds the JS provider allocation budget'), { code: 'DOE_JS_OUT_OF_MEMORY' });
      }
      textures.set(texture, { ...createInfo, depth, texelBytes, handle: core.createTexture(createInfo) });
    } catch (error) { errors.capture(error); }
    return texture;
  }
  function createSampler(desc = {}) {
    const descriptor = convertSamplerDescriptor(desc);
    const sampler = { label: descriptor.label };
    if (errors.isLost()) return sampler;
    assertOpen();
    const invalid = validateSamplerDescriptor(descriptor);
    if (invalid) errors.validation(invalid);
    else {
      try { core.createSampler(descriptor, sampler); } catch (error) { errors.capture(error); }
    }
    return sampler;
  }

  function region(side, extent, upload) {
    const item = textures.get(side.texture);
    requireValue(item && (item.usage & (upload ? DST : SRC)), 'Wrong texture ownership or copy usage');
    validateDefaults(side, { aspect: 'all' });
    const mipLevel = side.mipLevel ?? 0;
    requireValue(integer(mipLevel, item.mipLevelCount - 1), 'Unknown texture mip level');
    const origin = side.origin ?? {};
    const [x, y, z] = Array.isArray(origin) ? [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0] :
      [origin.x ?? 0, origin.y ?? 0, origin.z ?? 0];
    const [width, height, depth] = dimensions(extent, [undefined, 1, 1]);
    requireValue([x, y, z, width, height, depth].every(n => integer(n)) &&
      x + width <= Math.max(1, item.width >> mipLevel) && y + height <= Math.max(1, item.height >> mipLevel) &&
      z + depth <= (item.dimension === '3d' ? Math.max(1, item.depth >> mipLevel) : item.depth),
    'Copy region exceeds texture extent');
    return { texture: item.handle, format: item.format, dimension: item.dimension, width, height, depth,
      x, y, z, mipLevel, upload, texelBytes: item.texelBytes };
  }
  function layout(copy, source, aligned) {
    const offset = source.offset ?? 0;
    const row = copy.width * copy.texelBytes;
    const pitch = source.bytesPerRow ?? (aligned ? Math.ceil(row / 256) * 256 : row);
    const rowsPerImage = source.rowsPerImage ?? copy.height;
    requireValue(Number.isSafeInteger(offset) && offset >= 0 && (!aligned || offset % copy.texelBytes === 0), 'Invalid copy offset');
    requireValue(integer(pitch) && pitch >= row && (!aligned || pitch % 256 === 0), 'Invalid bytesPerRow');
    requireValue(copy.height <= 1 && copy.depth <= 1 || source.bytesPerRow !== undefined, 'Multiple rows or images require bytesPerRow');
    requireValue(copy.depth <= 1 || source.rowsPerImage !== undefined, 'Multiple images require rowsPerImage');
    requireValue(integer(rowsPerImage) && rowsPerImage >= copy.height, 'Invalid rowsPerImage');
    const span = copy.depth ? (copy.depth - 1) * rowsPerImage * pitch +
      (copy.height ? (copy.height - 1) * pitch + row : 0) : 0;
    requireValue(Number.isSafeInteger(span), 'Copy layout exceeds addressable range');
    return { offset, pitch, span, rowsPerImage };
  }
  function encode(encoder, track, source, destination, extent, upload) {
    const copy = region(upload ? destination : source, extent, upload);
    const side = upload ? source : destination;
    encoder.textureCopy({ ...copy, ...layout(copy, side, true), buffer: track(side.buffer) });
  }
  function encodeTextureCopy(encoder, source, destination, extent) {
    const copySize = dimensions(extent, [undefined, 1, 1]);
    const src = region(source, copySize, false);
    const dst = region(destination, copySize, true);
    requireValue(src.format.replace(/-srgb$/, '') === dst.format.replace(/-srgb$/, ''),
      'Texture copy formats must be identical apart from sRGB encoding');
    if (src.texture === dst.texture && src.mipLevel === dst.mipLevel) {
      const disjointLayers = src.dimension === '2d' &&
        (src.z + src.depth <= dst.z || dst.z + dst.depth <= src.z);
      requireValue(disjointLayers, 'Source and destination texture subresources overlap');
    }
    const row = src.width * src.texelBytes;
    const pitch = core.colorTransferBytes ? row : Math.ceil(row / 256) * 256;
    encoder.copyTextureToTexture(src, dst, pitch);
  }
  function writeTexture(destination, data, dataLayout, extent) {
    assertOpen();
    const isView = ArrayBuffer.isView(data);
    if (!isView && !(data instanceof ArrayBuffer) && !(data instanceof SharedArrayBuffer)) {
      throw new TypeError('Expected an ArrayBuffer or ArrayBuffer view');
    }
    const bytes = isView ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    let staging;
    try {
      const copy = region(destination, extent, true);
      const { offset, pitch, span, rowsPerImage } = layout(copy, dataLayout, false);
      requireValue(span <= bytes.byteLength && offset <= bytes.byteLength - span, 'Texture upload exceeds provided bytes');
      core.assertTextureLive(copy.texture);
      if (!copy.width || !copy.height || !copy.depth) return;
      const row = copy.width * copy.texelBytes;
      const aligned = core.colorTransferBytes ? row : Math.ceil(row / 256) * 256;
      const size = aligned * copy.height * copy.depth;
      if (size > MAX_EXPERIMENT_BUFFER_BYTES) {
        throw Object.assign(new Error('Texture staging exceeds the JS provider allocation budget'), { code: 'DOE_JS_OUT_OF_MEMORY' });
      }
      const packed = new Uint8Array(size);
      for (let z = 0; z < copy.depth; z++) {
        for (let y = 0; y < copy.height; y++) {
          const start = offset + (z * rowsPerImage + y) * pitch;
          packed.set(bytes.subarray(start, start + row), (z * copy.height + y) * aligned);
        }
      }
      staging = core.createBuffer(size, 4 | 8);
      errors.track(core.writeBuffer(staging, 0, packed));
      const encoder = core.createCommandEncoder();
      encoder.textureCopy({ ...copy, buffer: staging, offset: 0, pitch: aligned, rowsPerImage: copy.height, span: size });
      errors.track(core.submit(encoder.finish()));
    } catch (error) { errors.capture(error); }
    finally { staging?.destroy(); }
  }
  function renderView(attachment) {
    const view = views.get(attachment);
    const texture = textures.get(attachment);
    requireValue((view?.usage ?? texture?.usage) & RENDER_ATTACHMENT, 'Expected a render attachment from this device');
    if (view) return view;
    texture.defaultView ??= core.createView(texture.handle);
    return { handle: texture.defaultView, format: texture.format, width: texture.width, height: texture.height };
  }
  return { createTexture, createSampler, encode, encodeTextureCopy, writeTexture, renderView };
}
