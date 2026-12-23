// Module-scope checking: directives, declarations in any order, and the call graph.
// checkWGSL(source, features) returns the typed module that reflection and code generation read.
import { checkAliases } from './wgsl-alias.js';
import { BUILTINS } from './wgsl-builtins.js';
import { InterfaceChecker, IO_ATTRIBUTES, isPowerOfTwo } from './wgsl-check-interface.js';
import { DEFAULT_ACCESS, ENABLES, LANGUAGE_FEATURE_SET, RESOLVED, UNRESOLVED } from './wgsl-check-types.js';
import { UNSUPPORTED } from './wgsl-error.js';
import { OVERRIDE } from './wgsl-fold.js';
import { checkUniformity } from './wgsl-uniformity.js';
import { ACCESS_MODES, ADDRESS_SPACES } from './wgsl-names.js';
import { parseWGSL } from './wgsl-syntax.js';
import { MAX_NESTING, isScalar, structureOf } from './wgsl-type-system.js';

const MAX_MEMBERS = 1023;
const MAX_PARAMETERS = 255;
const MAX_OVERRIDE_ID = 65535;
const RESOURCE_SPACES = new Set(['uniform', 'storage', 'handle']);

class ModuleChecker extends InterfaceChecker {
  module() {
    const { directives, declarations } = parseWGSL(this.source);
    this.globalFilters = new Map();
    for (const directive of directives) this.directive(directive);
    const assertions = [];
    for (const syntax of declarations) {
      if (syntax.kind === 'const_assert') { assertions.push(syntax); continue; }
      const { kind, name, namePos } = syntax;
      if (this.globals.has(name)) this.fail(namePos, `'${name}' is already declared`);
      this.globals.set(name, { kind, name, pos: namePos, syntax, state: UNRESOLVED, uses: new Set() });
    }
    const list = [...this.globals.values()];
    for (const declaration of list)
      if (declaration.state !== RESOLVED) this.resolveGlobal(declaration, declaration.pos);
    for (const assertion of assertions) this.constAssert(assertion);
    this.checkOverrideIds(list);
    const functions = list.filter(declaration => declaration.kind === 'fn');
    for (const declaration of functions) this.functionBody(declaration);
    const ordered = this.callOrder(functions);
    for (const declaration of ordered) checkAliases(this, declaration);
    checkUniformity(this, ordered, this.uniformScopes);
    const entryPoints = functions.filter(declaration => declaration.stage);
    for (const declaration of entryPoints) this.checkEntryPoint(declaration);
    return { source: this.source, messages: this.messages, entryPoints, functions: ordered,
      overrides: list.filter(declaration => declaration.kind === 'override') };
  }

  // === Directives ===
  directive(directive) {
    const { kind } = directive;
    if (kind === 'diagnostic') {
      this.checkControl(directive);
      const { rule, severity } = directive;
      const known = this.globalFilters.get(rule);
      if (known && known !== severity)
        this.fail(directive.pos, `diagnostic rule '${rule}' has two different severities`);
      this.globalFilters.set(rule, severity);
      return;
    }
    for (const { name, pos } of directive.names) {
      if (kind === 'requires') {
        if (!LANGUAGE_FEATURE_SET.has(name)) this.fail(pos, `language feature '${name}' is not supported`, UNSUPPORTED);
        continue;
      }
      if (!Object.hasOwn(ENABLES, name)) this.fail(pos, `unknown extension '${name}'`);
      if (this.features && !this.features.has(ENABLES[name])) {
        this.fail(pos, `extension '${name}' needs the device feature '${ENABLES[name]}'`);
      }
      this.enabled.add(name);
      if (name === 'subgroup_size_control') this.enabled.add('subgroups');
    }
  }

  // === Declarations ===
  define(declaration) {
    const { syntax } = declaration;
    switch (declaration.kind) {
      case 'alias':
        this.attributes(syntax.attributes, [], 'an alias');
        declaration.type = this.type(syntax.type);
        break;
      case 'struct': return this.defineStructure(declaration);
      case 'const':
        this.attributes(syntax.attributes, [], 'a const-declaration');
        ({ type: declaration.type, value: declaration.value } = this.constInitializer(syntax));
        break;
      case 'override': return this.defineOverride(declaration);
      case 'var': return this.defineVariable(declaration);
      default: return this.defineFunction(declaration);
    }
    return undefined;
  }

