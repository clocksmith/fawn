// SPIR-V for texture built-ins.
import { SpirvExpressions } from './wgsl-spirv-expressions.js';
import { F32, U32, elementOf, vectorOf } from './wgsl-type-system.js';

const OPERAND = Object.freeze({ Bias: 0x1, Lod: 0x2, Grad: 0x4, ConstOffset: 0x8, Sample: 0x40 });

function sizeType(texture, layers) {
  const width = (texture.dimension === '1d' ? 1 : texture.dimension === '3d' ? 3 : 2) + (layers ? 1 : 0);
  return width === 1 ? U32 : vectorOf(U32, width);
}

class SpirvTextures extends SpirvExpressions {
  image(root) {
    const { id, typeId } = this.roots.get(root.id);
    return this.op('Load', typeId, id);
  }
  combined({ texture, sampler }) {
    const image = this.image(texture), state = this.image(sampler);
    return this.op('SampledImage', this.sampledImageType(this.roots.get(texture.id).typeId), image, state);
  }

  /** Coordinates with the array layer appended, both in the element type of the coordinates. */
  coordinates({ coords, array }) {
    const value = this.value(coords);
    if (!array) return value;
    const element = elementOf(coords.type);
    const layer = this.convert(element, array.type, this.value(array));
    return this.op('CompositeConstruct', this.type(vectorOf(element, (coords.type.width ?? 1) + 1)), value, layer);
  }

  texture(node) {
    switch (node.name) {
      case 'textureDimensions': return this.dimensions(node);
      case 'textureNumLayers': return this.layers(node);
      case 'textureNumLevels': return this.query('ImageQueryLevels', U32, node.texture);
      case 'textureNumSamples': return this.query('ImageQuerySamples', U32, node.texture);
      case 'textureLoad': return this.load(node);
      default: return this.sample(node);
    }
  }
  query(op, type, texture, ...operands) {
    this.capability('ImageQuery');
    return this.op(op, this.type(type), this.image(texture), ...operands);
  }
  size(texture, level) {
    const { type } = texture;
    const result = sizeType(type, type.arrayed);
    const withLevels = type.shape === 'sampled' || type.shape === 'depth' || type.shape === 'external';
    if (!withLevels) return { result, id: this.query('ImageQuerySize', result, texture) };
    return {
      result,
      id: this.query('ImageQuerySizeLod', result, texture, level ? this.value(level) : this.constant(U32, 0)),
    };
  }
  dimensions({ texture, type, args: { level } }) {
    const { result, id } = this.size(texture, level);
    if (result === type) return id;
    if (type === U32) return this.op('CompositeExtract', this.type(U32), id, 0);
    return this.op('VectorShuffle', this.type(type), id, id, ...Array.from({ length: type.width }, (_, i) => i));
  }
  layers({ texture }) {
    const { result, id } = this.size(texture, null);
    return this.op('CompositeExtract', this.type(U32), id, result.width - 1);
  }

  // Depth reads return four components, of which WGSL has only the first.
  finish(type, texel) { return type === F32 ? this.op('CompositeExtract', this.type(F32), texel, 0) : texel; }

  load({ texture, type, args }) {
    const image = this.image(texture);
    const at = this.coordinates(args);
    const texel = this.type(type === F32 ? vectorOf(F32, 4) : type);
    if (texture.type.shape === 'storage') return this.op('ImageRead', texel, image, at);
    const operand = args.sample ? [OPERAND.Sample, this.value(args.sample)] :
      [OPERAND.Lod, args.level ? this.value(args.level) : this.constant(U32, 0)];
    return this.finish(type, this.op('ImageFetch', texel, image, at, ...operand));
  }
  textureStore({ texture, args }) {
    const at = this.coordinates(args), value = this.value(args.value);
    this.emit('ImageWrite', this.image(texture), at, value);
  }

  sample(node) {
    const { name, type, args } = node;
    const at = this.coordinates(args);
    const reference = args.reference && this.value(args.reference);
    const gather = name.startsWith('textureGather');
    let mask = 0;
    const operands = [];
    const add = (flag, ...ids) => { mask |= OPERAND[flag]; operands.push(...ids); };
    if (args.bias) add('Bias', this.value(args.bias));
    if (args.level) add('Lod', this.value(args.level));
    else if (name === 'textureSampleCompareLevel') add('Lod', this.constant(F32, 0));
    if (args.ddx) add('Grad', this.value(args.ddx), this.value(args.ddy));
    if (args.offset) add('ConstOffset', this.value(args.offset));
    const extra = mask ? [mask, ...operands] : [];
    const image = this.combined(node);
    if (gather) {
      const typeId = this.type(type);
      if (reference) return this.op('ImageDrefGather', typeId, image, at, reference, ...extra);
      return this.op('ImageGather', typeId, image, at, this.constant(U32, args.component ?? 0), ...extra);
    }
    const explicit = mask & (OPERAND.Lod | OPERAND.Grad);
    if (reference) {
      return this.op(
        explicit ? 'ImageSampleDrefExplicitLod' : 'ImageSampleDrefImplicitLod',
        this.type(F32),
        image,
        at,
        reference,
        ...extra
      );
    }
    const texel = this.type(type === F32 ? vectorOf(F32, 4) : type);
    return this.finish(
      type,
      this.op(explicit ? 'ImageSampleExplicitLod' : 'ImageSampleImplicitLod', texel, image, at, ...extra)
    );
  }
}

export { SpirvTextures };
