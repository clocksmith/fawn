import { ptr } from 'bun:ffi';
const P = 'ptr', U = 'u32', L = 'u64';
const ADDRESS = { 'clamp-to-edge': 0, repeat: 2, 'mirror-repeat': 3 };
const COMPARE = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'];
const copy = { args: [P, P, P, L, U, U, U, U, U], returns: 'void' };
export const metalTextureSignatures = {
  texture: { args: [P, U, U], returns: P }, replace_texture: { args: [P, U, U, P, U], returns: 'void' },
  texture_view: { args: [P], returns: P }, sampler_descriptor: { args: [P, P, 'f32', 'f32'], returns: P },
  buffer_to_texture: copy, texture_to_buffer: copy,
};

export function makeMetalTextures(metal, device, withPool, requirePointer, submitBlit) {
  return {
    createTexture(width, height) {
      const zeros = new Uint8Array(width * height * 4);
      return withPool(() => {
        const image = requirePointer(metal.texture(device, width, height), 'create RGBA8 texture');
        try {
          metal.replace_texture(image, width, height, ptr(zeros), width * 4);
          return { image, views: [] };
        } catch (error) { metal.release(image); throw error; }
      });
    },
    createView(texture) {
      withPool(() => texture.views.push(requirePointer(metal.texture_view(texture.image), 'create texture view')));
    },
    releaseTexture(texture) {
      withPool(() => { for (const view of texture.views) metal.release(view); metal.release(texture.image); });
    },
    createSampler(desc) {
      const fields = Uint32Array.of(ADDRESS[desc.addressModeU], ADDRESS[desc.addressModeV], ADDRESS[desc.addressModeW],
        desc.magFilter === 'linear' ? 1 : 0, desc.minFilter === 'linear' ? 1 : 0,
        desc.mipmapFilter === 'linear' ? 2 : 1, COMPARE.indexOf(desc.compare ?? 'never'),
        Math.min(desc.maxAnisotropy, 16));
      return withPool(() => requirePointer(metal.sampler_descriptor(device, ptr(fields),
        desc.lodMinClamp, desc.lodMaxClamp), 'create sampler'));
    },
    releaseSampler(sampler) { withPool(() => metal.release(sampler)); },
    textureCopy(copy) {
      const { texture, buffer, offset, pitch, x, y, width, height, upload } = copy;
      return submitBlit(blit => {
        const issue = upload ? metal.buffer_to_texture : metal.texture_to_buffer;
        issue(blit, buffer, texture.image, BigInt(offset), pitch, x, y, width, height);
      });
    },
  };
}