  defineStructure(declaration) {
    const { syntax, name } = declaration;
    this.attributes(syntax.attributes, [], 'a structure');
    if (syntax.members.length > MAX_MEMBERS) this.fail(syntax.namePos, `'${name}' has too many members`);
    const names = new Set();
    const last = syntax.members.length - 1;
    const members = syntax.members.map((member, i) => {
      if (names.has(member.name)) this.fail(member.pos, `'${name}' already has a member '${member.name}'`);
      names.add(member.name);
      const type = this.type(member.type);
      if (!type.plain || (!type.creationFixed && !(type.kind === 'array' && type.runtime && i === last))) {
        this.fail(member.type.pos, `${type.name} cannot be the type of member '${member.name}'`);
      }
      if (type.depth >= MAX_NESTING) this.fail(member.pos, 'types are nested too deeply');
      return this.structureMember(member, type);
    });
    this.checkMemberLocations(members);
    declaration.type = structureOf(name, members);
  }

  // Attributes of one structure member, with the layout they ask for.
  structureMember(syntax, type) {
    const { name, pos } = syntax;
    const found = this.attributes(syntax.attributes, ['align', 'size', ...IO_ATTRIBUTES], 'a structure member');
    const member = { name, pos, type, io: this.ioAttributes(found, type, pos) };
    if (found.align) {
      const align = this.nonNegative(found.align);
      if (align < 1 || !isPowerOfTwo(align)) this.fail(found.align.pos, '@align must be a power of two');
      if (align % type.align)
        this.fail(
          found.align.pos,
          `@align must be a multiple of ${type.align}, the alignment of ${type.name}`
        );
      member.align = align;
    }
    if (found.size) {
      if (!type.creationFixed) this.fail(found.size.pos, '@size needs a member of fixed size');
      member.size = this.nonNegative(found.size);
      if (member.size < type.size || member.size === 0)
        this.fail(found.size.pos, `@size must be at least ${type.size}, the size of ${type.name}`);
    }
    return member;
  }

  defineOverride(declaration) {
    const { syntax, name } = declaration;
    const found = this.attributes(syntax.attributes, ['id'], 'an override');
    declaration.id = null;
    if (found.id) {
      declaration.id = this.nonNegative(found.id);
      if (declaration.id > MAX_OVERRIDE_ID) this.fail(found.id.pos, `@id must not exceed ${MAX_OVERRIDE_ID}`);
    }
    let init = syntax.value && this.value(syntax.value);
    if (init && init.stage > OVERRIDE)
      this.fail(syntax.value.pos, `the initializer of '${name}' must be an override-expression`);
    const type = this.declaredType(syntax, init);
    if (!isScalar(type)) this.fail(syntax.namePos, `an override must be a scalar, not ${type.name}`);
    if (init) init = this.convert(init, type, 'use');
    Object.assign(declaration, { type, init });
  }
  checkOverrideIds(list) {
    const seen = new Set();
    for (const { kind, id, pos } of list) {
      if (kind !== 'override' || id === null) continue;
      if (seen.has(id)) this.fail(pos, `@id(${id}) is used twice`);
      seen.add(id);
    }
  }

