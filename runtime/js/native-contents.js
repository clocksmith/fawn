// Which parts of each texture have contents. WebGPU promises that the rest reads as zero.
//
// A texture has one entry per mip and array slice, with one bit per aspect. All depth slices of a 3D mip share an entry.
const ASPECT = Object.freeze({ MAIN: 1, STENCIL: 2 }); // MAIN is color or depth

const mipSize = (size, level) => Math.max(1, size >> level);

function emptyContents(isCombined, mipLevelCount, slices) {
  return { aspects: isCombined ? ASPECT.MAIN | ASPECT.STENCIL : ASPECT.MAIN, contents: new Uint8Array(mipLevelCount * slices),
    missing: mipLevelCount * slices };
}

function aspectBits(texture, aspect) {
  if (aspect === 'all' || !texture.isCombined) return texture.aspects;
  return aspect === 'stencil-only' ? ASPECT.STENCIL : ASPECT.MAIN;
}

/** True when a region covers its whole mip level (of each slice it names). */
function coversMip(texture, { mipLevel, x, y, z, width, height, depth }) {
  return x === 0 && y === 0 && width >= mipSize(texture.width, mipLevel) && height >= mipSize(texture.height, mipLevel) &&
    (!texture.is3D || (z === 0 && depth === mipSize(texture.depth, mipLevel)));
}

const firstSlice = (texture, z) => (texture.is3D ? 0 : z);
const sliceCount = (texture, depth) => (texture.is3D ? 1 : depth);

/** A subclass adds `zero(texture, level, slice, aspects)`, which records the clear. */
class TextureContents {
  constructor() {
    this.journal = null; // marks of the submission being recorded, for rollback
  }

  /** Zero whatever a use is about to read, or leave partly unwritten. */
  ensure(texture, level, slice, count, aspects) {
    if (!texture.missing) return;
    for (let i = slice; i < slice + count; i++) {
      const lacking = aspects & ~texture.contents[level * texture.slices + i];
      if (!lacking) continue;
      this.zero(texture, level, i, lacking);
      this.mark(texture, level, i, 1, lacking);
    }
  }

  ensureView({ texture, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount, aspects }) {
    for (let level = baseMipLevel; level < baseMipLevel + mipLevelCount && texture.missing; level++) {
      this.ensure(texture, level, baseArrayLayer, arrayLayerCount, aspects);
    }
  }

  /** Record that these aspects now have contents. */
  mark(texture, level, slice, count, aspects) {
    for (let i = slice; texture.missing && i < slice + count; i++) {
      const at = level * texture.slices + i, before = texture.contents[at];
      if ((before & aspects) === aspects) continue;
      this.journal?.push(texture, at, before);
      texture.contents[at] = before | aspects;
      if (texture.contents[at] === texture.aspects) texture.missing--;
    }
  }

  /** A pass discarded these aspects, so they read as zero from now on. */
  unmark(texture, level, slice, aspects) {
    const at = level * texture.slices + slice, before = texture.contents[at];
    if (!(before & aspects)) return;
    this.journal?.push(texture, at, before);
    if (before === texture.aspects) texture.missing++;
    texture.contents[at] = before & ~aspects;
  }

  beginRecording() { this.journal = []; }
  endRecording() { this.journal = null; }

  /** A submission failed, so the clears and writes it recorded never ran. */
  rollBack() {
    const { journal } = this;
    this.journal = null;
    for (let i = journal.length - 3; i >= 0; i -= 3) {
      const texture = journal[i], at = journal[i + 1], before = journal[i + 2];
      texture.missing += (texture.contents[at] === texture.aspects) - (before === texture.aspects);
      texture.contents[at] = before;
    }
  }
}

export { ASPECT, TextureContents, aspectBits, coversMip, emptyContents, firstSlice, mipSize, sliceCount };
