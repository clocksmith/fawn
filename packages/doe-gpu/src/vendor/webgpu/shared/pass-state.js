// What a pass has set already, so that the Node and the Bun binding can skip calls that change nothing.
// Each update returns whether the native pass must be told.

function updatePassPipelineState(pass, pipelineNative) {
  if (pass._pipeline === pipelineNative) return false;
  pass._pipeline = pipelineNative;
  return true;
}

function immediateBytesEqual(currentData, nextData) {
  if (!currentData || currentData.byteLength !== nextData.byteLength) return false;
  for (let index = 0; index < currentData.byteLength; index += 1) {
    if (currentData[index] !== nextData[index]) return false;
  }
  return true;
}

function updatePassImmediateState(pass, index, data) {
  if (immediateBytesEqual(pass._immediates[index], data)) return false;
  pass._immediates[index] = data.slice();
  return true;
}

function updatePassVertexBufferState(pass, slot, bufferNative, offset, size) {
  const current = pass._vertexBuffers[slot];
  if (
    current
    && current.buffer === bufferNative
    && current.offset === offset
    && current.size === size
  ) {
    return false;
  }
  pass._vertexBuffers[slot] = { buffer: bufferNative, offset, size };
  return true;
}

function updatePassIndexBufferState(pass, bufferNative, format, offset, size) {
  const current = pass._indexBuffer;
  if (
    current
    && current.buffer === bufferNative
    && current.format === format
    && current.offset === offset
    && current.size === size
  ) {
    return false;
  }
  pass._indexBuffer = { buffer: bufferNative, format, offset, size };
  return true;
}

export {
  updatePassPipelineState,
  updatePassImmediateState,
  updatePassVertexBufferState,
  updatePassIndexBufferState,
};