  defineVariable(declaration) {
    const { syntax, name } = declaration;
    const { template, namePos } = syntax;
    const found = this.attributes(syntax.attributes, ['group', 'binding'], 'a variable');
    let space = 'handle', access = 'read';
    if (template) {
      if (template.length > 2) this.fail(template[2].pos, "'var' takes an address space and an access mode");
      space = this.enumerant(template[0], ADDRESS_SPACES, 'an address space');
      if (space === 'function')
        this.fail(template[0].pos, "address space 'function' is only for variables in a function");
      if (template[1] && space !== 'storage')
        this.fail(template[1].pos, `address space '${space}' takes no access mode`);
      access = template[1] ? this.enumerant(template[1], ACCESS_MODES, 'an access mode') : DEFAULT_ACCESS[space];
    }
    if (syntax.value && space !== 'private') {
      const where = space === 'handle' ? 'a variable without an address space' : `address space '${space}'`;
      this.fail(syntax.value.pos, `${where} cannot have an initializer`);
    }
    let init = syntax.value && this.value(syntax.value);
    if (init && init.stage > OVERRIDE)
      this.fail(syntax.value.pos, `the initializer of '${name}' must be an override-expression`);
    const type = this.declaredType(syntax, init);
    if (space !== 'handle') this.checkStore(space, type, access, syntax.type?.pos ?? namePos);
    else if (type.kind !== 'texture' && type.kind !== 'sampler') {
      this.fail(namePos, `'${name}' has type ${type.name} and needs an address space, such as var<private>`);
    }
    if (init) init = this.convert(init, type, 'store');
    Object.assign(declaration, { space, access, type, init });
    if (RESOURCE_SPACES.has(space)) {
      if (!found.group || !found.binding) this.fail(namePos, `resource '${name}' needs @group and @binding`);
      declaration.group = this.nonNegative(found.group);
      declaration.binding = this.nonNegative(found.binding);
    } else if (found.group ?? found.binding)
      this.fail((found.group ?? found.binding).pos, 'only resources have @group and @binding');
  }

  defineFunction(declaration) {
    const { syntax } = declaration;
    Object.assign(declaration, {
      calls: [],
      requirements: [],
      textureCalls: [],
      discards: false,
      resultIO: null,
      result: null,
    });
    if (syntax.params.length > MAX_PARAMETERS) this.fail(syntax.namePos, 'the function has too many parameters');
    const isEntry = syntax.attributes.some(
      ({ name }) => name === 'vertex' || name === 'fragment' || name === 'compute'
    );
    const io = (attributes, type, pos, where) => {
      const found = this.attributes(attributes, IO_ATTRIBUTES, where);
      if (!isEntry && attributes.length) this.fail(attributes[0].pos, 'only entry points have IO attributes');
      if (found.blend_src) this.fail(found.blend_src.pos, '@blend_src is only for structure members');
      return this.ioAttributes(found, type, pos);
    };
    declaration.params = syntax.params.map((param, index) => {
      const type = this.type(param.type);
      const allowed =
        type.constructible ||
        (!isEntry && (type.kind === 'pointer' || type.kind === 'texture' || type.kind === 'sampler'));
      if (!allowed) this.fail(param.type.pos, `${type.name} cannot be a parameter type`);
      return { kind: 'param', name: param.name, pos: param.pos, type, index, order: -1, function: declaration,
        io: io(param.attributes, type, param.pos, 'a parameter') };
    });
    if (syntax.result) {
      const type = this.type(syntax.result.type);
      if (!type.constructible) this.fail(syntax.result.pos, `${type.name} cannot be a return type`);
      declaration.result = type;
      declaration.resultIO = io(syntax.result.attributes, type, syntax.result.pos, 'a return type');
    }
    this.functionAttributes(declaration);
  }

  // === Call graph ===
  /** Functions with callees before callers. Recursion is an error. */
  callOrder(functions) {
    const ordered = [];
    const state = new Map(); // 1 while on the path, 2 when done.
    for (const root of functions) {
      if (state.has(root)) continue;
      state.set(root, 1);
      const path = [{ declaration: root, next: 0 }];
      while (path.length) {
        const top = path[path.length - 1];
        const call = top.declaration.calls[top.next++];
        if (!call) {
          state.set(top.declaration, 2);
          ordered.push(top.declaration);
          path.pop();
        } else if (state.get(call.target) === 1) this.fail(call.pos, `'${call.target.name}' calls itself`);
        else if (!state.has(call.target)) {
          state.set(call.target, 1);
          path.push({ declaration: call.target, next: 0 });
        }
      }
    }
    return ordered;
  }
}

/** Parse and check WGSL. Throws WGSLError at the first problem. `builtins` is only for the compiler's own code. */
function checkWGSL(source, features = null, builtins = BUILTINS) {
  return new ModuleChecker(source, features, builtins).module();
}

export { checkWGSL };
