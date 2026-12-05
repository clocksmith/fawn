// Every numeric name-to-value table in the native addon must use the pinned
// webgpu.h values. Provider-specific numbering (the Zig runtime's) is a
// translation at the provider boundary, never the table's own value.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const ADDON = new URL('../../../../runtime/bridge/webgpu-addon/', import.meta.url);
const HEADER = new URL('../../../../runtime/vendor/webgpu-headers/webgpu.h', import.meta.url);

// Converter-name fragment -> webgpu.h enum. A new numeric table must be listed.
const FAMILIES = [
  ['texture_format', 'WGPUTextureFormat'],
  ['adapter_backend_type', 'WGPUBackendType'],
  ['primitive_topology', 'WGPUPrimitiveTopology'],
  ['front_face', 'WGPUFrontFace'],
  ['cull_mode', 'WGPUCullMode'],
  ['filter_mode', 'WGPUFilterMode'],
  ['address_mode', 'WGPUAddressMode'],
  ['compare_func', 'WGPUCompareFunction'],
  ['vertex_step_mode', 'WGPUVertexStepMode'],
  ['index_format', 'WGPUIndexFormat'],
  ['blend_factor', 'WGPUBlendFactor'],
  ['blend_operation', 'WGPUBlendOperation'],
  ['buffer_binding_type', 'WGPUBufferBindingType'],
  ['sampler_binding_type', 'WGPUSamplerBindingType'],
  ['sample_type', 'WGPUTextureSampleType'],
  ['view_dimension', 'WGPUTextureViewDimension'],
  ['storage_texture_access', 'WGPUStorageTextureAccess'],
  ['load_op', 'WGPULoadOp'],
  ['store_op', 'WGPUStoreOp'],
  ['stencil_operation', 'WGPUStencilOperation'],
];

const header = await readFile(HEADER, 'utf8');
const enums = new Map();
for (const match of header.matchAll(/\b(WGPU[A-Za-z0-9]+)_(\w+) = (0x[0-9A-Fa-f]+)/g)) {
  if (!enums.has(match[1])) enums.set(match[1], new Map());
  enums.get(match[1]).set(match[2].toLowerCase(), Number(match[3]));
}

const checked = [];
for (const file of (await readdir(ADDON)).filter((name) => name.endsWith('.c')).sort()) {
  const source = await readFile(new URL(file, ADDON), 'utf8');
  for (const fn of source.matchAll(/\n(?:static )?uint32_t (\w+)\([^)]*\) \{([\s\S]*?)\n\}/g)) {
    const [, name, body] = fn;
    const pairs = [...body.matchAll(/"([a-z0-9_-]+)"\)\s*==\s*0\)?(?:\s*\|\|[^)]*\)\s*==\s*0\))*\s*return\s*(0x[0-9A-Fa-f]+|\d+)u?;/g)];
    if (pairs.length === 0) continue;
    const family = FAMILIES.find(([fragment]) => name.includes(fragment));
    assert(family, `${file}:${name} returns numeric enum values; register its webgpu.h enum in FAMILIES`);
    const values = enums.get(family[1]);
    assert(values, `${family[1]} is missing from webgpu.h`);
    for (const [, text, literal] of pairs) {
      const expected = values.get(text.replace(/[-_]/g, ''));
      assert.equal(Number(literal), expected, `${file}:${name} maps "${text}" to ${literal}; webgpu.h ${family[1]} is ${expected}`);
    }
    checked.push(name);
  }
}
assert(checked.includes('texture_format_from_name'), 'texture format table was not found');

// Device lost reasons must match webgpu.h when running against a standard C header provider.
const helpersSource = await readFile(new URL('doe_napi_helpers.c', ADDON), 'utf8');
const lostReasonMatch = helpersSource.match(/const char\* lost_reason_string\(uint32_t reason\) \{([\s\S]*?)\n\}/);
assert(lostReasonMatch, 'lost_reason_string must exist in doe_napi_helpers.c');
const lostReasons = enums.get('WGPUDeviceLostReason');
assert(lostReasons, 'WGPUDeviceLostReason is missing from webgpu.h');
for (const [key, expectedName] of [
  ['unknown', 'unknown'],
  ['destroyed', 'destroyed'],
  ['callbackcancelled', 'callback-cancelled'],
  ['failedcreation', 'failed-creation'],
]) {
  const hex = `0x${lostReasons.get(key).toString(16).padStart(8, '0')}`;
  assert(
    lostReasonMatch[1].includes(`case ${hex}: return "${expectedName}";`),
    `lost_reason_string standard switch must map ${hex} to "${expectedName}"`,
  );
}

// All runtime LIB_SYM lookups belong in doe_napi_globals.c under library_lock().
for (const file of (await readdir(ADDON)).filter((name) => name.endsWith('.c')).sort()) {
  if (file === 'doe_napi_globals.c') continue;
  const source = await readFile(new URL(file, ADDON), 'utf8');
  assert(!/\bLIB_SYM\s*\(/.test(source), `${file} calls LIB_SYM directly; resolve symbols in doe_napi_globals.c`);
}

console.log(`ok: ${checked.length} addon enum tables, lost reasons, and centralized symbol lookups match webgpu.h`);
