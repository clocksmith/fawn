// Compiled commands that are submitted many times.
//
// A recording has a Vulkan command buffer of its own, between two full barriers. The first lets it see everything done
// before it, and the last lets everything after it see what it did. So it can run between any other work, and the
// tracker does not need to know what it uses. Running it again costs one native call.
import { COMMAND, DRIVER_ERROR, DriverError, commandLength } from './driver-contract.js';
import { ACCESS, STAGE } from './vulkan-constants.js';
import { OP } from './vulkan-stream.js';

const RECORDABLE = new Set([
  'CLEAR_BUFFER', 'COPY_BUFFER_TO_BUFFER', 'RESOLVE_QUERY_SET', 'BEGIN_COMPUTE_PASS', 'END_COMPUTE_PASS',
  'SET_COMPUTE_PIPELINE', 'SET_BIND_GROUP', 'SET_IMMEDIATES', 'DISPATCH', 'DISPATCH_INDIRECT',
  'PUSH_DEBUG_GROUP', 'POP_DEBUG_GROUP', 'INSERT_DEBUG_MARKER',
].map(name => COMMAND[name]));

function refuse(what) {
  return new DriverError(DRIVER_ERROR.UNSUPPORTED, `The Vulkan driver cannot record ${what} for repeated submission`);
}

/** The queries a recording runs, by set. */
class QueryUse {
  #indices = new Map();

  add(set, index) {
    if (index < 0) return;
    if (!this.#indices.has(set)) this.#indices.set(set, new Set());
    this.#indices.get(set).add(index);
  }

  has(set, index) { return this.#indices.get(set)?.has(index) === true; }

  markRun() {
    for (const [set, indices] of this.#indices) for (const index of indices) set.hasRun[index] = 1;
  }
}

/**
 * Walk the commands once before recording them. Every resource gets its first contents now, in ordinary work, because
 * clearing it inside the recording would clear it on every run.
 */
function prepare(driver, commands, resources, queries) {
  const buffer = used => {
    driver.prepareBuffer(used);
    resources.add(used);
  };
  for (let i = 0; i < commands.length; i += commandLength(commands, i)) {
    const command = commands[i];
    if (!RECORDABLE.has(command)) throw refuse('render passes and texture copies');
    if (command === COMMAND.CLEAR_BUFFER || command === COMMAND.DISPATCH_INDIRECT) buffer(commands[i + 1]);
    else if (command === COMMAND.COPY_BUFFER_TO_BUFFER) {
      buffer(commands[i + 1]);
      buffer(commands[i + 3]);
    } else if (command === COMMAND.SET_BIND_GROUP && commands[i + 2]) {
      const group = commands[i + 2];
      driver.prepareGroup(group);
      for (const used of group.reads) resources.add(used);
      for (const used of group.writes) resources.add(used);
    } else if (command === COMMAND.BEGIN_COMPUTE_PASS && commands[i + 1].timestampWrites) {
      const { querySet, beginningOfPassWriteIndex, endOfPassWriteIndex } = commands[i + 1].timestampWrites;
      queries.add(querySet, beginningOfPassWriteIndex);
      queries.add(querySet, endOfPassWriteIndex);
    } else if (command === COMMAND.RESOLVE_QUERY_SET) {
      const [set, first, count] = commands.slice(i + 1, i + 4);
      // Whether another query has a result can change between two runs, and what to copy is decided only once.
      for (let index = first; index < first + count; index++) {
        if (!queries.has(set, index)) {
          throw refuse('a resolve of queries that it does not write itself');
        }
      }
      buffer(commands[i + 4]);
    }
  }
}

function fullBarrier(stream) {
  stream.four(
    OP.BARRIER,
    STAGE.ALL_COMMANDS,
    ACCESS.MEMORY_WRITE,
    STAGE.ALL_COMMANDS | STAGE.HOST,
    ACCESS.MEMORY_READ | ACCESS.MEMORY_WRITE | ACCESS.HOST_READ
  );
}

class VulkanRecording {
  constructor(driver, commandBuffers) {
    const { queue } = driver, { native, stream, tracker } = queue;
    this.queue = queue;
    this.resources = new Set();
    this.queries = new QueryUse();
    try {
      for (const { commands } of commandBuffers) prepare(driver, commands, this.resources, this.queries);
    } finally {
      driver.buffers.settleZeroing(true); // the clears stay recorded, also when a later command is refused
    }
    // Submit what is recorded so far, so that the stream holds nothing but this recording.
    tracker.barrier();
    queue.flush();
    this.commandBuffer = queue.nextCommandBuffer();
    driver.queries.beginRecording();
    try {
      fullBarrier(stream);
      tracker.begin();
      for (const { commands } of commandBuffers) driver.record(commands);
      fullBarrier(stream);
      queue.objects.check(native.record(this.commandBuffer.slot, stream.words, stream.length));
    } catch (error) {
      this.release();
      throw error;
    } finally {
      stream.length = 0;
      tracker.begin();
      driver.queries.endRecording(false); // no query has run yet
    }
  }

  submit() {
    const { queue } = this;
    queue.submitRecording(this.commandBuffer);
    for (const resource of this.resources) resource.use = queue.submitted;
    this.queries.markRun();
  }

  /** The command buffer is used again for something else once its last run has completed. */
  release() {
    if (this.commandBuffer) this.queue.commandBuffers.push(this.commandBuffer);
    this.commandBuffer = null;
  }
}

export { VulkanRecording };
