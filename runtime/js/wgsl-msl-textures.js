// Metal text for texture types and built-ins.
import { MetalExpressions } from './wgsl-msl-expressions.js';
import { F32, I32, TEXEL_FORMATS, U32 } from './wgsl-type-system.js';

const CHANNELS = new Map([[F32, 'float'], [I32, 'int'], [U32, 'uint']]);
const SHAPES = Object.freeze({
  '1d': '1d', '2d': '2d', '2d-array': '2d_array', '3d': '3d', cube: 'cube', 'cube-array': 'cube_array',
});
const GRADIENTS = Object.freeze({ '2d': '2d', '2d-array': '2d', '3d': '3d', cube: 'cube', 'cube-array': 'cube' });
const COMPONENTS = 'xyzw';
const isFlat = type => type.dimension === '1d';

class MetalTextures extends MetalExpressions {
  textureType(type) {
    const { shape, dimension, multisampled, depthTexture, sampled, format, access } = type;
    const channel = CHANNELS.get(shape === 'storage' ? TEXEL_FORMATS.get(format).channel : sampled ?? F32);
    const how = shape === 'storage' ? access : multisampled ? 'read' : 'sample';
    return `${depthTexture ? 'depth' : 'texture'}${SHAPES[dimension]}${
      multisampled ? '_ms' : ''
    }<${channel}, access::${how}>`;
  }

  texture(node) {
    const { name, texture, args } = node;
    const text = this.rootText(texture);
    switch (name) {
      case 'textureDimensions': return this.dimensions(text, node);
      case 'textureNumLayers': return `${text}.get_array_size()`;
      case 'textureNumLevels': return `${text}.get_num_mip_levels()`;
      case 'textureNumSamples': return `${text}.get_num_samples()`;
      case 'textureLoad': return `${text}.read(${this.texel(texture.type, args).join(', ')})`;
      default: return this.sample(text, node);
    }
  }
  dimensions(text, { texture: { type }, args: { level } }) {
    const lod = level && !isFlat(type) ? this.value(level) : '';
    if (isFlat(type)) return `${text}.get_width()`;
    const sizes = [`${text}.get_width(${lod})`, `${text}.get_height(${lod})`];
    if (type.dimension === '3d') sizes.push(`${text}.get_depth(${lod})`);
    return `uint${sizes.length}(${sizes.join(', ')})`;
  }
  /** Coordinates, layer, then level or sample. A 1D texture has one level, which Metal does not let us name. */
  texel(type, { coords, array, level, sample }) {
    const list = [coords, array, sample ?? (isFlat(type) ? null : level)];
    return list.filter(Boolean).map(item => this.value(item));
  }
  textureStore({ texture, args }) {
    const text = this.rootText(texture), isFenced = texture.type.access === 'read_write';
    // WGSL runs an invocation's loads and stores of one texel in order, Metal only across a fence: a load before this
    // store may otherwise read it, and a load after it may miss it.
    if (isFenced) this.write(`${text}.fence();`);
    this.write(`${text}.write(${[this.value(args.value), ...this.texel(texture.type, args)].join(', ')});`);
    if (isFenced) this.write(`${text}.fence();`);
  }

  sample(text, { name, texture: { type }, sampler, args }) {
    const { coords, array, reference, bias, level, ddx, ddy, offset, component } = args;
    const gather = name.startsWith('textureGather');
    const list = [this.rootText(sampler), ...[coords, array, reference].filter(Boolean).map(item => this.value(item))];
    if (bias) list.push(`bias(${this.value(bias)})`);
    if (ddx) list.push(`gradient${GRADIENTS[type.dimension]}(${this.value(ddx)}, ${this.value(ddy)})`);
    if (level && !isFlat(type)) list.push(`level(${this.value(level)})`);
    if (name === 'textureSampleCompareLevel') list.push('level(0.0f)');
    if (offset) list.push(this.value(offset));
    if (gather && !type.depthTexture) {
      if (!offset && !type.dimension.startsWith('cube')) list.push('int2(0)'); // The component comes after the offset.
      list.push(`component::${COMPONENTS[component ?? 0]}`);
    }
    return `${text}.${gather ? 'gather' : 'sample'}${reference ? '_compare' : ''}(${list.join(', ')})`;
  }
}

export { MetalTextures };
