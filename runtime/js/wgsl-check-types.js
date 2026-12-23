// Scopes, name resolution and type expressions. The checker is one object built in layers:
// types here, then expressions, statements and module declarations, each in its own file.
import { WGSLError } from './wgsl-error.js';
import { CONST, OVERRIDE } from './wgsl-fold.js';
import {
  ACCESS_MODES, ADDRESS_SPACES, ENABLES, GENERATORS, LANGUAGE_FEATURES, PLAIN_TEXTURES, TEXEL_FORMATS, TYPES,
} from './wgsl-names.js';
import {
  ABSTRACT_INT, F16, F32, I32, MAX_NESTING, U32, arrayOf, atomicOf, elementOf, matrixOf, pointerTo, textureOf, vectorOf,
} from './wgsl-type-system.js';

const UNRESOLVED = 0, RESOLVING = 1, RESOLVED = 2;
const DEFAULT_ACCESS = Object.freeze({ function: 'read_write', private: 'read_write', workgroup: 'read_write',
  uniform: 'read', storage: 'read', immediate: 'read' });
const LANGUAGE_FEATURE_SET = new Set(LANGUAGE_FEATURES);

class TypeChecker {
  constructor(source, features, builtins) {
    this.source = source;
    this.features = features; // Set of WebGPU feature names, or null to allow all of them.
    this.builtins = builtins;
    this.enabled = new Set();
    this.messages = [];
    this.globals = new Map();
    this.scope = null; // Innermost function scope: { names, parent }.
    this.owner = null; // Declaration whose `uses` collects the module-scope names it mentions.
    this.unevaluated = 0; // Inside an operand that a short circuit skips.
    this.filters = null; // Innermost diagnostic filter: { rule, severity, parent }.
    this.uniformScopes = new Set(); // The UNIFORMITY_SCOPEs that some call depends on.
    this.sizedArrays = new Map(); // override declaration -> element type -> array type
  }

  // Declarations are functions of this arrow so that evaluation can pass it around.
  fail = (pos, message, code) => { throw new WGSLError(this.source, pos, message, code); };

  // === Scopes ===
  enterScope() { this.scope = { names: null, parent: this.scope }; }
  leaveScope() { this.scope = this.scope.parent; }
  declare(declaration, pos) {
    const names = this.scope.names ??= new Map();
    if (names.has(declaration.name)) this.fail(pos, `'${declaration.name}' is already declared in this scope`);
    names.set(declaration.name, declaration);
    return declaration;
  }

  /** The declaration a name refers to, or null for a predeclared or unknown name. */
  resolve(name, pos) {
    for (let scope = this.scope; scope; scope = scope.parent) {
      const local = scope.names?.get(name);
      if (local) return local;
    }
    const declaration = this.globals.get(name);
    if (!declaration) return null;
    if (declaration.state !== RESOLVED) this.resolveGlobal(declaration, pos);
    this.owner?.uses.add(declaration);
    return declaration;
  }

  /** Check a module-scope declaration outside the function that mentions it. */
  resolveGlobal(declaration, pos) {
    if (declaration.state === RESOLVING) this.fail(pos, `'${declaration.name}' depends on itself`);
    const { scope, owner, unevaluated, filters } = this;
    this.scope = null;
    this.owner = declaration;
    this.unevaluated = 0;
    this.filters = null;
    declaration.state = RESOLVING;
    this.define(declaration);
    declaration.state = RESOLVED;
    Object.assign(this, { scope, owner, unevaluated, filters });
  }

  requireExtension(name, pos, what) {
    if (!this.enabled.has(name)) this.fail(pos, `${what} needs 'enable ${name};'`);
  }

  // === Type expressions ===
  type(node) {
    const type = this.typeOrNull(node);
    if (type) return type;
    return this.fail(node.pos, `'${node.name}' is not a type`);
  }

  /** The type a name denotes, or null when it denotes something else or is a bare type generator. */
  typeOrNull(node) {
    const { name, template, pos } = node;
    const declaration = this.resolve(name, pos);
    if (declaration) {
      if (declaration.kind !== 'alias' && declaration.kind !== 'struct') return null;
      if (template) this.fail(pos, `'${name}' does not take a template list`);
      return declaration.type;
    }
    const plain = TYPES.get(name) ?? (PLAIN_TEXTURES.has(name) ? textureOf(PLAIN_TEXTURES.get(name)) : null);
    if (plain) {
      if (template) this.fail(pos, `'${name}' does not take a template list`);
      if (plain.size && elementOf(plain) === F16) this.requireExtension('f16', pos, `'${name}'`);
      return plain;
    }
    const generator = GENERATORS.get(name);
    return generator && template ? this.generate(generator, node) : null;
  }

  isTypeName(node) {
    const declaration = this.resolve(node.name, node.pos);
    if (declaration) return declaration.kind === 'alias' || declaration.kind === 'struct';
    return TYPES.has(node.name) || PLAIN_TEXTURES.has(node.name) || GENERATORS.has(node.name);
  }

  templateType(node) {
    if (node.kind !== 'name') this.fail(node.pos, 'expected a type');
    return this.type(node);
  }

  /** A predeclared word such as an address space. A user declaration of the same name hides it. */
  enumerant(node, known, what) {
    if (node.kind !== 'name' || node.template || !known.has(node.name) || this.resolve(node.name, node.pos)) {
      this.fail(node.pos, `expected ${what}`);
    }
    return node.name;
  }

