// A complete, closed program bundle around one WGSL module.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

function digest(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

const wgslPath = 'program/wgsl/kernel.wgsl';
const hostPath = 'program/host/entrypoint.mjs';
const host = [
  'export function createTextGenerationProgram(hostBridge, bundle, options) {',
  '  return hostBridge.createTextGenerationProgram(bundle, options);',
  '}',
  '',
].join('\n');
const hostHash = digest(host);
const hash = `sha256:${'0'.repeat(64)}`;
const graphHash = `sha256:${'1'.repeat(64)}`;
const transcript = {
  executionGraphHash: graphHash,
  tokens: { generatedTokenIdsHash: `sha256:${'2'.repeat(64)}` },
  output: {
    textHash: `sha256:${'3'.repeat(64)}`,
    tokensGenerated: 1,
    stopReason: 'max_tokens',
  },
  kvCache: { stateHash: `sha256:${'4'.repeat(64)}` },
};

function programBundle(wgsl, entry) {
  const wgslHash = digest(wgsl);
  const packageFiles = [
    { role: 'host-source', path: hostPath, hash: hostHash, sizeBytes: Buffer.byteLength(host) },
    { role: 'wgsl-source', path: wgslPath, hash: wgslHash, sizeBytes: Buffer.byteLength(wgsl) },
  ];
  const fileSetHash = digest(JSON.stringify(packageFiles.map((file) => ({
    hash: file.hash,
    path: file.path,
    role: file.role,
    sizeBytes: file.sizeBytes,
  }))));
  return {
    schema: 'doppler.program-bundle/v1',
    schemaVersion: 1,
    bundleId: 'doe-closed-bundle-test',
    modelId: 'unit-model',
    createdAtUtc: '2026-08-02T00:00:00.000Z',
    package: {
      schema: 'doppler.program-bundle-package/v1',
      root: '.',
      files: packageFiles,
      fileSetHash,
    },
    sources: {
      manifest: { path: 'manifest.json', hash },
      conversionConfig: null,
      executionGraph: { schema: 'doppler.execution/v1', hash: graphHash, expandedStepHash: hash },
      weightSetHash: hash,
      artifactSetHash: hash,
    },
    host: {
      schema: 'doppler.host-js/v1',
      jsSubset: 'doppler-webgpu-host/v1',
      entrypoints: [{
        id: 'text-generation',
        module: hostPath,
        export: 'createTextGenerationProgram',
        role: 'model-orchestration',
        sourceHash: hostHash,
        validation: {
          dynamicImport: 'none-detected',
          staticImport: 'none-detected',
          dom: 'none-detected',
          runtimeGlobals: 'none-detected',
          network: 'none-detected',
          dynamicCode: 'none-detected',
        },
      }],
      constraints: {
        dynamicImport: 'disallowed',
        staticImport: 'disallowed',
        dom: 'disallowed-in-model-path',
        runtimeGlobals: 'disallowed',
        dynamicCode: 'disallowed',
        filesystem: 'declared-artifacts-only',
        network: 'declared-artifacts-only',
      },
    },
    wgslModules: [{
      id: 'kernel',
      file: 'kernel.wgsl',
      entry,
      digest: hash,
      sourcePath: wgslPath,
      sourceHash: wgslHash,
      reachable: true,
      metadata: {
        entry,
        sourceMetadataHash: hash,
        bindings: [],
        overrides: [],
        workgroupSize: ['1'],
        requiresSubgroups: false,
      },
    }],
    execution: {
      graphHash,
      stepMetadataHash: hash,
      kernelClosure: {},
      steps: [{}],
    },
    captureProfile: {
      schema: 'doppler.capture-profile/v1',
      deterministic: true,
      phases: ['decode'],
      surfaces: ['node-doe-gpu'],
      adapter: {},
      hashPolicy: {},
      captureHash: hash,
    },
    artifacts: packageFiles.map((file) => ({ ...file })),
    referenceTranscript: {
      schema: 'doppler.reference-transcript/v1',
      source: {},
      executionGraphHash: graphHash,
      surface: 'node-doe-gpu',
      prompt: {},
      output: transcript.output,
      tokens: transcript.tokens,
      phase: {},
      kvCache: transcript.kvCache,
      logits: {},
      tolerance: {},
    },
  };
}

/** Writes the bundle under `root` and returns the path of its manifest. */
async function writeProgramBundle(root, { wgsl, entry }) {
  const bundlePath = path.join(root, 'bundle.json');
  const contents = {
    [path.join(root, wgslPath)]: wgsl,
    [path.join(root, hostPath)]: host,
    [bundlePath]: `${JSON.stringify(programBundle(wgsl, entry), null, 2)}\n`,
  };
  for (const [file, text] of Object.entries(contents)) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text, 'utf8');
  }
  return bundlePath;
}

export { transcript, wgslPath, writeProgramBundle };
