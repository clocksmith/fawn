// MSL and HLSL share scalar expression syntax. Storage and bit casts use target intrinsics.
import { textTypes, vectorTypes } from './wgsl-types.js';
export { textTypes } from './wgsl-types.js';

function scalarLiteral(node) {
  if (node.type === 'f32') {
    const number = Object.is(node.value, -0) ? '-0' : String(node.value);
    return /[.eE]/.test(number) ? number + 'f' : number + '.0f';
  }
  if (node.type === 'u32') return node.value + 'u';
  if (node.type === 'i32' && node.value === -2147483648n) return '(-2147483647 - 1)';
  return String(node.value);
}

function emitStatements(body, target, helpers) {

  function integerDivision(type, operator, left, right) {
    const name = `doe_${operator === '/' ? 'div' : 'rem'}_${type}`;
    if (!helpers.has(name)) {
      const t = textTypes[type];
      const invalid = type === 'u32' ? 'b == 0u' :
        'b == 0 || (a == (-2147483647 - 1) && b == -1)';
      // A divisor of one gives WGSL's exceptional quotient (a) and remainder (zero).
      // Use a signed quotient for remainder so negative operands also work in HLSL.
      const calculation = operator === '/' ? 'a / d' :
        type === 'u32' ? 'a % d' : 'a - (a / d) * d';
      helpers.set(name, [
        `${t} ${name}(${t} a, ${t} b) {`,
        `  ${t} d = (${invalid}) ? ${type === 'u32' ? '1u' : '1'} : b;`,
        `  return ${calculation};`,
        '}',
      ]);
    }
    return `${name}(${left}, ${right})`;
  }

  function cast(from, to, value) {
    if (from === 'f32' && (to === 'u32' || to === 'i32')) {
      const [low, high] = to === 'u32' ? ['0.0f', '4294967040.0f'] : ['-2147483648.0f', '2147483520.0f'];
      return `${textTypes[to]}(clamp(${value}, ${low}, ${high}))`;
    }
    if (to === 'i32' && from === 'u32') return target.asInt(value);
    if (to === 'u32' && from === 'i32') return target.asUint(value);
    return `${textTypes[to]}(${value})`;
  }

  function expression(node) {
    switch (node.kind) {
      case 'literal':
        return scalarLiteral(node);
      case 'global-variable':
        return node.id;
      case 'barrier':
        return target.workgroupBarrier;
      case 'parameter':
        return 'p' + node.id;
      case 'function-call':
        return `${node.id}(${[...node.args.map(expression), ...(target.extraArgs ?? [])].join(', ')})`;
      case 'builtin':
        return `doe_${node.builtin}`;
      case 'array': {
        const { type, element, count } = node.array;
        const construct = node.values.length > 0;
        const name = (construct ? 'make_' : 'zero_') + type;
        if (!helpers.has(name)) {
          const parameters = construct ? Array.from({ length: count }, (_, i) => `${textTypes[element] ?? element} p${i}`) : [];
          const initializer = construct ? Array.from({ length: count }, (_, i) => 'p' + i).join(', ') : '';
          helpers.set(name, [`${type} ${name}(${parameters.join(', ')}) {`,
            `  ${type} value = { { ${initializer} } };`, '  return value;', '}']);
        }
        return `${name}(${node.values.map(expression).join(', ')})`;
      }
      case 'vector-index':
        return `(${expression(node.base)})[min(uint(${expression(node.index)}), ${node.width - 1}u)]`;
      case 'array-index': {
        const { type, element, count } = node.array;
        const name = 'load_' + type;
        if (!helpers.has(name)) {
          helpers.set(name, [`${textTypes[element] ?? element} ${name}(${type} value, uint index) {`,
            `  return value.elements[min(index, ${count - 1}u)];`, '}']);
        }
        return `${name}(${expression(node.base)}, uint(${expression(node.index)}))`;
      }
      case 'structure':
        return `make_${node.type}(${node.values.map(expression).join(', ')})`;
      case 'member':
        return `(${expression(node.base)}).f${node.index}`;
      case 'local':
        return 'v' + node.id;
      case 'field':
        return `(${expression(node.base)}).${node.indices.map(i => 'xyzw'[i]).join('')}`;
      case 'vector': {
        const type = textTypes[node.type];
        if (!node.splat) return `${type}(${node.values.map(expression).join(', ')})`;
        // DXC requires all vector constructor lanes. Evaluate the WGSL operand once.
        const name = `doe_splat_${type}`;
        if (!helpers.has(name)) {
          const { width, element } = vectorTypes.get(node.type);
          const components = Array(width).fill('value').join(', ');
          helpers.set(name, [`${type} ${name}(${textTypes[element]} value) { return ${type}(${components}); }`]);
        }
        return `${name}(${expression(node.values[0])})`;
      }
      case 'length':
        return target.length(node.binding);
      case 'index': {
        const value = target.load(node.binding, `uint(${expression(node.index)})`);
        return node.type === node.binding.type ? value : target.bitcast(node.type, value);
      }
      case 'call':
        return `${node.name}(${node.args.map(expression).join(', ')})`;
      case 'cast':
        return cast(node.value.type, node.type, expression(node.value));
      case 'vector-cast': {
        const from = vectorTypes.get(node.value.type), to = vectorTypes.get(node.type);
        const name = 'doe_convert_' + textTypes[node.value.type] + '_' + textTypes[node.type];
        if (!helpers.has(name)) {
          const lanes = Array.from({ length: to.width }, (_, i) => cast(from.element, to.element, 'v.' + 'xyzw'[i]));
          helpers.set(name, [`${textTypes[node.type]} ${name}(${textTypes[node.value.type]} v) {`,
            `  return ${textTypes[node.type]}(${lanes.join(', ')});`, '}']);
        }
        return `${name}(${expression(node.value)})`;
      }
      case 'unary': {
        const value = expression(node.value);
        if (node.op === '-' && node.type === 'i32') return target.asInt(`0u - ${target.asUint(value)}`);
        return `(${node.op}(${value}))`;
      }
      case 'binary': {
        const left = expression(node.left);
        const right = expression(node.right);
        if (node.type === 'bool' && ['&', '|'].includes(node.op))
          return `bool(uint(${left}) ${node.op} uint(${right}))`;
        if (['u32', 'i32'].includes(node.type) && ['/', '%'].includes(node.op))
          return integerDivision(node.type, node.op, left, right);
        if (node.type === 'i32' && ['+', '-', '*'].includes(node.op)) {
          return target.asInt(`${target.asUint(left)} ${node.op} ${target.asUint(right)}`);
        }
        return `(${left} ${node.op} ${right})`;
      }
      default:
        throw new Error(`unhandled typed expression: ${node.kind}`);
    }
  }

  function lvalue(node) {
    if (node.kind === 'array-index')
      return `${lvalue(node.base)}.elements[min(uint(${expression(node.index)}), ${node.array.count - 1}u)]`;
    return expression(node);
  }
  function block(statements, indent) {
    const lines = [];
    for (const node of statements) {
      switch (node.kind) {
        case 'alias':
          break;
        case 'call-statement':
          lines.push(indent + expression(node.value) + ';');
          break;
        case 'phony':
          lines.push(`${indent}(void)(${expression(node.value)});`);
          break;
        case 'declare': {
          const variable = node.variable;
          const qualifier = variable.mutable ? '' : 'const ';
          lines.push(
            `${indent}${qualifier}${textTypes[variable.type] ?? variable.type} v${variable.id} = ${expression(node.value)};`,
          );
          break;
        }
        case 'if': {
          lines.push(
            `${indent}if (${expression(node.condition)}) {`,
            ...block(node.yes, indent + '  '),
          );
          if (node.no) lines.push(`${indent}} else {`, ...block(node.no, indent + '  '));
          lines.push(indent + '}');
          break;
        }
        case 'while':
          lines.push(`${indent}while (${expression(node.condition)}) {`, ...block(node.body, indent + '  '), indent + '}');
          break;
        case 'break':
        case 'continue':
          lines.push(indent + node.kind + ';');
          break;
        case 'return':
          lines.push(indent + (node.value ? target.returnValue(expression(node.value)) : 'return;'));
          break;
        case 'assign': {
          const { target: output } = node;
          const value = expression(node.value);
          if (output.kind === 'array-index') {
            lines.push(`${indent}${lvalue(output)} = ${value};`);
            break;
          }
          const statement =
            output.kind === 'index'
              ? target.store(output.binding, `uint(${expression(output.index)})`,
                output.type === output.binding.type ? value : target.bitcast(output.binding.type, value))
              : `${expression(output)} = ${value};`;
          lines.push(indent + statement);
          break;
        }
        default:
          throw new Error(`unhandled typed statement: ${node.kind}`);
      }
    }
    return lines;
  }
  return block(body, '  ');
}

