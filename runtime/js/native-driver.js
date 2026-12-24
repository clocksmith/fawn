// What the native drivers share: the DRIVER.md methods that only delegate, and the loop that reads commands.
//
// A subclass sets `queue`, `images`, `copies`, `queries`, `compute` and `render`, and adds the methods that differ.
import { COMMAND, DRIVER_ERROR, DriverError, commandLength } from './driver-contract.js';
import { itemsOf } from './submission-bundle.js';

const TEXEL_BYTES = 4; // about right for most textures, which is enough for `SubmissionBundle.free`
const COMMAND_NAMES = Object.freeze(Object.fromEntries(Object.entries(COMMAND).map(([name, code]) => [code, name])));

class NativeDriver {
  constructor(name, native, device) {
    this.name = name;
    this.native = native;
    this.device = device;
  }

  unsupported(what) { return new DriverError(DRIVER_ERROR.UNSUPPORTED, `The ${this.name} driver does not support ${what} yet`); }

  // === Resources ===

  destroyBuffer(buffer) {
    this.queue.retire(buffer.handle);
    this.queue.bundle.free(buffer.size);
  }

  createRange(size) { return this.native.create_range(size); }
  releaseRange(range) { return this.native.release_range(range); }

  mapBuffer(buffer) { return this.queue.wait(buffer.use, true); }

  readMapped(buffer, offset, target) {
    if (target.length && this.native.read(buffer.handle, offset, target, target.length)) throw this.queue.nativeError();
  }

  unmapBuffer() {} // mapped memory stays mapped

  createTexture(descriptor) { return this.images.createTexture(descriptor); }
  destroyTexture(texture) {
    this.images.destroyTexture(texture);
    this.queue.bundle.free(texture.width * texture.height * texture.depth * texture.slices * TEXEL_BYTES);
  }

  createTextureView(texture, descriptor) { return this.images.createView(texture, descriptor); }
  releaseTextureView(view) { this.images.releaseView(view); }
  createSampler(descriptor) { return this.images.createSampler(descriptor); }

  writeTexture(destination, bytes, layout) {
    this.copies.write(destination, bytes, layout);
    this.queue.limitStaging();
  }

  createQuerySet(descriptor) { return this.queries.create(descriptor); }

  // === Queue ===

  /** Everything that must forget what it recorded when a submission fails. */
  recorders() { return [this.images, this.queries]; }

  submit(commandBuffers) {
    const mark = this.queue.stream.mark(), recorders = this.recorders();
    for (const recorder of recorders) recorder.beginRecording();
    try {
      for (const { commands } of commandBuffers) this.encode(commands);
      this.queries.collect();
      for (const recorder of recorders) recorder.endRecording();
    } catch (error) {
      for (const recorder of recorders) recorder.rollBack();
      this.queue.stream.restore(mark); // none of this submission is recorded
      this.compute.reset();
      this.render.abandon();
      this.queue.refuse(error);
      throw error;
    }
    this.queue.bundle.add(itemsOf(commandBuffers));
  }

  encode(commands) {
    const { compute, render } = this;
    let isRendering = false;
    for (let i = 0; i < commands.length;) {
      if (isRendering) {
        if (commands[i] === COMMAND.END_RENDER_PASS) {
          render.end();
          isRendering = false;
          i++;
        } else i = render.encode(commands, i);
        continue;
      }
      switch (commands[i]) {
        case COMMAND.CLEAR_BUFFER:
          this.clearBuffer(commands[i + 1], commands[i + 2], commands[i + 3]);
          i += 4;
          break;
        case COMMAND.COPY_BUFFER_TO_BUFFER:
          this.copyBuffer(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4], commands[i + 5]);
          i += 6;
          break;
        case COMMAND.COPY_BUFFER_TO_TEXTURE:
        case COMMAND.COPY_TEXTURE_TO_BUFFER: {
          const isUpload = commands[i] === COMMAND.COPY_BUFFER_TO_TEXTURE, copy = commands[i + 1];
          this.touch(copy.buffer, !isUpload);
          this.copies.bufferTexture(isUpload, copy, copy.buffer, copy.offset);
          i += 2;
          break;
        }
        case COMMAND.COPY_TEXTURE_TO_TEXTURE: this.copies.textureTexture(commands[i + 1]); i += 2; break;
        case COMMAND.RESOLVE_QUERY_SET:
          this.touch(commands[i + 4], true);
          this.queries.resolve(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4], commands[i + 5]);
          i += 6;
          break;
        case COMMAND.BEGIN_RENDER_PASS:
          render.begin(commands[i + 1]);
          isRendering = true;
          i += 2;
          break;
        case COMMAND.BEGIN_COMPUTE_PASS:
          compute.begin(this.queries.passSamples(commands[i + 1].timestampWrites));
          i += 2;
          break;
        case COMMAND.END_COMPUTE_PASS: compute.end(); i += 1; break;
        case COMMAND.SET_COMPUTE_PIPELINE: compute.pipeline = commands[i + 1]; i += 2; break;
        case COMMAND.SET_BIND_GROUP:
          compute.state.setGroup(commands[i + 1], commands[i + 2], commands, i + 4, commands[i + 3]);
          i += 4 + commands[i + 3];
          break;
        case COMMAND.SET_IMMEDIATES: compute.state.setImmediates(commands[i + 1], commands[i + 2]); i += 3; break;
        case COMMAND.DISPATCH: compute.dispatch(commands[i + 1], commands[i + 2], commands[i + 3]); i += 4; break;
        case COMMAND.DISPATCH_INDIRECT: compute.dispatchIndirect(commands[i + 1], commands[i + 2]); i += 3; break;
        case COMMAND.PUSH_DEBUG_GROUP:
        case COMMAND.POP_DEBUG_GROUP:
        case COMMAND.INSERT_DEBUG_MARKER:
          i += commandLength(commands, i);
          break;
        default: throw this.unsupported(`the ${COMMAND_NAMES[commands[i]] ?? commands[i]} command`);
      }
    }
  }

  /** Record that the work being encoded uses a buffer. */
  touch(buffer, isWritten) {
    buffer.use = this.queue.serial;
    if (!isWritten) return;
    buffer.version++;
    buffer.gpuWrite = buffer.use;
  }

  onSubmittedWorkDone() { return this.queue.wait(this.queue.stream.length ? this.queue.serial : this.queue.submitted); }
  close() { return this.queue.close(); }
  diagnostics() { return { ...this.queue.counters, submitted: this.queue.submitted, retired: this.queue.retired.length }; }
}

export { NativeDriver };
