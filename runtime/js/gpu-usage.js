// Usage scopes: which uses of one buffer or texture subresource may coexist.

/** Uses inside one scope. Reads combine with reads, a storage use only with the same storage use. */
const USAGE = Object.freeze({ READ: 1, STORAGE: 2, WRITE_ONLY_STORAGE: 4, ATTACHMENT: 8 });

const ANY_ASPECT = 1;

const isCompatible = bits => (bits & (bits - 1)) === 0;

const rangesOverlap = (start, length, otherStart, otherLength) =>
  start < otherStart + otherLength && otherStart < start + length;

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
    if (!isCompatible(bits)) {
      this.conflict ??= `buffer "${buffer.label}" is written and used in another way in one usage scope`;
    }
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
    return (this.textures.get(view.texture) ?? []).some(
      use =>
        use.usage === USAGE.ATTACHMENT &&
        (use.aspects & aspects) !== 0 &&
        viewsOverlap({ ...use.view, aspects: ANY_ASPECT }, { ...view, aspects: ANY_ASPECT })
    );
  }

  addIndirect(buffer) { this.addBuffer(buffer, USAGE.READ); }

  /** Every binding counts, also one that no shader stage can see. */
  addBindGroup(group) {
    for (const { buffer, usage } of group.buffers) this.addBuffer(buffer, usage);
    for (const { view, usage } of group.views) this.addView(view, usage);
  }

  /** Take over the uses a render bundle recorded. */
  addScope(other) {
    this.conflict ??= other.conflict;
    for (const [buffer, bits] of other.buffers) this.addBuffer(buffer, bits);
    for (const uses of other.textures.values()) {
      for (const { view, usage, aspects } of uses) {
        this.addView(view, usage, aspects);
      }
    }
  }
}

function bindingStart(use, offsets, group) {
  return use.dynamicIndex >= 0 && offsets !== null ? use.offset + offsets[group][use.dynamicIndex] : use.offset;
}

/**
 * Compare each binding with earlier ones in place. A group can be bound at multiple indices
 * with different dynamic offsets, so the index, not object identity, determines the earlier bindings.
 */
function aliasesWritable(groups, offsets) {
  for (let g = 0; g < groups.length; g++) {
    const group = groups[g];
    if (!group) continue;
    for (let h = 0; h <= g; h++) {
      const prior = groups[h];
      if (!prior) continue;
      for (let i = 0; i < group.buffers.length; i++) {
        const use = group.buffers[i], end = h === g ? i : prior.buffers.length;
        for (let j = 0; j < end; j++) {
          const other = prior.buffers[j];
          if (other.buffer === use.buffer && (other.visibility & use.visibility) !== 0 &&
              (other.usage | use.usage) !== USAGE.READ &&
              rangesOverlap(bindingStart(use, offsets, g), use.size, bindingStart(other, offsets, h), other.size)) return true;
        }
      }
      for (let i = 0; i < group.views.length; i++) {
        const use = group.views[i], end = h === g ? i : prior.views.length;
        for (let j = 0; j < end; j++) {
          const other = prior.views[j];
          if (other.view.texture === use.view.texture && (other.visibility & use.visibility) !== 0 &&
              (other.usage | use.usage) !== USAGE.READ && viewsOverlap(other.view, use.view)) return true;
        }
      }
    }
  }
  return false;
}

export { USAGE, UsageScope, aliasesWritable };
