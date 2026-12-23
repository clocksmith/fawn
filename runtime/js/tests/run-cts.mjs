// Execute complete upstream suite files through the explicit provider in a fresh process per file.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const [checkout, host, adapterType, ...rest] = process.argv.slice(2);
let allMode = false;
let backend = 'vulkan';
for (let i = 0; i < rest.length; i++) {
  const token = rest[i];
  if (token === '--all') allMode = true;
  else if (token === '--backend') backend = rest[++i];
  else if (token.startsWith('--backend=')) backend = token.slice('--backend='.length);
  else throw new Error('Unknown CTS runner option: ' + token);
}
if (
  !checkout || !['bun', 'node'].includes(host) || !['software', 'hardware'].includes(adapterType) ||
  !['vulkan', 'metal'].includes(backend) ||
  (backend === 'metal' && adapterType !== 'hardware')
) {
  throw new Error(
    'Usage: node runtime/js/tests/run-cts.mjs <release CTS checkout> <bun|node> <software|hardware> [--all] [--backend <vulkan|metal>]',
  );
}
const cwd = resolve(checkout);
const { ctsRevision } = JSON.parse(readFileSync(new URL('../../../config/webgpu-cts-evidence.json', import.meta.url)));
// The Git tree of the release revision. A checkout is known by its tree, because a mirror has commits of its own.
const RELEASE = Object.freeze({ revision: '09fdb847d90d0b5bfe57068ce2eb9283cb77fc7f', tree: '201059ca423676b11d721107f3f3dbb48d4c997f' });
const { tree } = RELEASE;
if (ctsRevision !== RELEASE.revision) {
  throw new Error(`config/webgpu-cts-evidence.json names CTS ${ctsRevision}, but this runner knows the tree of ${RELEASE.revision}`);
}
const SUITE_ROOT = 'src/webgpu/';
const SUITE_SUFFIX = '.spec.ts';
function git(...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}
if (git('rev-parse', 'HEAD^{tree}') !== tree || git('status', '--porcelain')) {
  throw new Error('Expected the clean Fawn release CTS tree for ' + ctsRevision);
}

/** A query for every suite file of the checkout. */
function everySuite() {
  return git('ls-files', SUITE_ROOT).split('\n').filter(path => path.endsWith(SUITE_SUFFIX))
    .map(path => `webgpu:${path.slice(SUITE_ROOT.length, -SUITE_SUFFIX.length).replaceAll('/', ',')}:*`).sort();
}

const provider = fileURLToPath(new URL('cts-provider.js', import.meta.url));
const suites = [
  'webgpu:api,operation,adapter,info:*',
  'webgpu:api,operation,adapter,requestAdapter:*',
  'webgpu:api,operation,buffers,map:*',
  'webgpu:api,operation,buffers,map_detach:*',
  'webgpu:api,operation,buffers,map_oom:*',
  'webgpu:api,operation,command_buffer,basic:*',
  'webgpu:api,operation,command_buffer,clearBuffer:*',
  'webgpu:api,operation,command_buffer,copyBufferToBuffer:*',
  'webgpu:api,operation,command_buffer,render,state_tracking:*',
  'webgpu:api,operation,compute,basic:*',
  'webgpu:api,operation,compute_pipeline,overrides:*',
  'webgpu:api,operation,device,all_limits_and_features:*',
  'webgpu:api,operation,device,lost:*',
  'webgpu:api,operation,onSubmittedWorkDone:*',
  'webgpu:api,operation,queue,writeBuffer:*',
  'webgpu:api,operation,render_pipeline,overrides:*',
  'webgpu:api,validation,buffer,create:*',
  'webgpu:api,validation,buffer,destroy:*',
  'webgpu:api,validation,buffer,mapping:*',
  'webgpu:api,validation,createSampler:*',
  'webgpu:api,validation,shader_module,overrides:*',
  'webgpu:api,validation,debugMarker:*',
  'webgpu:api,validation,error_scope:*',
  'webgpu:api,validation,encoding,cmds,clearBuffer:*',
  'webgpu:api,validation,encoding,cmds,copyBufferToBuffer:*',
  'webgpu:api,validation,encoding,cmds,render,dynamic_state:*',
  'webgpu:api,validation,encoding,cmds,render,setIndexBuffer:*',
  'webgpu:api,validation,encoding,cmds,render,setPipeline:*',
  'webgpu:api,validation,encoding,cmds,render,setVertexBuffer:*',
  'webgpu:api,validation,queue,buffer_mapped:*',
  'webgpu:api,validation,queue,submit:*',
  'webgpu:api,validation,queue,writeBuffer:*',
  'webgpu:idl,constants,flags:*',
  'webgpu:print_environment:*',
  'webgpu:shader,execution,override:*',
  'webgpu:shader,validation,expression,call,builtin,arrayLength:*',
  'webgpu:shader,validation,types,enumerant:*',
];
let launch = ['src/common/runtime/cmdline.ts'];
if (host === 'node') {
  launch = process.env.CTS_TYPESCRIPT
    ? ['-r', fileURLToPath(new URL('cts-node-register.cjs', import.meta.url)), ...launch]
    : ['tools/run_node'];
}
const args = [
  ...launch, '--gpu-provider', provider,
  '--gpu-provider-flag', 'backend=' + backend,
  '--gpu-provider-flag', 'adapterType=' + adapterType,
];
if (allMode) {
  const { identifySweepHost, runSweep } = await import('./cts-sweep.mjs');
  const identity = identifySweepHost(host, backend, adapterType);
  const queries = everySuite();
  const workers = Number(process.env.DOE_JS_CTS_WORKERS ?? 3);
  const timeout = Number(process.env.DOE_JS_CTS_TIMEOUT_MS ?? 30_000);
  if (![workers, timeout].every(n => Number.isSafeInteger(n) && n > 0) || timeout > 2147483647) {
    throw new RangeError('Expected positive integer CTS worker and timeout settings');
  }
  const options = { workers: Math.min(workers, queries.length), timeout };
  const results = await runSweep(queries, host, args, cwd, options);
  const report = { ctsRevision, tree, host, backend, adapterType, identity, ...options, suites: results };
  console.log(JSON.stringify(report));
  process.exitCode = results.every(result => result.status === 'passed') ? 0 : 1;
} else {
  const receipts = [];
  for (const query of suites) {
    const result = spawnSync(host, [...args, query], { cwd, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    const matched = result.stdout?.match(/Passed\s+w\/o\s+warnings\s*=\s*(\d+)\s*\/\s*(\d+)/);
    if (result.status !== 0 || !matched || Number(matched[1]) === 0 || matched[1] !== matched[2]) {
      process.stderr.write(result.stdout ?? '');
      process.stderr.write(result.stderr ?? '');
      throw new Error('CTS gate failed for ' + query, { cause: result.error });
    }
    receipts.push({ query, passed: Number(matched[1]) });
  }
  console.log(JSON.stringify({ ctsRevision, tree, host, backend, adapterType, suites: receipts,
    passed: receipts.reduce((sum, item) => sum + item.passed, 0) }));
}
