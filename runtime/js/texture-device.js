// Supported shape: single-mip, single-layer RGBA8Unorm 2D uploads and readbacks.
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
    const { format, usage, label = '' } = descriptor;
    const [width, height, depth] = dimensions(descriptor.size, [undefined, 1, 1]);
    const texture = { label: String(label), width, height, depthOrArrayLayers: depth,
      format, usage, dimension: '2d', mipLevelCount: 1, sampleCount: 1,
      createView(desc = {}) {
        assertOpen();
        const view = { label: String(desc.label ?? '') };
        try {
          validateDefaults(desc, { format, dimension: '2d', aspect: 'all', baseMipLevel: 0,
            mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1 });
          const viewUsage = desc.usage === undefined || desc.usage === 0 ? usage : desc.usage;
          requireValue(integer(viewUsage) && !(viewUsage & ~usage), 'Unsupported view usage');
          const handle = core.createView(textures.get(texture)?.handle);
          views.set(view, { handle, usage: viewUsage });
        } catch (error) { errors.capture(error); }
        return view;
      },
      destroy() { textures.get(texture)?.handle.destroy(); },
    };
    try {
      validateDefaults(descriptor, { dimension: '2d', mipLevelCount: 1, sampleCount: 1 });
      requireValue(format === 'rgba8unorm' && depth === 1, 'Expected a single-layer rgba8unorm texture');
      requireValue(integer(width, 4096) && integer(height, 4096) && width && height, 'Invalid texture dimensions');
      const supported = SRC | DST | BINDING | (core.supportsRenderPass ? RENDER_ATTACHMENT : 0);
      requireValue(integer(usage) && usage && !(usage & ~supported), 'Unsupported texture usage');
      requireValue(!(descriptor.viewFormats?.length), 'Alternate view formats are unsupported');
      textures.set(texture, { handle: core.createTexture(width, height, usage), width, height, usage });
    } catch (error) { errors.capture(error); }
    return texture;
  }
  function createSampler(desc = {}) {
    assertOpen();
    const sampler = { label: String(desc.label ?? '') };
    try {
      validateDefaults(desc, { addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge',
        magFilter: 'nearest', minFilter: 'nearest', mipmapFilter: 'nearest', lodMinClamp: 0, lodMaxClamp: 32, maxAnisotropy: 1 });
      requireValue(desc.compare === undefined, 'Comparison samplers are unsupported');
      core.createSampler();
    } catch (error) { errors.capture(error); }
    return sampler;
  }

  function region(side, extent, upload) {
    const item = textures.get(side.texture);
    requireValue(item && (item.usage & (upload ? DST : SRC)), 'Wrong texture ownership or copy usage');
    validateDefaults(side, { mipLevel: 0, aspect: 'all' });
    const origin = side.origin ?? {};
    const [x, y, z] = Array.isArray(origin) ? [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0] :
      [origin.x ?? 0, origin.y ?? 0, origin.z ?? 0];
    const [width, height, depth] = dimensions(extent, [undefined, 1, 1]);
    requireValue([x,y,width,height].every(n => integer(n)) && z === 0 && depth === 1 &&
      x + width <= item.width && y + height <= item.height, 'Copy region exceeds texture extent');
    return { texture: item.handle, width, height, x, y, upload };
  }
  function layout(copy, source, aligned) {
    const offset = source.offset ?? 0, row = copy.width * 4;
    const pitch = source.bytesPerRow ?? (aligned ? Math.ceil(row / 256) * 256 : row);
    requireValue(integer(offset) && (!aligned || offset % 4 === 0), 'Invalid copy offset');
    requireValue(integer(pitch) && pitch >= row && (!aligned || pitch % 256 === 0), 'Invalid bytesPerRow');
    requireValue(copy.height <= 1 || source.bytesPerRow !== undefined, 'Multiple rows require bytesPerRow');
    requireValue(source.rowsPerImage === undefined || (integer(source.rowsPerImage) && source.rowsPerImage >= copy.height), 'Invalid rowsPerImage');
    return { offset, pitch, span: copy.width && copy.height ? (copy.height - 1) * pitch + row : 0 };
  }
  function encode(encoder, track, source, destination, extent, upload) {
    const copy = region(upload ? destination : source, extent, upload);
    const side = upload ? source : destination;
    encoder.textureCopy({ ...copy, ...layout(copy, side, true), buffer: track(side.buffer) });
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
      const { offset, pitch, span } = layout(copy, dataLayout, false);
      requireValue(offset + span <= bytes.byteLength, 'Texture upload exceeds provided bytes');
      const aligned = Math.ceil(copy.width * 4 / 256) * 256;
      const size = aligned * copy.height;
      requireValue(size <= 64 * 1024 * 1024, 'Texture upload exceeds experimental allocation limit');
      const packed = new Uint8Array(size);
      for (let y = 0; y < copy.height; y++) {
        const start = offset + y * pitch;
        packed.set(bytes.subarray(start, start + copy.width * 4), y * aligned);
      }
      staging = core.createBuffer(size, 4 | 8);
      errors.track(core.writeBuffer(staging, 0, packed));
      const encoder = core.createCommandEncoder();
      encoder.textureCopy({ ...copy, buffer: staging, offset: 0, pitch: aligned, span: size });
      errors.track(core.submit(encoder.finish()));
    } catch (error) { errors.capture(error); }
    finally { staging?.destroy(); }
  }
  function renderView(attachment) {
    const view = views.get(attachment);
    const texture = textures.get(attachment);
    requireValue((view?.usage ?? texture?.usage) & RENDER_ATTACHMENT, 'Expected a render attachment from this device');
    if (view) return view.handle;
    texture.defaultView ??= core.createView(texture.handle);
    return texture.defaultView;
  }
  return { createTexture, createSampler, encode, writeTexture, renderView };
}
