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
