// Static contract: async addon callbacks never pass stack-local result structs
// as userdata across timeouts, and every addon C file uses typed handle wrappers.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const ADDON = new URL('../../../../runtime/bridge/webgpu-addon/', import.meta.url);
const files = (await readdir(ADDON)).filter((name) => name.endsWith('.c')).sort();

for (const file of files) {
  const source = await readFile(new URL(file, ADDON), 'utf8');
  assert(!/\.userdata1\s*=\s*&(?:q?result)\b/.test(source) || file === 'doe_napi_caps.c',
    `${file} passes a stack-local result struct as callback userdata1`);
  if (file !== 'doe_napi_helpers.c' && file !== 'doe_napi_nd_infra.c') {
    assert(!/\bunwrap_ptr\s*\(/.test(source), `${file} still calls untyped unwrap_ptr()`);
    assert(!/\bwrap_ptr\s*\(/.test(source), `${file} still calls untyped wrap_ptr()`);
    assert(!/\bnative_direct_unwrap_external_prop\s*\(/.test(source),
      `${file} still calls untyped native_direct_unwrap_external_prop()`);
    assert(!/\bnative_direct_get_handle_cache\s*\(/.test(source),
      `${file} still calls untyped native_direct_get_handle_cache()`);
    assert(!/\bDOE_HANDLE_ANY\b/.test(source),
      `${file} still passes untyped DOE_HANDLE_ANY`);
  }
}

console.log(`ok: ${files.length} addon C files use heap-backed async waits and typed handles`);
