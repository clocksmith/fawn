// Fixed-shape programs retain resources and explicitly choose their execution path.
import { globals } from './vendor/webgpu/webgpu-constants.js';
import { awaitProgramCompletion } from './compute-program-completion.js';
import {
  normalizeComputeProgram, programError, validateProgramOptions, validateUpdateOptions,
} from './compute-program-contract.js';
import { compileComputeProgram } from './compute-program-plan.js';
import {
  DEFAULT_DISPATCH_POLICY, normalizeDispatchPolicy, planDispatchBatches,
} from './compute-program-policy.js';
import { encodeComputeCommands, prepareComputeSteps } from './compute-program-webgpu.js';
import { lifetime, outputReference, releaseEntry, inputBatch } from './compute-program-residency.js';
import { bufferKey, assessUpdate, authorizeUpdate } from './compute-program-update.js';
import { QUERY_COUNT, QUERY_BYTES, timestampInfo, timestampResult } from './compute-program-timing.js';

const { GPUBufferUsage } = globals;
const DEVICE_OPERATIONS = new WeakSet();
const DEVICE_LOSS = new WeakMap();

function deviceLoss(device) {
  let monitor = DEVICE_LOSS.get(device);
  if (!monitor) {
    monitor = { info: null };
    DEVICE_LOSS.set(device, monitor);
    device.lost.then((info) => { monitor.info = info; });
  }
  return monitor;
}

async function captureGpuErrors(device, action) {
  if (DEVICE_OPERATIONS.has(device)) {
    throw programError('DOE_PROGRAM_BUSY', 'device', 'exclusive program operation', 'device in use');
  }
  DEVICE_OPERATIONS.add(device);
  const filters = ['internal', 'out-of-memory', 'validation'];
  let pushed = 0;
  let result;
  let failure;
  try {
    for (const filter of filters) { device.pushErrorScope(filter); pushed += 1; }
    result = await action();
  } catch (error) { failure = error; }
  for (let i = 0; i < pushed; i += 1) {
    try {
      const error = await device.popErrorScope();
      if (error && !failure) {
        failure = programError('DOE_PROGRAM_GPU', 'program.execution', 'successful GPU work', error.message);
      }
    } catch (error) { failure ??= error; }
  }
  DEVICE_OPERATIONS.delete(device);
  if (failure) throw failure;
  return result;
}

function identifyComputeProgram(value, { schema, hashBytes }) {
  const descriptor = normalizeComputeProgram(value, schema);
  return afterDigest(hashBytes(JSON.stringify(descriptor)), (programHash) => ({
    descriptor, programHash,
  }));
}

function afterDigest(value, apply) {
  return value instanceof Promise ? value.then(apply) : apply(value);
}

