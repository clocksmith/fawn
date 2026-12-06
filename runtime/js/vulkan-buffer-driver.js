import { FEATURE } from './vulkan-formats.js';
import { makeIndirectDrawValidator } from './vulkan-indirect.js';
import { makeVulkanTextures, textureSignatures } from './vulkan-textures.js';
import { makeVulkanComputeDriver, vulkanComputeSignatures } from './vulkan-compute-driver.js';
import { ASPECT, TEXTURE_FORMATS } from './vulkan-formats.js';
import { graphicsSignatures, makeVulkanGraphics } from './vulkan-graphics.js';

const handle = 'u64', out = 'ptr', word = 'u32', result = 'i32', none = 'void';
export const vulkanSignatures = {
  instance: [[out], result], destroy_instance: [[handle], none],
  physical_devices: [[handle, out, out], result], properties: [[handle, out, out], none],
  queue_families: [[handle, out, out], none], queue_family_stride: [[], word],
  queue_family_flags: [[out, word], word], memory_types: [[handle, out], word],
  device: [[handle, word, out], result], destroy_device: [[handle], none], queue: [[handle, word, out], none],
  buffer: [[handle, 'u64', word, out], result], destroy_buffer: [[handle, handle], none],
  requirements: [[handle, handle, out, out], none], allocate: [[handle, 'u64', word, out], result],
  free: [[handle, handle], none], bind: [[handle, handle, handle], result],
  map: [[handle, handle, 'u64', out], result], unmap: [[handle, handle], none],
  pool: [[handle, word, out], result], destroy_pool: [[handle, handle], none],
  command: [[handle, handle, out], result], free_command: [[handle, handle, handle], none],
  begin: [[handle], result], copy: [[handle, handle, handle, 'u64', 'u64', 'u64'], none],
  barrier: [[handle, word, word, word, word], none], end: [[handle], result], fence: [[handle, out], result],
  destroy_fence: [[handle, handle], none], submit: [[handle, handle, handle], result], status: [[handle, handle], result],
  ...vulkanComputeSignatures, ...textureSignatures, ...graphicsSignatures,
};

const VK_SUCCESS = 0, VK_NOT_READY = 1, VK_INCOMPLETE = 5;
const VK_ERROR_DEVICE_LOST = -4;
const QUEUE_GRAPHICS = 1, QUEUE_COMPUTE = 2;
const HOST_VISIBLE_COHERENT = 2 | 4;
// Transfer operations implement initialization and staging for every allocation.
function vulkanBufferUsage(usage) {
  let flags = 1 | 2;
  if (usage & 0x10) flags |= 0x40;  // INDEX
  if (usage & 0x20) flags |= 0x80;  // VERTEX
  if (usage & 0x40) flags |= 0x10;  // UNIFORM
  if (usage & 0x80) flags |= 0x20;  // STORAGE
  if (usage & 0x100) flags |= 0x100; // INDIRECT
  return flags;
}
const TRANSFER_STAGE = 0x1000, HOST_STAGE = 0x4000, COMPUTE_STAGE = 0x800;
const TRANSFER_READ = 0x800, TRANSFER_WRITE = 0x1000, HOST_READ = 0x2000, SHADER_READ = 0x20, SHADER_WRITE = 0x40;
const UNIFORM_READ = 0x8;
// Draw-indirect, vertex input, vertex/fragment shader, early/late fragment tests and color output.
const GRAPHICS_STAGES = 0x2 | 0x4 | 0x8 | 0x80 | 0x100 | 0x200 | 0x400;
const GRAPHICS_WRITES = 0x100 | 0x400; // color and depth-stencil attachment writes
const GRAPHICS_READS = 0x1 | 0x2 | 0x4 | 0x80 | 0x200; // indirect, index, vertex, color and depth-stencil reads
const PROPERTY_WORDS = 24;

function check(status, operation) {
  if (status === VK_SUCCESS) return;
  const error = new Error(`${operation} returned VkResult ${status}`);
  if (status === -1 || status === -2) error.code = 'DOE_JS_OUT_OF_MEMORY';
  throw error;
}

