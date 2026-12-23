// What a pass has bound, as WebGPU sees it. Both pass encoders of every native driver use it.
const MAX_BIND_GROUPS = 8;
const IMMEDIATE_WORDS = 16;

/** Bind groups and immediates as WebGPU sees them. A version changes whenever its value does. */
class BoundState {
  constructor() {
    this.groups = Array(MAX_BIND_GROUPS).fill(null);
    this.offsets = Array.from({ length: MAX_BIND_GROUPS }, () => []);
    this.versions = Array(MAX_BIND_GROUPS).fill(0);
    this.immediates = new Uint32Array(IMMEDIATE_WORDS);
    this.immediatesVersion = 0;
  }

  setGroup(index, group, commands, first, count) {
    const offsets = this.offsets[index];
    let isSame = group === this.groups[index] && offsets.length === count;
    for (let i = 0; i < count; i++) {
      isSame &&= offsets[i] === commands[first + i];
      offsets[i] = commands[first + i];
    }
    offsets.length = count;
    this.groups[index] = group;
    if (!isSame) this.versions[index]++;
  }

  setImmediates(offset, words) {
    this.immediates.set(words, offset / 4);
    this.immediatesVersion++;
  }

  clear() {
    this.groups.fill(null);
    this.immediates.fill(0);
    this.immediatesVersion++;
  }
}

export { BoundState, IMMEDIATE_WORDS, MAX_BIND_GROUPS };
