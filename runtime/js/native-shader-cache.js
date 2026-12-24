// Native shader objects by the text they were made from, because pipelines often share them.
const LIMIT = 128;

/** Keeps the ones used last. Pipelines hold no handle of theirs, so one can go as soon as its pipeline is built. */
class ShaderCache {
  constructor(native) {
    this.native = native;
    this.handles = new Map(); // least recently used first
  }

  /** The handle for `key`, or undefined. It stays valid while up to LIMIT - 1 others are added. */
  get(key) {
    const handle = this.handles.get(key);
    if (handle !== undefined) {
      this.handles.delete(key);
      this.handles.set(key, handle);
    }
    return handle;
  }

  add(key, handle) {
    if (this.handles.size >= LIMIT) {
      const [oldest, unused] = this.handles.entries().next().value;
      this.handles.delete(oldest);
      this.native.release(unused);
    }
    this.handles.set(key, handle);
    return handle;
  }
}

export { ShaderCache };
