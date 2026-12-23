// One process, one library. Usage: DOE_WEBGPU_LIB=... node bench.mjs <package-src-index.js>
const pkg = await import(process.argv[2]);
const U = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
const gpu = pkg.create ? pkg.create([]) : pkg.gpu;
const adapter = await gpu.requestAdapter();
const device = await adapter.requestDevice();
// NOCACHE names the helper that turns this device's disk caches off, or the run stops.
if ((await import('node:module')).createRequire(import.meta.url)(process.env.NOCACHE)(device._native, process.env.DOE_WEBGPU_LIB) !== 1) throw new Error('disk caches still on');
const q = device.queue, now = () => Number(process.hrtime.bigint()) / 1e3, out = {}, bad = [];
const med = (a) => { a = [...a].sort((x, y) => x - y); return a.length % 2 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; };
async function run(id, group, warm, n, fn) { const t = []; for (let i = 0; i < warm + n; i++) { const us = await fn(i); if (i >= warm) t.push(us); } out[id] = { group, us: med(t), n }; }
const same = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
async function read(src, bytes) {
  const r = device.createBuffer({ size: bytes, usage: U.MAP_READ | U.COPY_DST }); const e = device.createCommandEncoder(); e.copyBufferToBuffer(src, 0, r, 0, bytes); q.submit([e.finish()]);
  await r.mapAsync(1); const v = new Uint8Array(r.getMappedRange().slice(0)); r.unmap(); r.destroy(); return v;
}
// Uploads: write, then wait until the GPU has it.
for (const [name, bytes, n] of [['1k', 1024, 60], ['64k', 65536, 60], ['1m', 1 << 20, 40], ['16m', 1 << 24, 12]]) {
  const b = device.createBuffer({ size: bytes, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC }); let last;
  await run(`upload_${name}`, 'upload', 5, n, async (i) => { const d = new Uint8Array(bytes).fill((i * 37 + 11) & 255); last = d; const t = now(); q.writeBuffer(b, 0, d); q.submit([]); await q.onSubmittedWorkDone(); return now() - t; });
  if (!same(await read(b, bytes), last)) bad.push(`upload_${name}`); b.destroy();
}
// Pipelines. "new" never repeats a shader; "same" repeats one.
// EXPLICIT_LAYOUT=1 (Windows only): Zig's D3D12 backend rejects automatic layouts.
const BGL = process.env.EXPLICIT_LAYOUT === '1' ? device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 4, buffer: { type: 'storage' } }] }) : null;
const L = BGL ? device.createPipelineLayout({ bindGroupLayouts: [BGL] }) : 'auto';
const small = (k) => `@group(0) @binding(0) var<storage,read_write> d: array<u32>; @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { d[g.x] = d[g.x] * 3u + ${k}u; }`;
const large = (k) => { let f = ''; for (let i = 0; i < 24; i++) f += `fn step${i}(x: f32, y: vec4f) -> f32 { var a = x; for (var j = 0u; j < 4u; j++) { a = a * ${(1 + i / 64).toFixed(6)} + dot(y, vec4f(${i}.0, 0.5, a, 1.0)); if (a > 1000.0) { a = fract(a) + ${k % 97}.0; } } return a; }\n`; return `@group(0) @binding(0) var<storage,read_write> d: array<u32>;\n${f}@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { var s = f32(g.x); ${Array.from({ length: 24 }, (_, i) => `s = step${i}(s, vec4f(s));`).join(' ')} d[g.x] = d[g.x] * 3u + ${k}u + select(0u, 1u, s > 1.0e30); }`; };
const pipe = (code) => device.createComputePipeline({ layout: L, compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
async function check(id, p, k) {
  const b = device.createBuffer({ size: 256, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC }); q.writeBuffer(b, 0, Uint32Array.from({ length: 64 }, (_, i) => i));
  const g = device.createBindGroup({ layout: (BGL ?? p.getBindGroupLayout(0)), entries: [{ binding: 0, resource: { buffer: b } }] }); const e = device.createCommandEncoder(), c = e.beginComputePass(); c.setPipeline(p); c.setBindGroup(0, g); c.dispatchWorkgroups(1); c.end(); q.submit([e.finish()]);
  if (!same(await read(b, 256), new Uint8Array(Uint32Array.from({ length: 64 }, (_, i) => i * 3 + k).buffer))) bad.push(id); b.destroy();
}
// Creation through first completed use: a library may build the shader at either point.
const useB = device.createBuffer({ size: 256, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC });
const use = async (p) => { const g = device.createBindGroup({ layout: (BGL ?? p.getBindGroupLayout(0)), entries: [{ binding: 0, resource: { buffer: useB } }] }); const e = device.createCommandEncoder(), c = e.beginComputePass(); c.setPipeline(p); c.setBindGroup(0, g); c.dispatchWorkgroups(1); c.end(); q.submit([e.finish()]); await q.onSubmittedWorkDone(); };
const seed = (process.pid % 9000) * 1000; let lastP, lastK;
for (const [id, code, n] of [['pipeline_small_new', small, 40], ['pipeline_large_new', large, 20]]) { await run(id, 'pipeline', 3, n, async (i) => { const k = seed + i + 1, src = code(k), t = now(); lastP = pipe(src); await use(lastP); lastK = k; return now() - t; }); await check(id, lastP, lastK); }
await run('pipeline_small_same', 'pipeline', 3, 40, async () => { const src = small(5), t = now(); lastP = pipe(src); await use(lastP); return now() - t; }); await check('pipeline_small_same', lastP, 5);
await run('pipeline_async_new', 'pipeline', 3, 30, async (i) => { const k = seed + 500 + i, m = small(k), t = now(); lastP = await device.createComputePipelineAsync({ layout: L, compute: { module: device.createShaderModule({ code: m }), entryPoint: 'main' } }); await use(lastP); lastK = k; return now() - t; }); await check('pipeline_async_new', lastP, lastK);
// Completion.
await run('done_empty', 'completion', 10, 150, async () => { const t = now(); q.submit([]); await q.onSubmittedWorkDone(); return now() - t; });
const n1 = 1 << 20, big = device.createBuffer({ size: n1 * 4, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC }), P = pipe(small(1)); let expect = new Uint32Array(n1); q.writeBuffer(big, 0, expect);
const G = device.createBindGroup({ layout: (BGL ?? P.getBindGroupLayout(0)), entries: [{ binding: 0, resource: { buffer: big } }] });
const go = (w, times = 1) => { const e = device.createCommandEncoder(), c = e.beginComputePass(); c.setPipeline(P); c.setBindGroup(0, G); for (let i = 0; i < times; i++) c.dispatchWorkgroups(w); c.end(); q.submit([e.finish()]); };
const step = (w, times) => { for (let r = 0; r < times; r++) for (let i = 0; i < w * 64; i++) expect[i] = Math.imul(expect[i], 3) + 1; };
await run('done_dispatch_small', 'completion', 10, 100, async () => { const t = now(); go(1); await q.onSubmittedWorkDone(); const us = now() - t; step(1, 1); return us; });
await run('done_dispatch_1m', 'completion', 5, 30, async () => { const t = now(); go(n1 / 64); await q.onSubmittedWorkDone(); const us = now() - t; step(n1 / 64, 1); return us; });
await run('done_100_dispatches', 'completion', 5, 40, async () => { const t = now(); go(1, 100); await q.onSubmittedWorkDone(); const us = now() - t; step(1, 100); return us; });
if (!same(await read(big, n1 * 4), new Uint8Array(expect.buffer))) bad.push('dispatch_outputs');
// Readback.
for (const [name, bytes, n] of [['4b', 4, 60], ['1m', 1 << 20, 40]]) { let v; await run(`readback_${name}`, 'readback', 5, n, async () => { const t = now(); v = await read(big, bytes); return now() - t; }); if (!same(v, new Uint8Array(expect.buffer, 0, bytes))) bad.push(`readback_${name}`); }
await run('buffer_create_64k', 'other', 10, 150, () => { const t = now(), b = device.createBuffer({ size: 65536, usage: U.STORAGE }); const us = now() - t; b.destroy(); return us; });
const seen = adapter.info ?? {};
console.log(JSON.stringify({ adapter: { vendor: seen.vendor, architecture: seen.architecture, device: seen.device, description: seen.description, fallback: seen.isFallbackAdapter }, lib: process.env.DOE_WEBGPU_LIB, info: pkg.providerInfo ? pkg.providerInfo() : null, bad, maxRssMb: process.resourceUsage().maxRSS / 1024, out }));
process.exit(bad.length ? 1 : 0);