export function emitProgram(ir, target) {
  const builtins = new Map();
  const functions = [];
  for (const fn of ir.functions.values()) {
    const parameters = fn.params.map(p => `${textTypes[p.type] ?? p.type} p${p.id}`);
    parameters.push(...(target.extraParams ?? []));
    functions.push(`${textTypes[fn.resultType] ?? fn.resultType ?? 'void'} ${fn.id}(${parameters.join(', ')}) {`,
      ...emitStatements(fn.body, { ...target, returnValue: value => `return ${value};` }, builtins), '}');
  }
  const variables = [...ir.variables.values()];
  const assign = variable => ({ kind: 'assign', target: variable, value: variable.initializer });
  const shared = variables.filter(v => v.space === 'workgroup');
  const initialize = emitStatements(variables.filter(v => v.space === 'private').map(assign), target, builtins);
  if (shared.length) {
    initialize.push('  if (doe_local_invocation_index == 0u) {',
      ...emitStatements(shared.map(assign), target, builtins).map(line => '  ' + line),
      '  }', '  ' + target.workgroupBarrier + ';');
  }
  const statements = initialize.concat(emitStatements(ir.body, target, builtins));
  return { statements, helpers: [...builtins.values()].flat().concat(functions) };
}

// Stage interface attributes remain on wrapper structs. Local values share plain target types.
export function textStructures(ir) {
  const declarations = [];
  for (const { type, element, count } of ir.arrayTypes.values()) {
    declarations.push(`struct ${type} { ${textTypes[element] ?? element} elements[${count}]; };`);
  }
  for (const { id, fields } of ir.valueTypes.values()) {
    const names = fields.map((field, i) => `f${i}`);
    const parameters = fields.map(({ type }, i) => `${textTypes[type]} ${names[i]}`);
    declarations.push(`struct ${id} {`, ...parameters.map(p => `  ${p};`), '};',
      `${id} make_${id}(${parameters.join(', ')}) {`, `  ${id} result;`,
      ...names.map(name => `  result.${name} = ${name};`), '  return result;', '}');
  }
  return declarations;
}

export function stageOutput(ir, attribute) {
  if (!ir.output) return [];
  const members = ir.outputs.map((field, i) =>
    `  ${textTypes[field.type]} f${i} ${attribute(field)};`);
  const valueType = textTypes[ir.resultType] ?? ir.resultType;
  return ['struct DoeOutput {', ...members, '};',
    `DoeOutput doe_pack_output(${valueType} value) {`, '  DoeOutput result;',
    ...ir.outputs.map((_, i) => `  result.f${i} = ${ir.resultStructure ? `value.f${i}` : 'value'};`),
    '  return result;', '}'];
}
