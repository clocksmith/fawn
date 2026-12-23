// Highest and lowest vertex index of an indexed draw, so that no draw can fetch outside its vertex buffers.
//
// Metal does not check vertex fetches. Index buffers are in shared memory, so the processor can scan them. A result is
// kept until the buffer changes.
const INDEX_BYTES = Object.freeze({ uint16: 2, uint32: 4 });
const RESTART = Object.freeze({ uint16: 0xffff, uint32: 0xffffffff });
const MAX_RANGES = 64; // per buffer

/** `{ low, high }` of `count` indices, with `low > high` when a strip holds only restarts. */
function indexRange(native, buffer, format, offset, count, isStrip) {
  if (buffer.rangesVersion !== buffer.version) {
    buffer.ranges = new Map();
    buffer.rangesVersion = buffer.version;
  }
  const key = `${format}/${offset}/${count}/${isStrip}`;
  let range = buffer.ranges.get(key);
  if (!range) {
    range = scan(native, buffer, format, offset, count, isStrip);
    if (buffer.ranges.size >= MAX_RANGES) buffer.ranges.delete(buffer.ranges.keys().next().value);
    buffer.ranges.set(key, range);
  }
  return range;
}

function scan(native, buffer, format, offset, count, isStrip) {
  const bytes = new Uint8Array(count * INDEX_BYTES[format]);
  native.read(buffer.handle, offset, bytes, bytes.length);
  const indices = format === 'uint16' ? new Uint16Array(bytes.buffer) : new Uint32Array(bytes.buffer);
  const restart = isStrip ? RESTART[format] : -1;
  let low = Infinity, high = -1;
  for (let i = 0; i < count; i++) {
    const index = indices[i];
    if (index === restart) continue;
    if (index < low) low = index;
    if (index > high) high = index;
  }
  return { low, high };
}

export { INDEX_BYTES, indexRange };
