import { makeVulkanComputeDriver, vulkanComputeSignatures } from './vulkan-compute-driver.js';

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
  ...vulkanComputeSignatures,
};

const VK_SUCCESS = 0, VK_NOT_READY = 1, VK_INCOMPLETE = 5;
const VK_ERROR_DEVICE_LOST = -4;
const QUEUE_COMPUTE = 2;
const HOST_VISIBLE_COHERENT = 2 | 4;
const BUFFER_TRANSFER_AND_STORAGE = 1 | 2 | 0x20;
const TRANSFER_STAGE = 0x1000, HOST_STAGE = 0x4000, COMPUTE_STAGE = 0x800;
const TRANSFER_READ = 0x800, TRANSFER_WRITE = 0x1000, HOST_READ = 0x2000, SHADER_READ = 0x20, SHADER_WRITE = 0x40;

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
    const prop = new Uint32Array(15), name = new Uint8Array(256);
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
    for (let family = 0; family < familyCount[0]; family++) {
      if (vk.queue_family_flags(ptr(families), family) & QUEUE_COMPUTE) {
        const limits = { threads: prop.slice(5, 8), groups: prop.slice(8, 11), invocations: prop[11],
          bindings: prop[12], range: prop[13], sets: prop[14] };
        return { gpu, family, limits, info: Object.freeze({ backend: 'vulkan', adapterType: kind,
          adapterName, deviceType, vendorId, deviceId, apiVersion, driverVersion, queueFamily: family }) };
      }
    }
  }
  throw new Error(`No eligible ${kind} Vulkan 1.1 compute adapter. Enumerated: ${available.join(', ')}`);
}

export function openVulkanBufferDriver(transport, adapterType) {
  const { vk, ptr } = transport;
  function make(name, ...args) {
    const output = new BigUint64Array(1);
    check(vk[name](...args, ptr(output)), name);
    if (!output[0]) throw new Error(`Vulkan ${name} returned a null handle`);
    return output[0];
  }
  let instance, device, pool, closed = false;
  function close() {
    if (closed) return;
    closed = true;
    if (pool) vk.destroy_pool(device, pool);
    if (device) vk.destroy_device(device);
    if (instance) vk.destroy_instance(instance);
    transport.close();
  }
  try {
    if (!['software', 'hardware'].includes(adapterType)) throw new TypeError('Choose adapterType software or hardware');
    instance = make('instance');
    const adapter = chooseAdapter(vk, ptr, instance, adapterType);
    const memoryFlags = new Uint32Array(32);
    const memoryCount = vk.memory_types(adapter.gpu, ptr(memoryFlags));
    device = make('device', adapter.gpu, adapter.family);
    const queueOut = new BigUint64Array(1);
    vk.queue(device, adapter.family, ptr(queueOut));
    const queue = queueOut[0];
    if (!queue) throw new Error('Vulkan device returned no queue');
    pool = make('pool', device, adapter.family);

    function release(item) {
      if (item.mapping) vk.unmap(device, item.memory);
      if (item.buffer) vk.destroy_buffer(device, item.buffer);
      if (item.memory) vk.free(device, item.memory);
    }
    function allocate(length) {
      const item = {};
      try {
        item.buffer = make('buffer', device, BigInt(length), BUFFER_TRANSFER_AND_STORAGE);
        const size = new BigUint64Array(1), bits = new Uint32Array(1);
        vk.requirements(device, item.buffer, ptr(size), ptr(bits));
        const type = memoryFlags.subarray(0, memoryCount).findIndex((flags, i) =>
          (bits[0] & (1 << i)) && (flags & HOST_VISIBLE_COHERENT) === HOST_VISIBLE_COHERENT);
        if (type < 0) throw new Error('Vulkan buffer requires host-visible coherent memory');
        item.memory = make('allocate', device, size[0], type);
        check(vk.bind(device, item.buffer, item.memory), 'vkBindBufferMemory');
        item.mapping = make('map', device, item.memory, BigInt(length));
        transport.zero(item.mapping, length);
        return item;
      } catch (error) { release(item); throw error; }
    }
    // Synchronous prefix issues the submit before the next batch uses the queue.
    let nativeSubmissions = 0;
    async function runCommand(record) {
      const command = make('command', device, pool);
      let fence;
      try {
        check(vk.begin(command), 'vkBeginCommandBuffer');
        record(command);
        check(vk.end(command), 'vkEndCommandBuffer');
        fence = make('fence', device);
        check(vk.submit(queue, command, fence), 'vkQueueSubmit');
        nativeSubmissions++;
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
    function barrier(command) {
      vk.barrier(command, TRANSFER_STAGE | COMPUTE_STAGE, TRANSFER_STAGE | COMPUTE_STAGE | HOST_STAGE,
        TRANSFER_WRITE | SHADER_WRITE, TRANSFER_READ | TRANSFER_WRITE | SHADER_READ | SHADER_WRITE | HOST_READ);
    }
    const { recordDispatch, ...compute } = makeVulkanComputeDriver(vk, ptr, device, adapter.limits, make, check, barrier);
    async function submitCommands(commands) {
      const descriptorPools = [];
      try {
        await runCommand(command => {
          for (const operation of commands) {
            if (operation.dispatch) {
              recordDispatch(command, operation.dispatch, descriptorPools);
            } else {
              for (const { src, dst, srcOffset, dstOffset, length } of operation.copies) {
                vk.copy(command, src.buffer, dst.buffer, BigInt(srcOffset), BigInt(dstOffset), BigInt(length));
                barrier(command);
              }
            }
          }
        });
      } finally {
        for (const descriptors of descriptorPools) vk.destroy_descriptor_pool(device, descriptors);
      }
    }
    return Object.freeze({ name: 'vulkan', info: adapter.info, allocate, release, close, submitCommands,
      diagnostics: () => ({ nativeSubmissions }), ...compute,
      write(item, offset, data) { transport.write(item.mapping, offset, data); },
      read(item, offset, length) { return transport.read(item.mapping, offset, length); },
    });
  } catch (error) { close(); throw error; }
}
