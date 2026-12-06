// Viewport coordinates may extend beyond the attachment. The device limit sets their bounds.
export function validViewport(x, y, width, height, minDepth, maxDepth, maxDimension) {
  const bound = 2 * maxDimension;
  return [x, y, width, height, minDepth, maxDepth].every(Number.isFinite) &&
    width >= 0 && height >= 0 && width <= maxDimension && height <= maxDimension &&
    x >= -bound && y >= -bound && x + width <= bound - 1 && y + height <= bound - 1 &&
    minDepth >= 0 && minDepth <= maxDepth && maxDepth <= 1;
}

function unsignedWord(value) {
  const number = Math.trunc(+value);
  if (!Number.isFinite(number) || number < 0 || number > 0xffffffff) {
    throw new TypeError('Expected an unsigned 32-bit integer');
  }
  return number;
}

export function renderStateMethods(commands, checked, attachment, maxDimension) {
  return {
    setViewport(x, y, width, height, minDepth, maxDepth) {
      const values = [x, y, width, height, minDepth, maxDepth].map(value => Math.fround(+value));
      if (!values.every(Number.isFinite)) throw new TypeError('Viewport coordinates must be finite floats');
      checked(() => {
        if (!validViewport(...values, maxDimension)) throw new Error('Viewport exceeds device bounds');
        commands.push(['setViewport', ...values]);
      });
    },
    setScissorRect(x, y, width, height) {
      const rect = [x, y, width, height].map(unsignedWord);
      checked(() => {
        if (rect[0] + rect[2] > attachment.width || rect[1] + rect[3] > attachment.height) {
          throw new Error('Scissor rectangle exceeds the attachment');
        }
        commands.push(['setScissorRect', ...rect]);
      });
    },
    setBlendConstant(color) {
      if (color == null || typeof color !== 'object') throw new TypeError('Expected a GPUColor');
      const values = Array.from(color[Symbol.iterator] ? color : [color.r, color.g, color.b, color.a], x => +x);
      if (values.length !== 4 || !values.every(Number.isFinite)) throw new TypeError('Expected four finite color components');
      checked(() => commands.push(['setBlendConstant', values]));
    },
    setStencilReference(reference) {
      const value = unsignedWord(reference);
      checked(() => commands.push(['setStencilReference', value]));
    },
  };
}
