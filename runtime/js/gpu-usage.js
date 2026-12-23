// Usage scopes: which uses of one buffer or texture subresource may coexist.

/** Uses inside one scope. Reads combine with reads, a storage use only with the same storage use. */
const USAGE = Object.freeze({ READ: 1, STORAGE: 2, WRITE_ONLY_STORAGE: 4, ATTACHMENT: 8 });

const ALL_STAGES = 7;
const ANY_ASPECT = 1;

const isCompatible = bits => (bits & (bits - 1)) === 0;

const rangesOverlap = (start, length, otherStart, otherLength) => start < otherStart + otherLength && otherStart < start + length;

/** Two views of one texture touch a common subresource. */
function viewsOverlap(a, b) {
  return (a.aspects & b.aspects) !== 0 &&
    rangesOverlap(a.baseMipLevel, a.mipLevelCount, b.baseMipLevel, b.mipLevelCount) &&
    rangesOverlap(a.baseArrayLayer, a.arrayLayerCount, b.baseArrayLayer, b.arrayLayerCount);
}

/** Everything one render pass, or one dispatch, uses. Conflicts are recorded, not thrown. */
class UsageScope {
  constructor() {
    this.buffers = new Map(); // buffer state -> usage bits
    this.textures = new Map(); // texture state -> [{ view, aspects, usage }]
    this.conflict = null;
  }

  clear() {
    this.buffers.clear();
    this.textures.clear();
    this.conflict = null;
  }

  addBuffer(buffer, usage) {
    const known = this.buffers.get(buffer);
    if (known === usage) return;
    const bits = known === undefined ? usage : known | usage;
    this.buffers.set(buffer, bits);
    if (!isCompatible(bits)) this.conflict ??= `buffer "${buffer.label}" is written and used in another way in one usage scope`;
  }

  /** `aspects` narrows the view for attachments whose aspects differ in use. */
  addView(view, usage, aspects = view.aspects) {
    const { texture } = view;
    const uses = this.textures.get(texture);
    if (uses === undefined) {
      this.textures.set(texture, [{ view, aspects, usage }]);
      return;
    }
    for (const use of uses) {
      if (use.view === view && use.usage === usage && use.aspects === aspects) return;
      if (this.conflict !== null || isCompatible(use.usage | usage) || (use.aspects & aspects) === 0) continue;
      if (viewsOverlap({ ...use.view, aspects: use.aspects }, { ...view, aspects })) {
        this.conflict = `texture "${texture.label}" is written and used in another way in one usage scope`;
      }
    }
    uses.push({ view, aspects, usage });
  }

  /** Whether a view shares a subresource with an attachment of this scope. */
  isAttached(view, aspects) {
    return (this.textures.get(view.texture) ?? []).some(use => use.usage === USAGE.ATTACHMENT && (use.aspects & aspects) !== 0 &&
      viewsOverlap({ ...use.view, aspects: ANY_ASPECT }, { ...view, aspects: ANY_ASPECT }));
  }

  addIndirect(buffer) { this.addBuffer(buffer, USAGE.READ); }

  /** `stages` limits the uses to bindings visible in those shader stages. */
  addBindGroup(group, stages = ALL_STAGES) {
    for (const { buffer, usage, visibility } of group.buffers) if ((visibility & stages) !== 0) this.addBuffer(buffer, usage);
    for (const { view, usage, visibility } of group.views) if ((visibility & stages) !== 0) this.addView(view, usage);
  }

  /** Take over the uses a render bundle recorded. */
  addScope(other) {
    this.conflict ??= other.conflict;
    for (const [buffer, bits] of other.buffers) this.addBuffer(buffer, bits);
    for (const uses of other.textures.values()) for (const { view, usage, aspects } of uses) this.addView(view, usage, aspects);
  }
}

/**
 * Whether bind groups used together give one shader stage two overlapping bindings with a writable one among them.
 * `offsets` holds the dynamic offsets per group, or is null.
 */
function aliasesWritable(groups, offsets) {
  const buffers = [];
  const views = [];
  for (let g = 0; g < groups.length; g++) {
    const group = groups[g];
    if (!group) continue;
    for (const { buffer, offset, size, visibility, usage, dynamicIndex } of group.buffers) {
      const start = dynamicIndex >= 0 && offsets !== null ? offset + offsets[g][dynamicIndex] : offset;
      for (const other of buffers) {
        if (other.buffer === buffer && (other.visibility & visibility) !== 0 && (other.usage | usage) !== USAGE.READ &&
            rangesOverlap(start, size, other.start, other.size)) return true;
      }
      buffers.push({ buffer, start, size, visibility, usage });
    }
    for (const use of group.views) {
      for (const other of views) {
        if (other.view.texture === use.view.texture && (other.visibility & use.visibility) !== 0 &&
            (other.usage | use.usage) !== USAGE.READ && viewsOverlap(other.view, use.view)) return true;
      }
      views.push(use);
    }
  }
  return false;
}

export { USAGE, UsageScope, aliasesWritable };
