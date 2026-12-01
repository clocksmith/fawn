// Snapshot simulation textures through ordinary WebGPU copies.
/** Keep the original frozen until every preview using its checkpoint is released. */
const createDreamvisionWebGpuState = (device, { policy = 'full' } = {}) => {
  if (!['full', 'selective'].includes(policy)) {
    throw new Error('Dreamvision copy policy must be full or selective.');
  }
  const PING_PONG_FIELDS = ['velocity', 'pressure', 'dye'];
  const SINGLE_FIELDS = ['divergence', 'curl'];
  const TEXEL_BYTES = Object.freeze({ rgba32float: 16, r32float: 4 });
  const checkpoints = new WeakMap();
  let totalCommands = 0;
  let totalBytes = 0;

  return {
    // The runner holds the original read-only for the whole review. A checkpoint
    // retains these texture references in logical read/write order.
    save(surface) {
      const checkpoint = {};
      const { fields, gravity } = surface;
      const faces = PING_PONG_FIELDS.map(name => {
        const { textures, readFace } = fields[name];
        return [textures[readFace], textures[readFace ^ 1]];
      });
      checkpoints.set(checkpoint, {
        faces,
        singles: SINGLE_FIELDS.map(name => fields[name]),
        gravity,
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
      const { fields } = candidate;
      PING_PONG_FIELDS.forEach((name, index) => {
        const { textures, readFace } = fields[name];
        copy(snapshot.faces[index][0], textures[readFace]);
        if (policy === 'full') copy(snapshot.faces[index][1], textures[readFace ^ 1]);
      });
      // The fixed Dreamvision frame schedule overwrites the other ping-pong
      // faces, divergence and curl before sampling them in the first step.
      if (policy === 'full') {
        SINGLE_FIELDS.forEach((name, index) => copy(snapshot.singles[index], fields[name]));
      }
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
