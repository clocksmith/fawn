// Decides where barriers go. Work between two barriers is one epoch. Every barrier makes all earlier writes visible to
// everything after it, so a resource needs another one only when it was used in a conflicting way in this epoch.
import { ACCESS, STAGE } from './vulkan-constants.js';
import { OP } from './vulkan-stream.js';

class VulkanTracker {
  constructor(stream) {
    this.stream = stream;
    this.epoch = 1; // resources start at 0
    this.stages = 0; // stages that ran in this epoch
    this.access = 0; // kinds of writes in this epoch
    this.hasHostReads = false; // the CPU will read something written since the last submission
  }

  conflicts(resource, isWritten) {
    return resource.writeEpoch === this.epoch || (isWritten && resource.readEpoch === this.epoch);
  }

  /** Record a use after its conflicts are settled. `access` is the kind of write, or 0. */
  mark(resource, stage, access) {
    this.stages |= stage;
    if (access) {
      this.access |= access;
      resource.writeEpoch = this.epoch;
      if (resource.isHostRead) this.hasHostReads = true;
    } else resource.readEpoch = this.epoch;
  }

  /** One use that is a scope of its own, such as one side of a copy. */
  use(resource, stage, access) {
    if (this.conflicts(resource, access !== 0)) this.barrier();
    this.mark(resource, stage, access);
  }

  /** Both sides of a copy. Settling them one by one would leave the read in the epoch before the write's barrier. */
  copy(source, target) {
    if (this.conflicts(source, false) || this.conflicts(target, true)) this.barrier();
    this.mark(source, STAGE.TRANSFER, 0);
    this.mark(target, STAGE.TRANSFER, ACCESS.TRANSFER_WRITE);
  }

  barrier() {
    this.stream.four(
      OP.BARRIER,
      this.stages || STAGE.TOP,
      this.access,
      STAGE.ALL_COMMANDS,
      ACCESS.MEMORY_READ | ACCESS.MEMORY_WRITE
    );
    this.begin();
  }

  /** Start an epoch after a barrier recorded elsewhere. */
  begin() {
    this.epoch++;
    this.stages = 0;
    this.access = 0;
  }

  /** Make device writes visible to the CPU at the end of a submission. */
  finish() {
    if (!this.hasHostReads) return;
    this.hasHostReads = false;
    this.stream.four(OP.BARRIER, STAGE.ALL_COMMANDS, ACCESS.MEMORY_WRITE, STAGE.HOST, ACCESS.HOST_READ);
  }

  /** Barriers of a recording that was thrown away never happened, so put in one that covers them all. */
  recover() {
    this.stages = STAGE.ALL_COMMANDS;
    this.access = ACCESS.MEMORY_WRITE;
    this.barrier();
  }
}

export { VulkanTracker };