function chooseAdapter(vk, ptr, instance, kind) {
  const count = new Uint32Array(1);
  let devices;
  for (;;) {
    check(vk.physical_devices(instance, ptr(count), null), 'vkEnumeratePhysicalDevices');
    if (!count[0]) throw new Error('No Vulkan physical devices were enumerated');
    devices = new BigUint64Array(count[0]);
    const result = vk.physical_devices(instance, ptr(count), ptr(devices));
    if (result === VK_INCOMPLETE) continue;
    check(result, 'vkEnumeratePhysicalDevices');
    break;
  }
  const available = [];
  for (const gpu of devices.subarray(0, count[0])) {
    const prop = new Uint32Array(PROPERTY_WORDS), name = new Uint8Array(256);
    vk.properties(gpu, ptr(prop), ptr(name));
    const adapterName = new TextDecoder().decode(name.subarray(0, name.indexOf(0)));
    available.push(adapterName);
    const [deviceType, vendorId, deviceId, apiVersion, driverVersion] = prop;
    if (apiVersion < (1 << 22 | 1 << 12)) continue; // SPIR-V 1.3 requires Vulkan 1.1.
    // The Vulkan CPU device type is the only accepted software device. Hardware
    // mode accepts integrated/discrete GPUs and never promotes a virtual device.
    if (kind === 'software' ? deviceType !== 4 : deviceType !== 1 && deviceType !== 2) continue;
    const familyCount = new Uint32Array(1);
    vk.queue_families(gpu, ptr(familyCount), null);
    if (!familyCount[0]) continue;
    const families = new Uint8Array(familyCount[0] * vk.queue_family_stride());
    vk.queue_families(gpu, ptr(familyCount), ptr(families));
    const flags = Array.from({ length: familyCount[0] }, (_, index) => vk.queue_family_flags(ptr(families), index));
    // Prefer one queue that can execute both attachment and compute commands.
    const graphicsFamily = flags.findIndex(value => (value & (QUEUE_GRAPHICS | QUEUE_COMPUTE)) === (QUEUE_GRAPHICS | QUEUE_COMPUTE));
    const family = graphicsFamily >= 0 ? graphicsFamily : flags.findIndex(value => value & QUEUE_COMPUTE);
    if (family < 0) continue;
    const limits = { threads: prop.slice(5, 8), groups: prop.slice(8, 11), invocations: prop[11],
      bindings: prop[12], range: prop[13], sets: prop[14], uniformRange: prop[17], imageDimension2D: Math.min(8192, prop[18]), colorAttachments: prop[21],
      vertexBindings: prop[22] };
    const features = vk.features(gpu);
    return { gpu, family, limits, features, graphics: family === graphicsFamily, info: Object.freeze({ backend: 'vulkan', adapterType: kind,
      adapterName, deviceType, vendorId, deviceId, apiVersion, driverVersion, queueFamily: family }) };
  }
  const error = new Error(`No eligible ${kind} Vulkan 1.1 compute adapter. Enumerated: ${available.join(', ')}`);
  error.code = 'DOE_JS_NO_ADAPTER';
  throw error;
}

export function inspectVulkanAdapter(transport, adapterType) {
  const { vk, ptr } = transport;
  const instance = new BigUint64Array(1);
  try {
    check(vk.instance(ptr(instance)), 'vkCreateInstance');
    return chooseAdapter(vk, ptr, instance[0], adapterType).info;
  } catch (error) {
    if (error.code === 'DOE_JS_NO_ADAPTER') return null;
    throw error;
  } finally {
    if (instance[0]) vk.destroy_instance(instance[0]);
    transport.close();
  }
}

