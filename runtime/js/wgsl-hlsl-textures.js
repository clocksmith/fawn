// HLSL text for texture types and built-ins.
import { HlslExpressions, LANES } from './wgsl-hlsl-expressions.js';
import { F32, TEXEL_FORMATS, vectorOf } from './wgsl-type-system.js';

// A Direct3D view of a plain 2D texture cannot choose a layer, and a WebGPU view can. The driver therefore binds
// every 2D and cube view as an array view, and the shader reads its layer 0.
const SHAPES = Object.freeze({
  '1d': '1D',
  '2d': '2DArray',
  '2d-array': '2DArray',
  '3d': '3D',
  cube: 'CubeArray',
  'cube-array': 'CubeArray',
});
const FIRST_LAYER = '0';
const GATHERS = Object.freeze(['GatherRed', 'GatherGreen', 'GatherBlue', 'GatherAlpha']);
const SAMPLES = Object.freeze({
  textureSample: 'Sample',
  textureSampleBias: 'SampleBias',
  textureSampleLevel: 'SampleLevel',
  textureSampleGrad: 'SampleGrad',
  textureSampleCompare: 'SampleCmp',
  textureSampleCompareLevel: 'SampleCmpLevelZero',
  textureGatherCompare: 'GatherCmp',
});
const isWritable = type => type.shape === 'storage' && type.access !== 'read';
const isLone = type => type.dimension === '1d';
/** Whether the HLSL type has a layer that the WGSL type does not. */
const addsLayer = type => !type.arrayed && !type.multisampled && (type.dimension === '2d' || type.dimension === 'cube');

class HlslTextures extends HlslExpressions {
  textureType(type) {
    const { shape, dimension, multisampled, sampled, format } = type;
    const texel = vectorOf(shape === 'storage' ? TEXEL_FORMATS.get(format).channel : sampled ?? F32, 4);
    return `${isWritable(type) ? 'RW' : ''}Texture${multisampled ? '2DMS' : SHAPES[dimension]}<${this.type(texel)}>`;
  }

  /** A function that returns width, height, then depth or layers, then levels or samples. */
  sizes(root) {
    const { type } = root;
    const name = this.nameOf(root);
    const third = type.arrayed || type.dimension === '3d' || addsLayer(type);
    const hasLevels = !isWritable(type) && !type.multisampled;
    const last = hasLevels || type.multisampled;
    const outputs = [
      'size.x',
      ...(isLone(type) ? [] : ['size.y']),
      ...(third ? ['size.z'] : []),
      ...(last ? ['size.w'] : []),
    ];
    return this.helper(`sizes_${name}`, [
      `uint4 doe_sizes_${name}(uint level) {`,
      '  uint4 size = uint4(1u, 1u, 1u, 1u);',
      `  ${name}.GetDimensions(${[...(hasLevels ? ['level'] : []), ...outputs].join(', ')});`,
      '  return size;',
      '}',
    ]);
  }

  texture(node) {
    const { name, type, texture, args } = node;
    const sizes = level => `${this.sizes(texture)}(${level ? this.bare(level) : '0u'})`;
    switch (name) {
      case 'textureDimensions': return `${sizes(args.level)}.${LANES.slice(0, type.width ?? 1)}`;
      case 'textureNumLayers': return `${sizes()}.z`;
      case 'textureNumLevels': case 'textureNumSamples': return `${sizes()}.w`;
      case 'textureLoad': return this.load(node);
      default: return this.sample(node);
    }
  }

  /** Coordinates and layer, then `level` as text, in one vector of `element`. */
  joined(element, type, coords, array, level) {
    const layer = array ? this.bare(array) : addsLayer(type) ? FIRST_LAYER : undefined;
    const list = [this.bare(coords), layer, level].filter(item => item !== undefined);
    const width = (coords.type.width ?? 1) + list.length - 1;
    return `${element}${width === 1 ? '' : width}(${list.join(', ')})`;
  }
  load({ texture, type, args: { coords, array, level, sample } }) {
    const name = this.nameOf(texture);
    const kind = texture.type;
    if (isWritable(kind)) return `${name}[${this.joined('uint', kind, coords, array)}]`;
    const at = kind.multisampled ? `${this.joined('int', kind, coords, array)}, int(${this.bare(sample)})` :
      this.joined('int', kind, coords, array, level ? this.bare(level) : '0'); // Storage textures have no level.
    return `${name}.Load(${at})${type === F32 ? '.x' : ''}`;
  }
  textureStore({ texture, args: { coords, array, value } }) {
    this.write(`${this.nameOf(texture)}[${this.joined('uint', texture.type, coords, array)}] = ${this.bare(value)};`);
  }

  sample({ name, type, texture, sampler, args }) {
    const { coords, array, reference, bias, level, ddx, ddy, offset, component } = args;
    const at = array || addsLayer(texture.type) ? this.joined('float', texture.type, coords, array) : this.bare(coords);
    const list = [
      this.nameOf(sampler),
      at,
      ...[reference, bias, level, ddx, ddy, offset].filter(Boolean).map(item => this.bare(item)),
    ];
    const method = SAMPLES[name] ?? GATHERS[component ?? 0];
    const text = `${this.nameOf(texture)}.${method}(${list.join(', ')})`;
    return type === F32 && !reference ? `${text}.x` : text;
  }
}

export { HlslTextures, LANES, isWritable };
