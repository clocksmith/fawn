// Dreamvision state adapter for a device-bound Fawn checkpoint binding.
// The binding checks device ownership, validates the full texture set, and
// resolves capture and restore only after the associated GPU work completes.
const createDreamvisionDoeState = (device, bridge) => {
  const pending = new WeakMap();
  const sameShape = (source, target) => source.width === target.width
    && source.height === target.height
    && source.format === target.format;

  if (!bridge || !['capture', 'restore', 'release'].every(name =>
    typeof bridge[name] === 'function')) {
    throw new TypeError('Dreamvision requires a device-bound checkpoint binding.');
  }

  return {
    async save(original) {
      const sources = dreamvisionCheckpointTextures(original);
      const gravity = original.gravity;
      const handle = await bridge.capture(device, sources);
      if (!handle || typeof handle !== 'object') {
        throw new Error('Dreamvision checkpoint capture failed.');
      }
      const checkpoint = {};
      pending.set(checkpoint, { handle, sources, gravity });
      return checkpoint;
    },

    async restore(checkpoint, candidate) {
      const snapshot = pending.get(checkpoint);
      if (!snapshot) throw new Error('Dreamvision checkpoint is unavailable.');
      const destinations = dreamvisionCheckpointTextures(candidate);
      const sources = new Set(snapshot.sources);
      if (new Set(destinations).size !== destinations.length
          || destinations.some((texture, index) =>
            sources.has(texture) || !sameShape(snapshot.sources[index], texture))) {
        throw new Error('Dreamvision requires distinct preview textures with matching shapes.');
      }
      await bridge.restore(device, snapshot.handle, destinations);
      candidate.setGravity(snapshot.gravity);
    },

    async release(checkpoint) {
      const snapshot = pending.get(checkpoint);
      if (!snapshot) return;
      pending.delete(checkpoint);
      await bridge.release(device, snapshot.handle);
    },
  };
};

const DREAMVISION_CHECKPOINT_IDS = new WeakMap();

// Bind only a device whose compiled queue exposes Metal texture checkpoints.
const createFawnDreamvisionCheckpointBridge = (device) => {
  const queue = device.queue;
  if (queue?.fawnTextureCheckpointVersion !== 1
      || typeof queue.fawnTextureCheckpoint !== 'function') return null;

  const CAPTURE = 1;
  const RESTORE = 2;
  const RELEASE = 3;
  const MAX_TOKEN = 0xffff_ffff;
  const filters = ['internal', 'out-of-memory', 'validation'];
  const tokens = new WeakMap();

  async function run(operation, token, textures) {
    for (const filter of filters) device.pushErrorScope(filter);
    // Collect GPU errors independently of the work-done promise. The latter
    // can succeed after a validation refusal on the same queue.
    let completion;
    try {
      completion = queue.fawnTextureCheckpoint(operation, token, textures);
    } catch (error) {
      completion = Promise.reject(error);
    }
    const errors = Promise.all(filters.map(() => device.popErrorScope()));
    const [settled, reported] = await Promise.allSettled([completion, errors]);
    if (settled.status === 'rejected') throw settled.reason;
    if (reported.status === 'rejected') throw reported.reason;
    const failure = reported.value.find(error => error !== null);
    if (failure) throw new Error(failure.message);
  }

  function assertOwner(owner) {
    if (device !== owner) throw new Error('Dreamvision checkpoint uses a different device.');
  }

  return {
    async capture(owner, textures) {
      assertOwner(owner);
      await queue.onSubmittedWorkDone();
      const last = DREAMVISION_CHECKPOINT_IDS.get(device) ?? 0;
      if (last === MAX_TOKEN) throw new Error('Dreamvision checkpoint IDs are exhausted.');
      const token = last + 1;
      DREAMVISION_CHECKPOINT_IDS.set(device, token);
      try {
        await run(CAPTURE, token, textures);
      } catch (error) {
        await run(RELEASE, token, []).catch(() => {});
        throw error;
      }
      const checkpoint = Object.freeze({});
      tokens.set(checkpoint, token);
      return checkpoint;
    },

    async restore(owner, checkpoint, textures) {
      assertOwner(owner);
      const token = tokens.get(checkpoint);
      if (token === undefined) throw new Error('Dreamvision checkpoint is unavailable.');
      await run(RESTORE, token, textures);
    },

    async release(owner, checkpoint) {
      assertOwner(owner);
      const token = tokens.get(checkpoint);
      if (token === undefined) return;
      tokens.delete(checkpoint);
      await run(RELEASE, token, []);
    },
  };
};