/** Prepare an immutable program on an explicitly supplied device and execution path. */
async function buildComputeProgram(platform, device, identity, options, started, previous = null) {
  const { now, randomUUID, yieldTask, hashBytes, nativeProgramProvider, schema } = platform;
  const dispatch = compileComputeProgram(identity.descriptor, schema);
  const plan = dispatch.descriptor;
  const { execution, gpuTiming, readback: readbackMode, dispatchPolicy = DEFAULT_DISPATCH_POLICY } = options;
  const normalizedPolicy = normalizeDispatchPolicy(dispatchPolicy);
  const stepDependencies = Object.freeze(dispatch.steps.map((step) => step.dependencies));
  const native = nativeProgramProvider?.(device);
  if (execution !== 'webgpu' && !native) {
    throw programError('DOE_PROGRAM_UNSUPPORTED', 'device', 'Doe native recorded program provider', 'unregistered device');
  }
  if (execution === 'gpu-recorded' && !native?.gpuRecorded) {
    throw programError('DOE_PROGRAM_UNSUPPORTED', 'device.gpuRecording',
      'Vulkan GPU recording with a current addon and library', 'unavailable');
  }
  const requiredNativeContract = Math.min(plan.schemaVersion, schema.$defs.nativeContractVersion.const);
  if (native && native.contractVersion < requiredNativeContract) {
    throw programError('DOE_PROGRAM_UNSUPPORTED', 'device.runtimeContract',
      `native compute program contract ${requiredNativeContract}; rebuild the addon and native library`, native.contractVersion);
  }
  const clock = timestampInfo(device, native, gpuTiming);
  const buffers = new Map();
  const bufferEntries = new Map();
  const programInstance = randomUUID();
  const resources = new Map();
  const preparation = { reusedResources: 0, createdResources: 0 };
  const own = native?.ownResource ?? ((resource) => resource);
  function acquire(key, create) {
    if (resources.has(key)) return resources.get(key).value;
    const retained = previous?.get(key);
    const entry = retained ?? { value: own(create()), refs: 0, generation: 0, origin: Object.freeze({ kind: 'zero' }) };
    entry.refs += 1;
    resources.set(key, entry);
    if (retained) preparation.reusedResources += 1;
    else preparation.createdResources += 1;
    return entry.value;
  }
  let readback;
  let recording;
  let queries;
  let queryResolve;
  let preparedSteps = null;
  let activePlan = null;
  let encodeMetadata = null;
  let state = 'preparing';
  let reason = null;
  let runs = 0;
  let revision = 0;
  let active = null;
  let closed = false;
  const loss = deviceLoss(device);
  const outputSize = plan.buffers.find((buffer) => buffer.id === plan.output).size;
  const outputReadbackSize = readbackMode === 'output' ? outputSize : 0;
  const timestampOffset = Math.ceil(outputReadbackSize / BigUint64Array.BYTES_PER_ELEMENT) * BigUint64Array.BYTES_PER_ELEMENT;
  const readbackSize = clock ? timestampOffset + QUERY_BYTES : outputReadbackSize;
  const inputs = plan.buffers.filter((buffer) => buffer.role === 'input');
  const cleared = dispatch.clearedBuffers;
  const resident = plan.buffers.filter((buffer) => lifetime(buffer, schema) === 'program');
  let outputReady = false;
  const owner = { device, outputSize, readers: 0, assertReadable() {
    assertReady();
    if (active || !outputReady) {
      throw programError('DOE_PROGRAM_INPUT', 'program.output', 'completed idle producer', 'unavailable output');
    }
  } };
  const allocatedBytes = plan.buffers.reduce((sum, buffer) => sum + buffer.size,
    readbackSize + (clock ? QUERY_BYTES : 0));

  function assertReady() {
    if (closed || state !== 'ready' || loss.info || native?.isLost()) {
      throw programError('DOE_PROGRAM_INVALIDATED', 'program.state', 'ready live device', reason ?? state);
    }
  }

  function buildEncodeMetadata(planned) {
    return Object.freeze({
      encoderDescriptor: Object.freeze({ label: plan.id }),
      passDescriptor: Object.freeze(clock ? {
        timestampWrites: Object.freeze({
          querySet: queries,
          beginningOfPassWriteIndex: 0,
          endOfPassWriteIndex: 1,
        }),
      } : undefined),
      clearedBuffers: Object.freeze(cleared.map((buffer) => buffers.get(buffer.id))),
      outputBuffer: buffers.get(plan.output),
      steps: preparedSteps,
      batches: planned.submissions,
      queries, queryResolve, readback, timestampOffset, outputReadbackSize,
    });
  }

  function stagePolicyPlan(candidatePolicy) {
    const planned = planDispatchBatches(preparedSteps, stepDependencies, candidatePolicy);
    if (execution !== 'webgpu' && planned.submissions.length > 1) {
      throw programError('DOE_PROGRAM_UNSUPPORTED', 'options.dispatchPolicy',
        'single-submission policy for native recorded execution', planned.submissions.length);
    }
    return { planned, metadata: buildEncodeMetadata(planned) };
  }

  function encode(metadata = encodeMetadata) {
    const materialize = execution === 'webgpu' ? undefined
      : (encoder) => native.materializeEncoder(encoder);
    return encodeComputeCommands(device, metadata, materialize);
  }

  let closePromise = null;

  function release() {
    recording?.destroy();
    recording = null;
    preparedSteps = null;
    activePlan = null;
    encodeMetadata = null;
    for (const entry of [...resources.values()].reverse()) {
      releaseEntry(entry);
    }
    resources.clear();
    buffers.clear();
    bufferEntries.clear();
  }

  try {
    await captureGpuErrors(device, async () => {
      for (const declaration of plan.buffers) {
        if (declaration.size > device.limits.maxBufferSize) {
          throw programError('DOE_PROGRAM_LIMIT', `buffers.${declaration.id}`, 'size within device limits', declaration.size);
        }
        const bindingUsage = declaration.type === 'uniform' ? GPUBufferUsage.UNIFORM : GPUBufferUsage.STORAGE;
        const key = bufferKey(declaration);
        buffers.set(declaration.id, acquire(key, () => device.createBuffer({
          label: declaration.id, size: declaration.size,
          usage: bindingUsage | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        })));
        bufferEntries.set(declaration.id, resources.get(key));
      }
      if (readbackSize) readback = acquire(`readback:${readbackSize}`, () => device.createBuffer({
        label: `${plan.id}:readback`, size: readbackSize,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }));
      if (clock) {
        queries = acquire('timestamp:queries', () => device.createQuerySet({ type: 'timestamp', count: QUERY_COUNT }));
        queryResolve = acquire('timestamp:resolve', () => device.createBuffer({
          size: QUERY_BYTES, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        }));
      }
      preparedSteps = await prepareComputeSteps(device, dispatch, buffers, acquire, (key) => key);
      const staged = stagePolicyPlan(normalizedPolicy);
      activePlan = staged.planned;
      encodeMetadata = staged.metadata;
      if (execution !== 'webgpu') recording = native.prepare(encode(), execution);
      const initialized = resident.filter((buffer) => buffer.role !== 'input'
        && !previous?.has(bufferKey(buffer)));
      if (initialized.length) {
        const encoder = device.createCommandEncoder({ label: `${plan.id}:initialize` });
        for (const buffer of initialized) encoder.clearBuffer(buffers.get(buffer.id));
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone();
      }
    });
    if (loss.info || native?.isLost()) {
      throw programError('DOE_PROGRAM_INVALIDATED', 'device', 'live device', 'lost during preparation');
    }
    state = 'ready';
  } catch (error) {
    try { release(); } catch { /* Preserve primary initialization failure. */ }
    throw error;
  }
  const preparationMs = now() - started;

  function assertExecutionActive(signal) {
    if (signal?.aborted || closed || loss.info || native?.isLost()) {
      throw programError(signal?.aborted ? 'DOE_PROGRAM_CANCELLED' : 'DOE_PROGRAM_INVALIDATED',
        'program.execution', 'active live program', 'cancelled or invalidated after submission');
    }
  }

  async function execute(batch, signal, overridePlan = null) {
    const start = now();
    const runPlan = overridePlan?.planned ?? activePlan;
    const runMetadata = overridePlan?.metadata ?? encodeMetadata;
    let submitted = false;
    let mapped = false;
    try {
      return await captureGpuErrors(device, async () => {
        assertExecutionActive(signal);
        const pendingHashes = batch.identifyHostInputs(hashBytes);
        if (pendingHashes) {
          await pendingHashes;
          assertExecutionActive(signal);
        }
        outputReady = false;
        const residentStateBefore = Object.fromEntries(resident.filter((buffer) => buffer.role !== 'input')
          .map((buffer) => [buffer.id, bufferEntries.get(buffer.id).origin]));
        for (const entry of bufferEntries.values()) {
          if (!Number.isSafeInteger(entry.generation + 1)) {
            throw programError('DOE_PROGRAM_INVALIDATED', 'program.generation', 'safe integer', 'exhausted');
          }
          entry.generation += 1;
        }
        const uploadStart = now();
        for (const update of batch.updates) {
          if (update.bytes) device.queue.writeBuffer(update.entry.value, 0, update.bytes);
          update.entry.inputOrigin = update.origin;
          update.entry.inputHash = update.hash;
        }
        const uploadMs = now() - uploadStart;
        const encodeStart = now();
        const copies = batch.updates.filter((update) => update.source);
        let copyCommands;
        if (copies.length) {
          const encoder = device.createCommandEncoder({ label: `${plan.id}:inputs` });
          for (const copy of copies) encoder.copyBufferToBuffer(copy.source, 0, copy.entry.value, 0, copy.size);
          copyCommands = encoder.finish();
        }
        const commands = execution === 'webgpu' ? encode(runMetadata) : null;
        const encodeMs = now() - encodeStart;
        const submitStart = now();
        submitted = true;
        let submissionCount = 1;
        if (recording) {
          if (copyCommands) device.queue.submit([copyCommands]);
          recording.submit();
          submissionCount = copyCommands ? 2 : 1;
        } else {
          const commandList = Array.isArray(commands) ? commands : [commands];
          submissionCount = commandList.length;
          if (commandList.length === 1) {
            device.queue.submit(copyCommands ? [copyCommands, commandList[0]] : [commandList[0]]);
          } else {
            device.queue.submit(copyCommands ? [copyCommands, commandList[0]] : [commandList[0]]);
            for (let i = 1; i < commandList.length; i += 1) {
              device.queue.submit([commandList[i]]);
            }
          }
        }
        const submitCallMs = now() - submitStart;
        for (const declaration of plan.buffers) {
          const entry = bufferEntries.get(declaration.id);
          entry.origin = Object.freeze({ kind: 'program-state', programHash: identity.programHash,
            programInstance, buffer: declaration.id, generation: entry.generation });
          // A role describes data flow, not WGSL write access. Storage contents
          // after execution carry provenance until actual bytes are observed.
          if (declaration.role === 'input' && declaration.type === 'storage') {
            entry.inputHash = null;
            entry.inputOrigin = entry.origin;
          }
        }
        await awaitProgramCompletion(device.queue, readback);
        mapped = Boolean(readback);
        const submitWaitMs = now() - submitStart;
        if (signal) await yieldTask();
        assertExecutionActive(signal);
        const readStart = now();
        let output = null;
        let gpuTime = null;
        if (readback) {
          let readFailed = false;
          try {
            const bytes = readback.getMappedRange();
            if (outputReadbackSize) output = new Uint8Array(bytes, 0, outputReadbackSize).slice();
            if (clock) gpuTime = timestampResult(bytes, timestampOffset, clock);
          } catch (error) {
            readFailed = true;
            throw error;
          } finally {
            mapped = false;
            try { readback.unmap(); } catch (unmapError) { if (!readFailed) throw unmapError; }
          }
        }
        assertExecutionActive(signal);
        const readbackMs = readback ? now() - readStart : 0;
        const outputHash = output ? await hashBytes(output) : null;
        assertExecutionActive(signal);
        runs += 1;
        const outputGeneration = bufferEntries.get(plan.output).generation;
        return {
          output,
          receipt: {
            schemaVersion: 5, programHash: identity.programHash, programInstance, execution, run: runs,
            policyId: runPlan.policy.id,
            passCount: runPlan.passCount,
            inputHashes: batch.hashes, inputOrigins: batch.origins, residentStateBefore,
            outputHash, outputGeneration,
            dispatchCount: dispatch.steps.length,
            clearedBytes: cleared.reduce((sum, buffer) => sum + buffer.size, 0),
            uploadedBytes: batch.updates.reduce((sum, update) => sum + (update.bytes ? update.size : 0), 0),
            copiedInputBytes: copies.reduce((sum, copy) => sum + copy.size, 0),
            submissionCount,
            readbackBytes: outputReadbackSize + (clock ? QUERY_BYTES : 0),
            readbackPath: readback ? 'mapAsync-copy-unmap' : 'none',
            completionMode: readback ? 'queue-and-map' : 'queue-only',
            allocatedBufferBytes: allocatedBytes,
            gpuTiming: gpuTime,
            timingMs: { upload: uploadMs, encode: encodeMs, submit: submitCallMs,
              submitWait: submitWaitMs, readback: readbackMs, total: now() - start },
          },
        };
      }).then((result) => { outputReady = true; return result; });
    } catch (error) {
      if (submitted) {
        try { await device.queue.onSubmittedWorkDone(); }
        catch { state = 'invalid'; reason = 'completion failed'; }
      }
      if ((submitted && resident.length) || (error.code !== 'DOE_PROGRAM_CANCELLED' && error.code !== 'DOE_PROGRAM_BUSY')) {
        state = 'invalid';
        reason = error.message;
      }
      throw error;
    } finally {
      try {
        if (mapped) {
          mapped = false;
          readback.unmap();
        }
      } catch {
        // Error already thrown or unmap failed during rollback.
      } finally {
        batch.release();
      }
    }
  }

  const api = Object.freeze({
    descriptor: plan,
    programHash: identity.programHash,
    preparationMs,
    allocatedBufferBytes: allocatedBytes,
    preparation: Object.freeze(preparation),
    get policy() { return activePlan?.policy ?? null; },
    get policyStats() {
      return activePlan ? Object.freeze({
        policyId: activePlan.policy.id,
        submissionCount: activePlan.submissions.length,
        passCount: activePlan.passCount,
      }) : null;
    },
    get state() { return closed ? 'closed' : loss.info || native?.isLost() ? 'invalid' : state; },
    output() {
      owner.assertReadable();
      const entry = bufferEntries.get(plan.output);
      return outputReference(owner, entry, { programHash: identity.programHash,
        programInstance, buffer: plan.output, generation: entry.generation });
    },
    run(values = {}, { signal } = {}) {
      assertReady();
      if (active || owner.readers) throw programError('DOE_PROGRAM_BUSY', 'program.run', 'idle unleased program', 'operation in progress');
      if (!Number.isSafeInteger(revision + 1)) {
        throw programError('DOE_PROGRAM_INVALIDATED', 'program.revision', 'safe integer', 'exhausted');
      }
      const batch = inputBatch(owner, inputs, bufferEntries, values, schema);
      revision += 1;
      active = execute(batch, signal).finally(() => { active = null; });
      return active;
    },
    async updatePolicy(nextPolicy, options = {}) {
      assertIdle('updatePolicy');
      if (!options || typeof options !== 'object' || Array.isArray(options)) {
        throw programError('DOE_PROGRAM_INVALID', 'updatePolicy.options', 'object', options);
      }
      const swapStart = now();
      const staged = stagePolicyPlan(nextPolicy);
      let verifiedOutputHash = null;
      if (options.verifyInputs !== undefined) {
        state = 'updating';
        const verifyPromise = (async () => {
          let expectedHash = options.expectedOutputHash ?? null;
          if (!expectedHash) {
            const baseBatch = inputBatch(owner, inputs, bufferEntries, options.verifyInputs, schema);
            const baseResult = await execute(baseBatch, options.signal);
            expectedHash = baseResult.receipt.outputHash;
          }
          const probeBatch = inputBatch(owner, inputs, bufferEntries, options.verifyInputs, schema);
          const probeResult = await execute(probeBatch, options.signal, staged);
          verifiedOutputHash = probeResult.receipt.outputHash;
          if (!verifiedOutputHash || verifiedOutputHash !== expectedHash) {
            throw programError('DOE_PROGRAM_POLICY_REJECTED', 'program.updatePolicy',
              expectedHash ?? 'non-null output hash', verifiedOutputHash);
          }
        })();
        active = verifyPromise;
        try {
          await verifyPromise;
        } finally {
          active = null;
          if (!closed && state === 'updating') state = 'ready';
        }
        if (closed || loss.info || native?.isLost()) {
          throw programError('DOE_PROGRAM_INVALIDATED', 'program.updatePolicy', 'open live program',
            closed ? 'closed during policy update' : 'device lost during policy update');
        }
      }
      const previousPlan = activePlan;
      if (execution !== 'webgpu') {
        const nextRecording = native.prepare(encode(staged.metadata), execution);
        try {
          recording?.destroy();
        } finally {
          recording = nextRecording;
        }
      }
      activePlan = staged.planned;
      encodeMetadata = staged.metadata;
      return Object.freeze({
        previousPolicyId: previousPlan.policy.id,
        policyId: activePlan.policy.id,
        previousSubmissionCount: previousPlan.submissions.length,
        submissionCount: activePlan.submissions.length,
        previousPassCount: previousPlan.passCount,
        passCount: activePlan.passCount,
        swapPauseMs: now() - swapStart,
        verified: options.verifyInputs !== undefined,
        verifiedOutputHash,
        reusedResources: resources.size,
        createdResources: 0,
        reuploadedBytes: 0,
      });
    },
    assessUpdate(nextDescriptor) {
      assertIdle('assessUpdate');
      const assessedRevision = revision;
      return afterDigest(identifyComputeProgram(nextDescriptor, platform), (next) => {
        assertIdle('assessUpdate');
        if (revision !== assessedRevision) {
          throw programError('DOE_PROGRAM_STALE_ASSESSMENT', 'program.assessUpdate',
            'unchanged program revision', revision);
        }
        return assessUpdate(identity, next, owner, revision, schema);
      });
    },
    update(nextDescriptor, options = {}) {
      assertIdle('update');
      const started = now();
      let schemaOptions = options;
      let nextPolicy;
      let verifyInputs;
      let expectedOutputHash;
      if (options && typeof options === 'object' && !Array.isArray(options)) {
        const {
          dispatchPolicy: requestedPolicy,
          verifyInputs: requestedVerifyInputs,
          expectedOutputHash: requestedExpectedHash,
          ...rest
        } = options;
        schemaOptions = rest;
        if (requestedPolicy !== undefined) nextPolicy = normalizeDispatchPolicy(requestedPolicy);
        verifyInputs = requestedVerifyInputs;
        expectedOutputHash = requestedExpectedHash;
      }
      const checked = validateUpdateOptions(schemaOptions, schema);
      const next = identifyComputeProgram(nextDescriptor, platform);
      const extras = { dispatchPolicy: nextPolicy ?? activePlan.policy, verifyInputs, expectedOutputHash };
      if (!(next instanceof Promise)) return replace(next, checked, started, extras);

      // Web Crypto computes the identity asynchronously. Reserve the program
      // before yielding so the revision and approved edit stay bound together.
      state = 'updating';
      active = next.then((resolved) => replace(resolved, checked, started, extras))
        .finally(finishUpdate);
      return active;
    },
    close() {
      if (closePromise) return closePromise;
      closed = true;
      closePromise = (async () => {
        if (active) { try { await active; } catch { /* Run owns its failure. */ } }
        release();
      })();
      return closePromise;
    },
  });
  function assertIdle(operation) {
    assertReady();
    if (active || owner.readers) {
      throw programError('DOE_PROGRAM_BUSY', `program.${operation}`, 'idle program',
        'operation in progress');
    }
  }

  function finishUpdate() {
    active = null;
    if (!closed) state = 'ready';
  }

  function replace(next, checked, started, extras = {}) {
    if (closed || loss.info || native?.isLost()) {
      throw programError('DOE_PROGRAM_INVALIDATED', 'program.update', 'open live program', state);
    }
    authorizeUpdate(identity, next, owner, revision, checked, schema);
    if (next.programHash === identity.programHash) return Promise.resolve(api);
    state = 'updating';
    const replacement = buildComputeProgram(platform, device, next, {
      execution,
      gpuTiming,
      readback: readbackMode,
      dispatchPolicy: extras.dispatchPolicy ?? activePlan.policy,
    }, started, resources).then(async (prepared) => {
      if (closed) {
        await prepared.close();
        throw programError('DOE_PROGRAM_INVALIDATED', 'program.update', 'open program',
          'closed during update');
      }
      if (extras.verifyInputs !== undefined) {
        let probe;
        try {
          probe = await prepared.run(extras.verifyInputs);
        } catch (error) {
          try { await prepared.close(); } catch { /* Preserve probe failure. */ }
          throw error;
        }
        if (extras.expectedOutputHash && probe.receipt.outputHash !== extras.expectedOutputHash) {
          await prepared.close();
          throw programError('DOE_PROGRAM_POLICY_REJECTED', 'program.update',
            extras.expectedOutputHash, probe.receipt.outputHash);
        }
      }
      if (closed || loss.info || native?.isLost()) {
        await prepared.close();
        throw programError('DOE_PROGRAM_INVALIDATED', 'program.update', 'open program',
          closed ? 'closed during update' : 'device lost during update');
      }
      closed = true;
      release();
      return prepared;
    });
    if (active) return replacement;
    active = replacement.finally(finishUpdate);
    return active;
  }

  return api;
}

async function prepareProgram(platform, device, descriptor, options) {
  const started = platform.now();
  let schemaOptions = options;
  let dispatchPolicy;
  if (options && typeof options === 'object' && !Array.isArray(options) && Object.hasOwn(options, 'dispatchPolicy')) {
    const { dispatchPolicy: requestedPolicy, ...rest } = options;
    dispatchPolicy = normalizeDispatchPolicy(requestedPolicy);
    schemaOptions = rest;
  }
  const settings = validateProgramOptions(schemaOptions, platform.schema);
  const identity = await identifyComputeProgram(descriptor, platform);
  return buildComputeProgram(platform, device, identity,
    dispatchPolicy ? { ...settings, dispatchPolicy } : settings, started);
}

function planProgram(value, schema) {
  return compileComputeProgram(normalizeComputeProgram(value, schema), schema);
}

export { identifyComputeProgram, planProgram, prepareProgram };
