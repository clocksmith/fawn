// Snapshot simulation textures through ordinary WebGPU copies.
const DREAMVISION_PING_PONG_FIELDS = ['velocity', 'pressure', 'dye'];
const DREAMVISION_SINGLE_FIELDS = ['divergence', 'curl'];

// Read face first, then its back face, in a stable order shared by both adapters.
const dreamvisionCheckpointTextures = ({ fields }, includeOverwritten = true) => [
  ...DREAMVISION_PING_PONG_FIELDS.flatMap(name => {
    const { textures, readFace } = fields[name];
    return includeOverwritten ? [textures[readFace], textures[readFace ^ 1]] : [textures[readFace]];
  }),
  ...(includeOverwritten ? DREAMVISION_SINGLE_FIELDS.map(name => fields[name]) : []),
];

/** Keep the original frozen until every preview using its checkpoint is released. */
const createDreamvisionWebGpuState = (device, { policy = 'full' } = {}) => {
  if (!['full', 'selective'].includes(policy)) {
    throw new Error('Dreamvision copy policy must be full or selective.');
  }
  const TEXEL_BYTES = Object.freeze({ rgba32float: 16, r32float: 4 });
  // The first step overwrites each back face, divergence and curl.
  const includeOverwritten = policy === 'full';
  const checkpoints = new WeakMap();
  let totalCommands = 0;
  let totalBytes = 0;

  return {
    // The runner holds the original read-only for the whole review. A checkpoint
    // retains these texture references in logical read/write order.
    save(surface) {
      const checkpoint = {};
      checkpoints.set(checkpoint, {
        textures: dreamvisionCheckpointTextures(surface, includeOverwritten),
        gravity: surface.gravity,
      });
      return checkpoint;
    },

    restore(checkpoint, candidate) {
      const snapshot = checkpoints.get(checkpoint);
      if (!snapshot) throw new Error('Dreamvision checkpoint is unavailable.');
      const encoder = device.createCommandEncoder();
      let commands = 0;
      let bytes = 0;
      const copy = (source, target) => {
        if (source === target) throw new Error('Dreamvision requires isolated preview textures.');
        const texelBytes = TEXEL_BYTES[source.format];
        if (!texelBytes) throw new Error('Unexpected Dreamvision texture format: ' + source.format);
        commands++;
        bytes += source.width * source.height * texelBytes;
        encoder.copyTextureToTexture({ texture: source }, { texture: target },
          [source.width, source.height]);
      };
      const destinations = dreamvisionCheckpointTextures(candidate, includeOverwritten);
      snapshot.textures.forEach((source, index) => copy(source, destinations[index]));
      device.queue.submit([encoder.finish()]);
      totalCommands += commands;
      totalBytes += bytes;
      candidate.setGravity(snapshot.gravity);
    },

    // Source extents count submitted texel payloads. GPU memory is independent.
    stats() {
      return { commands: totalCommands, bytes: totalBytes };
    },

    release(checkpoint) {
      checkpoints.delete(checkpoint);
    },
  };
};
