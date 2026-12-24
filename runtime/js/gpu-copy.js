// Checks for copies between buffers, textures and app memory, shared by the encoder and the queue.
import { GPUBufferUsage, GPUTextureUsage } from './gpu-constants.js';
import { requireUsable } from './gpu-core.js';
import { failValidation } from './gpu-errors.js';
import { requireBuffer } from './gpu-buffer.js';
import { KIND, requireState } from './gpu-object.js';
import { ASPECTS, physicalExtent } from './gpu-texture.js';
import { required, toDictionary, toEnum, toOrigin3D, toU32, toU64 } from './webidl.js';

const ROW_ALIGNMENT = 256;
const DEPTH_STENCIL_OFFSET_ALIGNMENT = 4;

// === Conversion ===

function convertDataLayout(raw, path) {
  const optional = name => (raw[name] === undefined ? undefined : toU32(raw[name], `${path}.${name}`));
  return {
    bytesPerRow: optional('bytesPerRow'),
    offset: raw.offset === undefined ? 0 : toU64(raw.offset, `${path}.offset`),
    rowsPerImage: optional('rowsPerImage'),
  };
}

function convertBufferSide(value, path) {
  const raw = toDictionary(value, path);
  const layout = convertDataLayout(raw, path);
  return {
    ...layout,
    path,
    buffer: requireState(required(raw.buffer, `${path}.buffer`), KIND.BUFFER, `${path}.buffer`),
  };
}

function convertTextureSide(value, path) {
  const raw = toDictionary(value, path);
  return {
    path,
    aspect: raw.aspect === undefined ? 'all' : toEnum(raw.aspect, ASPECTS, `${path}.aspect`),
    mipLevel: raw.mipLevel === undefined ? 0 : toU32(raw.mipLevel, `${path}.mipLevel`),
    origin: toOrigin3D(raw.origin, `${path}.origin`),
    texture: requireState(required(raw.texture, `${path}.texture`), KIND.TEXTURE, `${path}.texture`),
  };
}

// === Validation ===

/** Check one texture side against the copy size [width, height, depth]. */
function validateTextureSide(core, side, usage, usageName, [width, height, depth]) {
  const { texture, mipLevel, origin: [x, y, z], path } = side;
  requireUsable(texture, core, `${path}.texture`);
  if ((texture.usage & usage) === 0) failValidation(`${path}.texture`, `needs the ${usageName} usage`);
  const { info } = texture;
  if (mipLevel >= texture.mipLevelCount) failValidation(`${path}.mipLevel`, `${mipLevel} is outside the texture`);
  if (x % info.blockWidth !== 0 || y % info.blockHeight !== 0) {
    failValidation(`${path}.origin`, `must be aligned to ${info.blockWidth}x${info.blockHeight} blocks`);
  }
  const extent = physicalExtent(texture, mipLevel);
  if (x + width > extent.width || y + height > extent.height || z + depth > extent.depth) {
    const box = `[${x}, ${y}, ${z}] + [${width}, ${height}, ${depth}]`;
    const level = `level ${mipLevel} ([${extent.width}, ${extent.height}, ${extent.depth}])`;
    failValidation(path, `${box} is outside ${level}`);
  }
  if (width % info.blockWidth !== 0 || height % info.blockHeight !== 0) {
    failValidation('copySize', `must be whole ${info.blockWidth}x${info.blockHeight} blocks`);
  }
  if (
    (!info.hasColor || texture.sampleCount > 1) &&
    (x !== 0 || y !== 0 || width !== extent.width || height !== extent.height)
  ) {
    failValidation(path, 'depth-stencil and multisampled textures are copied as whole layers');
  }
}

/** Bytes per block of the aspect a buffer copy addresses. */
function aspectBytes({ texture: { info, format }, aspect, path }, isSource) {
  if (info.hasColor) {
    if (aspect !== 'all') failValidation(`${path}.aspect`, `${format} has no ${aspect} aspect`);
    return info.bytes;
  }
  if (aspect === 'all' && info.hasDepth && info.hasStencil) {
    failValidation(`${path}.aspect`, `must name one aspect of ${format}`);
  }
  const selected = aspect === 'all' ? info.depth ?? info.stencil : aspect === 'depth-only' ? info.depth : info.stencil;
  if (selected === null) failValidation(`${path}.aspect`, `${format} has no ${aspect} aspect`);
  if (!(isSource ? selected.copySource : selected.copyDestination)) {
    failValidation(
      `${path}.aspect`,
      `the ${aspect} aspect of ${format} cannot be copied ${isSource ? 'to' : 'from'} a buffer`
    );
  }
  return selected.bytes;
}

/** Check a linear layout against `byteSize`, and return it with both strides filled in. */
function resolveDataLayout(
  { offset, bytesPerRow, rowsPerImage },
  byteSize,
  blockBytes,
  info,
  [width, height, depth],
  path
) {
  const rows = height / info.blockHeight;
  const rowBytes = (width / info.blockWidth) * blockBytes;
  if (bytesPerRow === undefined && (rows > 1 || depth > 1)) {
    failValidation(`${path}.bytesPerRow`, 'is required for more than one row');
  }
  if (rowsPerImage === undefined && depth > 1) {
    failValidation(`${path}.rowsPerImage`, 'is required for more than one image');
  }
  if (bytesPerRow !== undefined && bytesPerRow < rowBytes) {
    failValidation(`${path}.bytesPerRow`, `${bytesPerRow} is below the ${rowBytes} bytes of a row`);
  }
  if (rowsPerImage !== undefined && rowsPerImage < rows) {
    failValidation(`${path}.rowsPerImage`, `${rowsPerImage} is below the ${rows} rows of the copy`);
  }
  const stride = bytesPerRow ?? Math.ceil(rowBytes / ROW_ALIGNMENT) * ROW_ALIGNMENT;
  const imageRows = rowsPerImage ?? rows;
  let needed = 0;
  if (depth > 0) {
    needed = stride * imageRows * (depth - 1);
    if (rows > 0) needed += stride * (rows - 1) + rowBytes;
  }
  if (offset + needed > byteSize) {
    failValidation(path, `the copy needs ${needed} bytes at ${offset}, there are ${byteSize}`);
  }
  return { offset, bytesPerRow: stride, rowsPerImage: imageRows };
}

