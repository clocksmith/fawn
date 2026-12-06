// Development-only parsers. The JS provider has no dependency on either package.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const blink = path.resolve('browser/chromium/src/third_party');
const ts = require(
  process.env.LEDGER_TYPESCRIPT ?? `${blink}/node/node_modules/typescript/lib/typescript.js`,
);
if (ts.version !== '5.9.3') throw new Error('Use typescript@5.9.3 to refresh the package surface');

function idlEntries(parse, source) {
  const rows = new Set();
  for (const declaration of parse(source)) {
    if (declaration.type === 'includes') {
      rows.add(`${declaration.target} includes ${declaration.includes}`);
      continue;
    }
    rows.add(`${declaration.type} ${declaration.name}`);
    if (declaration.inheritance) rows.add(`${declaration.name} extends ${declaration.inheritance}`);
    for (const member of declaration.members ?? []) {
      const name = member.name ?? member.type;
      const args = member.arguments?.map(
        (arg) => `${arg.variadic ? '...' : ''}${arg.name}${arg.optional ? '?' : ''}`,
      );
      rows.add(`${declaration.name}.${name}${args ? '(' + args.join(',') + ')' : ''}`);
    }
    for (const value of declaration.values ?? []) rows.add(`${declaration.name}=${value.value}`);
  }
  return [...rows].sort();
}

function packageEntries() {
  const root = path.resolve('packages/doe-gpu');
  const exports = JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).exports;
  const typed = Object.entries(exports).filter(([, entry]) => entry.types);
  const options = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    baseUrl: process.cwd(),
    paths: { '@clocksmith/doe-gpu-js-core': ['runtime/js/provider.d.ts'] },
    noEmit: true,
    skipLibCheck: true,
  };
  const program = ts.createProgram(
    typed.map(([, entry]) => path.resolve(root, entry.types)),
    options,
  );
  const checker = program.getTypeChecker();
  const rows = new Set(Object.keys(exports).map((route) => `doe-gpu${route.slice(1)}`));
  for (const [route, entry] of typed) {
    const file = program.getSourceFile(path.resolve(root, entry.types));
    if (!file || !file.symbol) throw new Error(`No type module for ${route}`);
    if (program.getSyntacticDiagnostics(file).length)
      throw new Error(`Invalid declarations in ${file.fileName}`);
    const names = checker.getExportsOfModule(file.symbol);
    if (!names.length) throw new Error(`Unresolved exports of ${route}`);
    for (const exported of names) {
      const name = `doe-gpu${route.slice(1)}#${exported.name}`;
      rows.add(name);
      const symbol =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      if (!symbol.declarations?.length) throw new Error(`Unresolved export ${name}`);
      function addMembers(prefix, members) {
        for (const member of members ?? []) {
          const key = member.name?.getText() ?? `[${ts.SyntaxKind[member.kind]}]`;
          const args = member.parameters?.map(
            (arg) => arg.name.getText() + (arg.questionToken ? '?' : ''),
          );
          const row = `${prefix}.${key}${args ? '(' + args.join(',') + ')' : ''}`;
          rows.add(row);
          if (member.type && ts.isTypeLiteralNode(member.type))
            addMembers(row, member.type.members);
        }
      }
      for (const declaration of symbol.declarations) {
        if (ts.isFunctionDeclaration(declaration)) {
          const signature = declaration.parameters.map((arg) => arg.getText().replace(/\s+/g, ' '));
          rows.add(`${name}(${signature.join(', ')})`);
        }
        for (const clause of declaration.heritageClauses ?? []) {
          rows.add(`${name} ${clause.getText().replace(/\s+/g, ' ')}`);
        }
        if (ts.isTypeAliasDeclaration(declaration) && ts.isUnionTypeNode(declaration.type)) {
          for (const variant of declaration.type.types) {
            if (ts.isLiteralTypeNode(variant)) rows.add(`${name}=${variant.getText()}`);
          }
        }
        addMembers(name, declaration.members);
        if (declaration.type && ts.isTypeLiteralNode(declaration.type))
          addMembers(name, declaration.type.members);
      }
    }
  }
  const inputs = program
    .getSourceFiles()
    .filter(
      (f) =>
        f.fileName.endsWith('.d.ts') &&
        (f.fileName.startsWith(root + path.sep) ||
          f.fileName === path.resolve('runtime/js/provider.d.ts')),
    )
    .map((f) => path.relative(process.cwd(), f.fileName))
    .sort();
  return { rows: [...rows].sort(), inputs };
}

const [w3c, browser, blinkFile] = process.argv.slice(2);
const result = { package: packageEntries() };
if (w3c && browser && blinkFile) {
  const idlPath =
    process.env.LEDGER_WEBIDL2 ?? `${blink}/devtools-frontend/src/node_modules/webidl2/index.js`;
  const version = JSON.parse(
    fs.readFileSync(path.join(path.dirname(idlPath), 'package.json')),
  ).version;
  if (version !== '24.5.0') throw new Error('Use webidl2@24.5.0 to refresh IDL');
  const { parse } = await import(pathToFileURL(idlPath));
  result.w3c = idlEntries(parse, fs.readFileSync(w3c, 'utf8'));
  result.browser = idlEntries(parse, fs.readFileSync(browser, 'utf8'));
  result.blink = idlEntries(parse, fs.readFileSync(blinkFile, 'utf8'));
}
console.log(JSON.stringify(result));
