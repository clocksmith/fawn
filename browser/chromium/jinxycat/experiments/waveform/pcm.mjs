// The model's output is normalized to [-1, 1]. PCM16 has no positive 32768.
export function pcm16(x) {
  return Math.min(32767, Math.round(x * 32768));
}

export function validateBlock(out, length) {
  if (!(out instanceof Float32Array) || out.length !== length ||
      !out.every(x => Number.isFinite(x) && Math.abs(x) <= 1)) {
    throw new TypeError('Expected one normalized PCM block');
  }
}