  templateCount(node, minimum, maximum = minimum) {
    const { length } = node.template;
    if (length < minimum || length > maximum) {
      this.fail(
        node.pos,
        `'${node.name}' takes ${
          minimum === maximum ? minimum : `${minimum} or ${maximum}`
        } template arguments`
      );
    }
  }

  generate(generator, node) {
    const { template, pos, name } = node;
    switch (generator.kind) {
      case 'vector': {
        this.templateCount(node, 1);
        const element = this.templateType(template[0]);
        if (element.kind !== 'scalar') this.fail(template[0].pos, 'vector components must be scalars');
        return vectorOf(element, generator.width);
      }
      case 'matrix': {
        this.templateCount(node, 1);
        const element = this.templateType(template[0]);
        if (element !== F32 && element !== F16) this.fail(template[0].pos, 'matrix elements must be f32 or f16');
        return matrixOf(element, generator.columns, generator.rows);
      }
      case 'atomic': {
        this.templateCount(node, 1);
        const element = this.templateType(template[0]);
        if (element !== I32 && element !== U32) this.fail(template[0].pos, 'atomics hold i32 or u32');
        return atomicOf(element);
      }
      case 'array': return this.arrayType(node);
      case 'ptr': return this.pointerType(node);
      default:
    }
    if (generator.shape === 'storage') {
      this.templateCount(node, 2);
      const format = this.enumerant(template[0], TEXEL_FORMATS, 'a texel format');
      return textureOf({ ...generator, format, access: this.enumerant(template[1], ACCESS_MODES, 'an access mode') });
    }
    this.templateCount(node, 1);
    const sampled = this.templateType(template[0]);
    if (sampled !== F32 && sampled !== I32 && sampled !== U32) this.fail(pos, `${name} holds f32, i32 or u32`);
    return textureOf({ ...generator, sampled });
  }

  pointerType(node) {
    this.templateCount(node, 2, 3);
    const [spaceNode, storeNode, accessNode] = node.template;
    const space = this.enumerant(spaceNode, ADDRESS_SPACES, 'an address space');
    const store = this.templateType(storeNode);
    if (!store.plain || store.abstract) this.fail(storeNode.pos, `a pointer cannot refer to ${store.name}`);
    if (accessNode && space !== 'storage') this.fail(accessNode.pos, `address space '${space}' takes no access mode`);
    const access = accessNode ? this.enumerant(accessNode, ACCESS_MODES, 'an access mode') : DEFAULT_ACCESS[space];
    this.checkStore(space, store, access, storeNode.pos);
    return pointerTo(space, store, access);
  }

  /** Whether a type may be stored in an address space. */
  checkStore(space, store, access, pos) {
    const reject = why => this.fail(pos, `${store.name} cannot be stored in address space '${space}': ${why}`);
    if (!store.plain || store.abstract) reject('it is not a storable plain type');
    switch (space) {
      case 'function': case 'private':
        if (!store.constructible) reject('it is not constructible');
        break;
      case 'workgroup':
        if (!store.fixed) reject('its size is not fixed');
        break;
      case 'uniform': case 'immediate':
        if (!store.constructible || !store.hostShareable) reject('it is not constructible and host-shareable');
        if (space === 'immediate' && containsArray(store)) reject('it contains an array');
        break;
      default:
        if (access === 'write') reject('write-only access is not allowed');
        if (!store.hostShareable) reject('it is not host-shareable');
        if (store.hasAtomic && access !== 'read_write') reject('atomics need read_write access');
    }
  }

  arrayType(node) {
    this.templateCount(node, 1, 2);
    const [elementNode, countNode] = node.template;
    const element = this.templateType(elementNode);
    if (!element.plain || element.abstract || !element.creationFixed) {
      this.fail(elementNode.pos, `${element.name} cannot be an array element`);
    }
    if (element.depth >= MAX_NESTING) this.fail(node.pos, 'types are nested too deeply');
    const count = countNode ? this.elementCount(countNode) : null;
    // Two override-sized arrays are the same type only when both name the same override.
    if (!count?.declaration) return arrayOf(element, count);
    const { sizedArrays } = this;
    if (!sizedArrays.has(count.declaration)) sizedArrays.set(count.declaration, new Map());
    const known = sizedArrays.get(count.declaration);
    if (!known.has(element)) known.set(element, arrayOf(element, count));
    return known.get(element);
  }

  /** A positive count, or an override expression that is evaluated at pipeline creation. */
  elementCount(node) {
    const { unevaluated } = this;
    this.unevaluated = 0; // A type is always needed, even in a skipped operand.
    const count = this.value(node);
    this.unevaluated = unevaluated;
    if (count.stage > OVERRIDE)
      this.fail(node.pos, 'an array size must be a const-expression or an override-expression');
    if (count.type !== I32 && count.type !== U32 && count.type !== ABSTRACT_INT) {
      this.fail(node.pos, `an array size must be i32 or u32, not ${count.type.name}`);
    }
    if (count.stage === CONST) {
      const size = Number(count.value);
      if (size < 1) this.fail(node.pos, 'an array size must be greater than zero');
      if (size > 0x7fffffff) this.fail(node.pos, 'the array is too large');
      return size;
    }
    const declaration = node.kind === 'name' && count.kind === 'override' ? count.declaration : null;
    return { declaration, name: declaration?.name ?? '<override expression>', expression: count, pos: node.pos };
  }
}

function containsArray(type) {
  return type.kind === 'array' || (type.kind === 'struct' && type.members.some(member => containsArray(member.type)));
}

export { DEFAULT_ACCESS, ENABLES, LANGUAGE_FEATURE_SET, RESOLVED, TypeChecker, UNRESOLVED };
