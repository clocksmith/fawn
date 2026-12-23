// Attributes and stage interfaces: @builtin, @location, @interpolate and what an entry point may use.
import { StatementChecker } from './wgsl-check-statements.js';
import { CONST, OVERRIDE } from './wgsl-fold.js';
import { ABSTRACT_INT, BOOL, F32, I32, U32, arrayOf, isNumericValue, vectorOf } from './wgsl-type-system.js';

const VEC3U = vectorOf(U32, 3), VEC4F = vectorOf(F32, 4);
const MAX_CLIP_DISTANCES = 8;

// Built-in value -> type, the stages that read it, the stages that write it, and the extension it needs.
const BUILTIN_VALUES = Object.freeze({
  vertex_index: { type: U32, input: ['vertex'] },
  instance_index: { type: U32, input: ['vertex'] },
  clip_distances: { type: null, output: ['vertex'], extension: 'clip_distances' },
  position: { type: VEC4F, input: ['fragment'], output: ['vertex'] },
  front_facing: { type: BOOL, input: ['fragment'] },
  frag_depth: { type: F32, output: ['fragment'] },
  primitive_index: { type: U32, input: ['fragment'], extension: 'primitive_index' },
  sample_index: { type: U32, input: ['fragment'] },
  sample_mask: { type: U32, input: ['fragment'], output: ['fragment'] },
  local_invocation_id: { type: VEC3U, input: ['compute'] },
  local_invocation_index: { type: U32, input: ['compute'] },
  global_invocation_id: { type: VEC3U, input: ['compute'] },
  global_invocation_index: { type: U32, input: ['compute'] },
  workgroup_id: { type: VEC3U, input: ['compute'] },
  workgroup_index: { type: U32, input: ['compute'] },
  num_workgroups: { type: VEC3U, input: ['compute'] },
  subgroup_invocation_id: { type: U32, input: ['compute', 'fragment'], extension: 'subgroups' },
  subgroup_size: { type: U32, input: ['compute', 'fragment'], extension: 'subgroups' },
  subgroup_id: { type: U32, input: ['compute'], extension: 'subgroups' },
  num_subgroups: { type: U32, input: ['compute'], extension: 'subgroups' },
});
const INTERPOLATION_SAMPLING = Object.freeze({
  perspective: ['center', 'centroid', 'sample'], linear: ['center', 'centroid', 'sample'], flat: ['first', 'either'],
});
const IO_ATTRIBUTES = ['builtin', 'location', 'blend_src', 'interpolate', 'invariant'];
const STAGES = ['vertex', 'fragment', 'compute'];
const isPowerOfTwo = value => Number.isInteger(Math.log2(value));

class InterfaceChecker extends StatementChecker {
  /** Index attributes by name. Only names in `allowed` may appear, each at most once. */
  attributes(list, allowed, where) {
    const found = {};
    for (const attribute of list) {
      const { name, pos } = attribute;
      if (!allowed.includes(name)) this.fail(pos, `@${name} cannot be applied to ${where}`);
      if (found[name]) this.fail(pos, `@${name} is given twice`);
      found[name] = attribute;
    }
    return found;
  }
  nonNegative(attribute) {
    const value = this.constantInteger(attribute.args[0], `the argument of @${attribute.name}`);
    if (value < 0) this.fail(attribute.args[0].pos, `the argument of @${attribute.name} must not be negative`);
    return value;
  }

  /** Read the IO attributes of a parameter, result or structure member. Null when there are none. */
  ioAttributes(found, type, pos) {
    const { builtin, location, blend_src: blend, interpolate, invariant } = found;
    if (!builtin && !location) {
      const stray = blend ?? interpolate ?? invariant;
      if (stray)
        this.fail(
          stray.pos,
          `@${stray.name} needs ${stray === invariant ? '@builtin(position)' : '@location'}`
        );
      return null;
    }
    if (builtin && location) this.fail(location.pos, '@location and @builtin cannot be combined');
    if (builtin) return this.builtinValue(builtin, { interpolate, blend, invariant }, pos);
    if (invariant) this.fail(invariant.pos, '@invariant needs @builtin(position)');
    if (!isNumericValue(type)) this.fail(location.pos, `@location needs a numeric scalar or vector, not ${type.name}`);
    const io = { location: this.nonNegative(location), type, pos, blendSrc: null, interpolation: null, sampling: null };
    if (blend) {
      this.requireExtension('dual_source_blending', blend.pos, '@blend_src');
      io.blendSrc = this.nonNegative(blend);
      if (io.blendSrc > 1) this.fail(blend.pos, '@blend_src must be 0 or 1');
    }
    if (interpolate) this.interpolation(io, interpolate);
    return io;
  }