export function openVulkanBufferDriver(transport, adapterType) {
  const { vk, ptr } = transport;
  function make(name, ...args) {
    const output = new BigUint64Array(1);
    check(vk[name](...args, ptr(output)), name);
    if (!output[0]) throw new Error(`Vulkan ${name} returned a null handle`);
    return output[0];
  }
  let instance, device, pool, closing;
  // Driver objects in creation order. Each is destroyed once no submission or holder retains it.
  const owned = new Map(), holds = new Map(), pending = new Set(), inflight = new Set();
  const lifetime = {
    own(object, destroy) { owned.set(object, destroy); return object; },
    acquire(object) { holds.set(object, (holds.get(object) ?? 0) + 1); },
    releaseHold(object) {
      const count = holds.get(object) - 1;
      if (count > 0) { holds.set(object, count); return; }
      holds.delete(object);
      if (pending.delete(object)) lifetime.retire(object);
    },
    retire(object) {
      if (holds.has(object)) { pending.add(object); return; }
      const destroy = owned.get(object);
      if (!owned.delete(object)) return;
      destroy();
    },
  };
  function destroyAll() {
    // Dependents are created after their dependencies, so reverse creation order is safe.
    const objects = [...owned].reverse();
    owned.clear();
    pending.clear();
    holds.clear();
    let failure;
    for (const [, destroy] of objects) {
      try { destroy(); } catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
  }
  function close() {
    if (closing) return closing;
    const finish = () => {
      try { if (device) destroyAll(); } finally {
        if (pool) vk.destroy_pool(device, pool);
        if (device) vk.destroy_device(device);
        if (instance) vk.destroy_instance(instance);
        transport.close();
      }
    };
    closing = inflight.size ? Promise.allSettled([...inflight]).then(finish) : (finish(), Promise.resolve());
    return closing;
  }
  try {
    if (!['software', 'hardware'].includes(adapterType)) throw new TypeError('Choose adapterType software or hardware');
    instance = make('instance');
    const adapter = chooseAdapter(vk, ptr, instance, adapterType);
    const memoryFlags = new Uint32Array(32);
    const memoryCount = vk.memory_types(adapter.gpu, ptr(memoryFlags));
    const robustIndex = Boolean(vk.device_robust && (adapter.features & FEATURE.robustBufferAccess2));
    device = make(robustIndex ? 'device_robust' : 'device', adapter.gpu, adapter.family);
    const queueOut = new BigUint64Array(1);
    vk.queue(device, adapter.family, ptr(queueOut));
    const queue = queueOut[0];
    if (!queue) throw new Error('Vulkan device returned no queue');
    pool = make('pool', device, adapter.family);

    function destroyBuffer(item) {
      if (item.mapping) vk.unmap(device, item.memory);
      if (item.buffer) vk.destroy_buffer(device, item.buffer);
      if (item.memory) vk.free(device, item.memory);
    }
    function allocate(length, usage = 0) {
      const item = { capacity: length, usage };
      try {
        item.buffer = make('buffer', device, BigInt(length), vulkanBufferUsage(usage));
        const size = new BigUint64Array(1), bits = new Uint32Array(1);
        vk.requirements(device, item.buffer, ptr(size), ptr(bits));
        const type = memoryFlags.subarray(0, memoryCount).findIndex((flags, i) =>
          (bits[0] & (1 << i)) && (flags & HOST_VISIBLE_COHERENT) === HOST_VISIBLE_COHERENT);
        if (type < 0) throw new Error('Vulkan buffer requires host-visible coherent memory');
        item.memory = make('allocate', device, size[0], type);
        check(vk.bind(device, item.buffer, item.memory), 'vkBindBufferMemory');
        item.mapping = make('map', device, item.memory, BigInt(length));
        transport.zero(item.mapping, length);
        return lifetime.own(item, () => destroyBuffer(item));
      } catch (error) { destroyBuffer(item); throw error; }
    }
    // Synchronous prefix issues the submit before the next batch uses the queue.
    let nativeSubmissions = 0;
    async function runCommand(record, didSubmit) {
      const command = make('command', device, pool);
      let fence;
      try {
        check(vk.begin(command), 'vkBeginCommandBuffer');
        record(command);
        check(vk.end(command), 'vkEndCommandBuffer');
        fence = make('fence', device);
        check(vk.submit(queue, command, fence), 'vkQueueSubmit');
        nativeSubmissions++;
        didSubmit?.();
        let pollError;
        for (;;) {
          const status = vk.status(device, fence);
          if (status === VK_SUCCESS || status === VK_ERROR_DEVICE_LOST) {
            check(pollError ?? status, 'vkGetFenceStatus');
            break;
          }
          // A transient host or device allocation error cannot retire work
          // already submitted. Retain its command and fence until completion.
          if (status !== VK_NOT_READY) pollError ??= status;
          await new Promise(resolve => setTimeout(resolve, 1));
        }
      } finally {
        if (fence) vk.destroy_fence(device, fence);
        vk.free_command(device, pool, command);
      }
    }
    const supportsRenderPass = Boolean(adapter.graphics);
    const stages = TRANSFER_STAGE | COMPUTE_STAGE | (supportsRenderPass ? GRAPHICS_STAGES : 0);
    const writes = TRANSFER_WRITE | SHADER_WRITE | (supportsRenderPass ? GRAPHICS_WRITES : 0);
    const reads = TRANSFER_READ | SHADER_READ | UNIFORM_READ | HOST_READ | (supportsRenderPass ? GRAPHICS_READS : 0);
    function barrier(command) {
      vk.barrier(command, stages, stages | HOST_STAGE, writes, reads | writes);
    }
    const context = { vk, ptr, device, gpu: adapter.gpu, limits: adapter.limits, features: adapter.features,
      graphics: supportsRenderPass, memoryFlags: memoryFlags.subarray(0, memoryCount), make, check, barrier, lifetime };
    if (!(adapter.features & 1)) throw new Error('Vulkan adapter lacks robustBufferAccess');
    const textures = makeVulkanTextures(context);
    const { recordDispatch, ...compute } = makeVulkanComputeDriver({ ...context, textures });
    const indirect = makeIndirectDrawValidator({ vk, transport, allocate, compute, recordDispatch, barrier });
    let emptyDrawBuffer;
    const graphics = makeVulkanGraphics({ ...context, textures, checkedIndexBounds: indirect.indexBounds,
      emptyDrawBuffer: () => emptyDrawBuffer ??= allocate(4, 0x10 | 0x20) });
    async function submitCommands(commands) {
      const initialized = new Set();
      const descriptorPools = [];
      const indirectBuffers = [];
      const transient = [];
      const used = new Set();
      let submitted = false;
      const run = runCommand(command => {
        for (const operation of commands) {
          if (operation.renderPass) {
            if (!supportsRenderPass) throw new Error('Render passes need a graphics queue');
            const pass = indirect.prepare(command, operation.renderPass, descriptorPools, used, initialized, indirectBuffers);
            graphics.recordRenderPass(command, pass, initialized, transient, used);
          } else if (operation.textureCopy) {
            used.add(operation.textureCopy.texture);
            used.add(operation.textureCopy.buffer);
            textures.record(command, operation.textureCopy, initialized);
          } else if (operation.dispatch) {
            recordDispatch(command, operation.dispatch, descriptorPools, used, initialized);
          } else {
            for (const { src, dst, srcOffset, dstOffset, length } of operation.copies) {
              used.add(src);
              used.add(dst);
              vk.copy(command, src.buffer, dst.buffer, BigInt(srcOffset), BigInt(dstOffset), BigInt(length));
              barrier(command);
            }
          }
        }
      }, () => {
        for (const texture of initialized) texture.initialized = true;
        // Submitted objects outlive release requests until this fence signals.
        for (const object of used) lifetime.acquire(object);
        submitted = true;
      });
      inflight.add(run);
      try {
        await run;
      } finally {
        inflight.delete(run);
        for (const { framebuffer, pass } of transient) {
          if (framebuffer) vk.destroy_framebuffer(device, framebuffer);
          vk.destroy_render_pass(device, pass);
        }
        for (const descriptors of descriptorPools) vk.destroy_descriptor_pool(device, descriptors);
        for (const buffer of indirectBuffers) lifetime.retire(buffer);
        if (submitted) for (const object of used) lifetime.releaseHold(object);
      }
    }
    const own = (create, destroy) => (...args) => {
      const object = create(...args);
      return lifetime.own(object, () => destroy(object));
    };
    return Object.freeze({ supportsIndexedIndirect: Boolean(transport.supportsIndexedIndirect || robustIndex), name: 'vulkan', info: adapter.info, supportsRenderPass, allocate, release: lifetime.retire,
      close, submitCommands, diagnostics: () => ({ nativeSubmissions, retained: owned.size }), ...compute,
      createTexture: own(textures.createTexture, textures.releaseTexture), releaseTexture: lifetime.retire,
      colorTransferBytes(format) {
        const info = Object.hasOwn(TEXTURE_FORMATS, format) && TEXTURE_FORMATS[format];
        // This path uses four-byte-aligned Vulkan buffer/image transfers.
        return info && info.aspects === ASPECT.COLOR && info.bytes >= 4 ? info.bytes : 0;
      },
      createView: textures.createView,
      createSampler: own(textures.createSampler, textures.releaseSampler), releaseSampler: lifetime.retire,
      createBindGroupLayout: graphics.createBindGroupLayout, createPipelineLayout: graphics.createPipelineLayout,
      createBindGroup: graphics.createBindGroup, releaseBindGroupLayout: lifetime.retire,
      releasePipelineLayout: lifetime.retire, releaseBindGroup: lifetime.retire,
      ...(supportsRenderPass && { createRenderPipeline: graphics.createRenderPipeline,
        releaseRenderPipeline: lifetime.retire }),
      write(item, offset, data) { transport.write(item.mapping, offset, data, item.capacity); },
      read(item, offset, length) { return transport.read(item.mapping, offset, length, item.capacity); },
    });
  } catch (error) { close(); throw error; }
}