const isEmpty = ([width, height, depth]) => width === 0 || height === 0 || depth === 0;

/** Validate a buffer-texture copy. Returns the driver's `copy` object, or null for an empty copy. */
function prepareBufferTextureCopy(core, bufferSide, textureSide, size, isUpload) {
  const { buffer, path } = bufferSide;
  const { COPY_SRC, COPY_DST } = GPUBufferUsage;
  if (isUpload) requireBuffer(buffer, core, COPY_SRC, 'COPY_SRC', `${path}.buffer`);
  else requireBuffer(buffer, core, COPY_DST, 'COPY_DST', `${path}.buffer`);
  if (isUpload) validateTextureSide(core, textureSide, GPUTextureUsage.COPY_DST, 'COPY_DST', size);
  else validateTextureSide(core, textureSide, GPUTextureUsage.COPY_SRC, 'COPY_SRC', size);
  const { texture, mipLevel, aspect, origin } = textureSide;
  if (texture.sampleCount > 1) {
    failValidation(
      `${textureSide.path}.texture`,
      'multisampled textures cannot be copied to or from buffers'
    );
  }
  const blockBytes = aspectBytes(textureSide, !isUpload);
  const offsetAlignment = texture.info.hasColor ? blockBytes : DEPTH_STENCIL_OFFSET_ALIGNMENT;
  if (bufferSide.offset % offsetAlignment !== 0) {
    failValidation(`${path}.offset`, `must be a multiple of ${offsetAlignment}`);
  }
  if (bufferSide.bytesPerRow !== undefined && bufferSide.bytesPerRow % ROW_ALIGNMENT !== 0) {
    failValidation(`${path}.bytesPerRow`, `must be a multiple of ${ROW_ALIGNMENT}`);
  }
  const layout = resolveDataLayout(bufferSide, buffer.size, blockBytes, texture.info, size, path);
  if (isEmpty(size)) return null;
  return {
    texture: texture.native, mipLevel, aspect, x: origin[0], y: origin[1], z: origin[2],
    width: size[0], height: size[1], depth: size[2], buffer: buffer.native, ...layout,
  };
}

/** Validate a texture-texture copy. Returns the driver's `copy` object, or null for an empty copy. */
function prepareTextureCopy(core, source, destination, size) {
  validateTextureSide(core, source, GPUTextureUsage.COPY_SRC, 'COPY_SRC', size);
  validateTextureSide(core, destination, GPUTextureUsage.COPY_DST, 'COPY_DST', size);
  const from = source.texture;
  const to = destination.texture;
  if (from.sampleCount !== to.sampleCount) failValidation('destination.texture', 'the sample counts differ');
  if (from.info.baseFormat !== to.info.baseFormat) {
    failValidation('destination.texture', `${from.format} cannot be copied to ${to.format}`);
  }
  for (const { aspect, path, texture: { info } } of [source, destination]) {
    const covered =
      aspect === 'all' ||
      (aspect === 'depth-only' && !info.hasStencil && info.hasDepth) ||
      (aspect === 'stencil-only' && !info.hasDepth && info.hasStencil);
    if (!covered) failValidation(`${path}.aspect`, 'must cover every aspect of the format');
  }
  if (from === to && source.mipLevel === destination.mipLevel) {
    const [a, b, depth] = [source.origin[2], destination.origin[2], size[2]];
    if (from.dimension === '3d' || (a < b + depth && b < a + depth)) {
      failValidation('destination', 'overlaps the source');
    }
  }
  if (isEmpty(size)) return null;
  const side = ({ texture, mipLevel, origin: [x, y, z] }) => ({
    texture: texture.native,
    mipLevel,
    aspect: 'all',
    x,
    y,
    z,
  });
  return { source: side(source), destination: side(destination), width: size[0], height: size[1], depth: size[2] };
}

/** Validate queue.writeTexture. Returns the driver's destination and layout, or null for an empty write. */
function prepareTextureWrite(core, destination, layout, byteLength, size) {
  validateTextureSide(core, destination, GPUTextureUsage.COPY_DST, 'COPY_DST', size);
  const { texture, mipLevel, aspect, origin } = destination;
  if (texture.destroyed) failValidation('destination.texture', 'is destroyed');
  if (texture.sampleCount > 1) failValidation('destination.texture', 'multisampled textures cannot be written');
  const resolved = resolveDataLayout(
    layout,
    byteLength,
    aspectBytes(destination, false),
    texture.info,
    size,
    'dataLayout'
  );
  if (isEmpty(size)) return null;
  return {
    destination: {
      texture: texture.native,
      mipLevel,
      aspect,
      x: origin[0],
      y: origin[1],
      z: origin[2],
      width: size[0],
      height: size[1],
      depth: size[2],
    },
    layout: resolved,
  };
}

export {
  convertBufferSide, convertDataLayout, convertTextureSide, prepareBufferTextureCopy, prepareTextureCopy,
  prepareTextureWrite,
};