  builtinValue({ args: [{ name, pos: namePos }] }, { interpolate, blend, invariant }, pos) {
    if (!Object.hasOwn(BUILTIN_VALUES, name)) this.fail(namePos, `unknown built-in value '${name}'`);
    const { extension } = BUILTIN_VALUES[name];
    if (extension) this.requireExtension(extension, namePos, `@builtin(${name})`);
    const stray = interpolate ?? blend;
    if (stray) this.fail(stray.pos, `@${stray.name} needs @location`);
    if (invariant && name !== 'position') this.fail(invariant.pos, '@invariant needs @builtin(position)');
    return { builtin: name, pos, invariant: Boolean(invariant) };
  }

  interpolation(io, { args: [kind, sampling], pos }) {
    if (!Object.hasOwn(INTERPOLATION_SAMPLING, kind.name))
      this.fail(kind.pos, `unknown interpolation type '${kind.name}'`);
    const allowed = INTERPOLATION_SAMPLING[kind.name];
    if (sampling && !allowed.includes(sampling.name)) {
      this.fail(sampling.pos, `interpolation sampling of '${kind.name}' must be one of ${allowed.join(', ')}`);
    }
    io.interpolation = kind.name;
    io.sampling = sampling?.name ?? allowed[0];
    io.interpolatePos = pos;
  }

  /** Locations inside one structure must be distinct, or exactly one dual-source pair. */
  checkMemberLocations(members) {
    const located = members.filter(member => member.io?.location !== undefined);
    const blended = located.filter(member => member.io.blendSrc !== null);
    if (blended.length) {
      const pair =
        located.length === 2 &&
        located.every(member => member.io.location === 0 && member.io.blendSrc !== null) &&
        located[0].io.blendSrc !== located[1].io.blendSrc &&
        located[0].type === located[1].type;
      if (!pair)
        this.fail(
          blended[0].pos,
          'dual source blending needs two members of one type, @location(0) @blend_src(0) and @location(0) @blend_src(1)'
        );
      return;
    }
    const seen = new Set();
    for (const { io, pos } of located) {
      if (seen.has(io.location)) this.fail(pos, `location ${io.location} is used twice in this structure`);
      seen.add(io.location);
    }
  }

  // === Entry points ===
  functionAttributes(declaration) {
    const { syntax } = declaration;
    const list = syntax.attributes.filter(attribute => attribute.name !== 'diagnostic');
    const found = this.attributes(list, [...STAGES, 'workgroup_size', 'subgroup_size', 'must_use'], 'a function');
    const stages = STAGES.filter(stage => found[stage]);
    if (stages.length > 1) this.fail(found[stages[1]].pos, 'a function can have only one shader stage');
    declaration.stage = stages[0] ?? null;
    declaration.mustUse = Boolean(found.must_use);
    if (found.must_use && !declaration.result)
      this.fail(found.must_use.pos, '@must_use needs a function that returns a value');
    const { workgroup_size: size, subgroup_size: subgroup } = found;
    for (const attribute of [size, subgroup]) {
      if (attribute && declaration.stage !== 'compute')
        this.fail(attribute.pos, `@${attribute.name} needs a compute entry point`);
    }
    if (declaration.stage === 'compute' && !size)
      this.fail(syntax.namePos, 'a compute entry point needs @workgroup_size');
    if (size) declaration.workgroupSize = this.workgroupSize(size);
    if (subgroup) {
      this.requireExtension('subgroup_size_control', subgroup.pos, '@subgroup_size');
      [declaration.subgroupSize] = this.sizeArguments(subgroup);
      const { stage, value, pos } = declaration.subgroupSize;
      if (stage === CONST && !isPowerOfTwo(value)) this.fail(pos, '@subgroup_size must be a power of two');
    }
  }
  sizeArguments({ name, args }) {
    const values = args.map(arg => this.value(arg));
    for (const { stage, type, value, pos } of values) {
      if (stage > OVERRIDE) this.fail(pos, `@${name} needs const-expressions or override-expressions`);
      if (type !== I32 && type !== U32 && type !== ABSTRACT_INT)
        this.fail(pos, `@${name} needs i32 or u32, not ${type.name}`);
      if (stage === CONST && value <= 0) this.fail(pos, `@${name} must be positive`);
    }
    const typed = values.find(value => value.type !== ABSTRACT_INT)?.type ?? I32;
    return values.map(value => this.convert(value, typed, `mix in @${name}`));
  }
  workgroupSize(attribute) { return this.sizeArguments(attribute); }

