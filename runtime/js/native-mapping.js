// A native mapping owns one JS ArrayBuffer. The C ABI additionally permits
// overlapping const views and transient copies into caller-owned memory.
export function nativeMapping(offset, size, writable) {
  return { offset, size, writable, view: null, ranges: [], upload: null, received: 0 };
}

export function admitNativeRange(buffer, offset, size, writable, persistent) {
  const map = buffer.mapping;
  if (!map || buffer.value.mapState !== 'mapped' || (writable && !map.writable)) return false;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset % 8 || size % 4 ||
      offset < map.offset || size < 0 || size > map.size - (offset - map.offset)) return false;
  const end = offset + size;
  if (size && map.ranges.some(range => (writable || range.writable) && offset < range.end && range.offset < end)) {
    return false;
  }
  if (persistent && size) map.ranges.push({ offset, end, writable });
  return true;
}

export function readNativeMapping(buffer, offset, size) {
  const map = buffer.mapping;
  if (!map || buffer.value.mapState !== 'mapped' || !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(size) || offset < 0 || size < 0 || size > map.size - offset) return [0];
  map.view ??= new Uint8Array(buffer.value.getMappedRange(map.offset, map.size));
  return [1, map.view.subarray(offset, offset + size)];
}

export function uploadNativeMapping(buffer, offset, chunk) {
  const map = buffer.mapping;
  if (!map?.writable || !map.view || offset !== map.received || chunk.length > map.size - offset) return 0;
  map.upload ??= new Uint8Array(map.size);
  map.upload.set(chunk, offset);
  map.received += chunk.length;
  return 1;
}

export function unmapNativeBuffer(buffer, commit) {
  const map = buffer.mapping;
  if (commit && map?.writable && map.upload && map.received === map.size) map.view.set(map.upload);
  buffer.mapping = null;
  buffer.value.unmap();
}
