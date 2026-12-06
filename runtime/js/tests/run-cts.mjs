// Execute complete upstream suite files through the explicit provider in a fresh process per file.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const [checkout, host, adapterType] = process.argv.slice(2);
if (!checkout || !['bun', 'node'].includes(host) || !['software', 'hardware'].includes(adapterType)) {
  throw new Error('Usage: node runtime/js/tests/run-cts.mjs <release CTS checkout> <bun|node> <software|hardware>');
}
const cwd = resolve(checkout);
const { ctsRevision } = JSON.parse(readFileSync(new URL('../../../config/webgpu-cts-evidence.json', import.meta.url)));
const tree = '201059ca423676b11d721107f3f3dbb48d4c997f';
function git(...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}
if (git('rev-parse', 'HEAD^{tree}') !== tree || git('status', '--porcelain')) {
  throw new Error('Expected the clean Fawn release CTS tree for ' + ctsRevision);
}

const provider = fileURLToPath(new URL('cts-provider.js', import.meta.url));
const suites = [
  'operation,adapter,info', 'operation,adapter,requestAdapter',
  'validation,buffer,destroy', 'validation,queue,buffer_mapped',
  'operation,queue,writeBuffer', 'operation,command_buffer,copyBufferToBuffer',
  'operation,command_buffer,clearBuffer', 'validation,buffer,create', 'validation,buffer,mapping',
  'validation,queue,submit', 'validation,queue,writeBuffer',
  'validation,encoding,cmds,clearBuffer', 'validation,encoding,cmds,copyBufferToBuffer',
];
const receipts = [];
for (const suite of suites) {
  const query = 'webgpu:api,' + suite + ':*';
  let launch = ['src/common/runtime/cmdline.ts'];
  if (host === 'node') {
    launch = process.env.CTS_TYPESCRIPT
      ? ['-r', fileURLToPath(new URL('cts-node-register.cjs', import.meta.url)), ...launch]
      : ['tools/run_node'];
  }
  const result = spawnSync(host, [...launch, '--gpu-provider', provider, '--gpu-provider-flag',
    'adapterType=' + adapterType, query], { cwd, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
  const matched = result.stdout?.match(/Passed\s+w\/o warnings\s*=\s*(\d+)\s*\/\s*(\d+)/);
  if (result.status !== 0 || !matched || Number(matched[1]) === 0 || matched[1] !== matched[2]) {
    process.stderr.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
    throw new Error('CTS gate failed for ' + query, { cause: result.error });
  }
  receipts.push({ query, passed: Number(matched[1]) });
}
console.log(JSON.stringify({ ctsRevision, tree, host, backend: 'vulkan', adapterType, suites: receipts,
  passed: receipts.reduce((sum, item) => sum + item.passed, 0) }));