  /** Flatten the parameters or result of an entry point into interface items. */
  stageItems(declaration, direction) {
    const { stage, params, result, resultIO, syntax } = declaration;
    const items = [];
    const add = (io, type, pos, path) => {
      if (!io) this.fail(pos, 'every entry point input and output needs @builtin or @location');
      items.push({ ...io, type, pos, ...path });
    };
    const sources =
      direction === 'input' ? params : result ? [{ type: result, io: resultIO, pos: syntax.result.pos }] : [];
    sources.forEach(({ type, io, pos }, param) => {
      if (type.kind !== 'struct') return add(io, type, pos, { param, member: null });
      if (io) this.fail(pos, 'IO attributes cannot be applied to a structure');
      return type.members.forEach(member =>
        add(member.io, member.type, member.pos ?? pos, { param, member: member.index })
      );
    });
    const seen = new Set();
    for (const item of items) this.checkItem(item, stage, direction, seen);
    return items;
  }

  checkItem(item, stage, direction, seen) {
    const { type, pos } = item;
    if (item.builtin) {
      const known = BUILTIN_VALUES[item.builtin];
      if (!known[direction]?.includes(stage))
        this.fail(pos, `@builtin(${item.builtin}) is not a ${stage} ${direction}`);
      if (known.type ? type !== known.type : !this.isClipDistances(type)) {
        this.fail(
          pos,
          `@builtin(${item.builtin}) has type ${known.type?.name ?? 'array<f32, N>, N up to 8'}, not ${
            type.name
          }`
        );
      }
    } else {
      if (stage === 'compute') this.fail(pos, 'a compute entry point has no @location inputs or outputs');
      const varying = (stage === 'vertex') === (direction === 'output');
      if (item.blendSrc !== null && (stage !== 'fragment' || varying))
        this.fail(pos, '@blend_src is only for fragment outputs');
      if (varying) {
        if (type.integer && item.interpolation !== 'flat')
          this.fail(pos, 'integer values between stages need @interpolate(flat)');
        item.interpolation ??= 'perspective';
        item.sampling ??= 'center';
      } else item.interpolation = item.sampling = null;
    }
    const key = item.builtin ?? `location ${item.location}${item.blendSrc === 1 ? ' blend_src 1' : ''}`;
    if (seen.has(key)) this.fail(pos, `${key} is used twice`);
    seen.add(key);
  }
  isClipDistances(type) {
    return (
      type.kind === 'array' &&
      type.count !== null &&
      type.count <= MAX_CLIP_DISTANCES &&
      type === arrayOf(F32, type.count)
    );
  }

  checkEntryPoint(declaration) {
    const { stage, name, syntax } = declaration;
    if (stage === 'compute' && declaration.result)
      this.fail(syntax.result.pos, 'a compute entry point cannot return a value');
    declaration.inputs = this.stageItems(declaration, 'input');
    declaration.outputs = this.stageItems(declaration, 'output');
    if (stage === 'vertex' && !declaration.outputs.some(item => item.builtin === 'position')) {
      this.fail(syntax.namePos, `vertex entry point '${name}' must return @builtin(position)`);
    }
    this.checkReachable(declaration);
  }

  /** Everything the entry point mentions, directly or through what it calls, must fit its stage. */
  checkReachable(declaration) {
    const { stage } = declaration;
    const reached = new Set([declaration]);
    const slots = new Map();
    let immediate = null;
    for (const item of reached) { // Grows while it is walked.
      for (const used of item.uses) reached.add(used);
      if (item.kind === 'fn') {
        for (const { stages, what, pos } of item.requirements) {
          if (!stages.includes(stage))
            this.fail(pos, `${what} cannot be used by ${stage} entry point '${declaration.name}'`);
        }
      }
      if (item.kind !== 'var') continue;
      const { space, access, type, pos } = item;
      const mutable =
        (space === 'storage' && access !== 'read') ||
        (type.kind === 'texture' && type.access && type.access !== 'read');
      if (stage === 'vertex' && mutable)
        this.fail(pos, `writable '${item.name}' cannot be used by vertex entry point '${declaration.name}'`);
      if (stage !== 'compute' && space === 'workgroup')
        this.fail(
          pos,
          `workgroup variable '${item.name}' is used by ${stage} entry point '${declaration.name}'`
        );
      if (space === 'immediate') {
        if (immediate) this.fail(pos, `entry point '${declaration.name}' uses more than one immediate variable`);
        immediate = item;
      }
      if (item.group === undefined) continue;
      const slot = `${item.group}/${item.binding}`;
      if (slots.has(slot)) {
        this.fail(
          pos,
          `'${item.name}' and '${slots.get(slot).name}' share @group(${item.group}) @binding(${
            item.binding
          }) in entry point '${declaration.name}'`
        );
      }
      slots.set(slot, item);
    }
    declaration.reached = reached;
  }
}

export { IO_ATTRIBUTES, InterfaceChecker, isPowerOfTwo };
