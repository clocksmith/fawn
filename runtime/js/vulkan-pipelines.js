// Pipelines and the shader modules they are made from. Drivers compile when the pipeline is made, so that step can also
// run on another thread.
import { NativeJobs } from './native-jobs.js';
import { BIND_POINT, RESULT } from './vulkan-constants.js';
import { renderWords } from './vulkan-render-pipeline.js';
import { generateSPIRV } from './wgsl-spirv.js';

const encoder = new TextEncoder();
const encodedNames = new Map(); // the generator uses one name, so encoding it for every pipeline is waste

/** Entry point names as one block of zero-terminated strings. */
function entryPointNames(shaders) {
  const names = shaders.map(({ entryPoint }) => `${entryPoint}\0`).join('');
  let bytes = encodedNames.get(names);
  if (bytes === undefined) {
    bytes = encoder.encode(names);
    encodedNames.set(names, bytes);
  }
  return bytes;
}

class VulkanPipelines {
  /** `clampsDepth`: the device can clamp depth and clip it, or not, independently. */
  constructor(queue, formats, clampsDepth) {
    this.objects = queue.objects;
    this.native = queue.native;
    this.formats = formats;
    this.clampsDepth = clampsDepth;
    this.jobs = new NativeJobs(this.native, queue);
  }

  createCompute(descriptor) { return this.make(this.computeRequest(descriptor)); }
  createComputeLater(descriptor) { return this.makeLater(this.computeRequest(descriptor)); }
  createRender(descriptor) { return this.make(this.renderRequest(descriptor)); }
  createRenderLater(descriptor) { return this.makeLater(this.renderRequest(descriptor)); }

  computeRequest({ layout, compute }) {
    return { kind: BIND_POINT.COMPUTE, layout, stages: [compute], describe: ([shader]) => Uint32Array.of(layout.slot, shader) };
  }

  renderRequest(descriptor) {
    const { layout, vertex, fragment } = descriptor;
    return {
      kind: BIND_POINT.GRAPHICS,
      layout,
      stages: fragment ? [vertex.stage, fragment.stage] : [vertex.stage],
      describe: ([vertexShader, fragmentShader = 0]) => renderWords(descriptor, vertexShader, fragmentShader, this.formats, this.clampsDepth),
    };
  }

  make(request) {
    const shaders = [];
    try {
      const input = this.prepare(request, shaders);
      return this.publish(request, (slot) => this.native.pipeline(slot, ...input));
    } finally {
      this.release(shaders);
    }
  }

  async makeLater(request) {
    const shaders = [];
    try {
      const input = this.prepare(request, shaders);
      await this.jobs.wait(shaders, () => this.native.pipeline_later(...input));
      const job = this.jobs.take(shaders);
      return this.publish(request, (slot) => (job ? this.native.pipeline_made(job, slot) : this.native.pipeline(slot, ...input)));
    } finally {
      this.release(shaders);
    }
  }

  /** Compile the stages into `shaders`, and return what the native calls take. */
  prepare({ kind, stages, describe }, shaders) {
    for (const stage of stages) shaders.push(this.shader(stage));
    const words = describe(shaders.map(({ slot }) => slot));
    const names = entryPointNames(shaders);
    return [kind, words, words.length, names, names.length];
  }

  shader(stage) {
    const { spirv, entryPoint } = generateSPIRV(stage.module, stage);
    return { slot: this.publishSlot((slot) => this.native.shader(slot, spirv, spirv.length)), entryPoint };
  }

  publish({ layout }, create) { return { slot: this.publishSlot(create), layout }; }

  publishSlot(create) {
    const { objects } = this;
    const slot = objects.take();
    const result = create(slot);
    if (result === RESULT.SUCCESS) return slot;
    objects.giveBack(slot);
    throw objects.failure(result);
  }

  /** The modules can go as soon as the pipeline exists. */
  release(shaders) { for (const { slot } of shaders) this.objects.destroy(slot); }
}

export { VulkanPipelines };
