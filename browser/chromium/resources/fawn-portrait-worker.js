// Camera frame in, particle sites and colour field out, away from the thread that draws.
import { createPortrait } from './fawn-portrait.js';
let portrait, size, context;
const spare = [];
onmessage = ({ data }) => {
  try {
    if (data.reset) {
      size = data.frame;
      portrait = createPortrait(data.grid, size);
      context ??= new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true });
      return;
    }
    if (data.image) {
      // Mirror the camera and crop it to the visible canvas, stretched to the model's square.
      const { image, extent: [width, height] } = data;
      const scale = Math.max(width / image.width, height / image.height), w = width / scale, h = height / scale;
      context.setTransform(-1, 0, 0, 1, size, 0);
      context.drawImage(image, (image.width - w) / 2, (image.height - h) / 2, w, h, 0, 0, size, size);
      image.close();
      const read = context.getImageData(0, 0, size, size).data;
      // The model wants floats; the page keeps no copy of the picture.
      const input = new Float32Array(read.length);
      for (let i = 0; i < read.length; i += 4) {
        input[i] = read[i] / 255; input[i + 1] = read[i + 1] / 255; input[i + 2] = read[i + 2] / 255;
      }
      postMessage({ input, pixels: read }, [input.buffer, read.buffer]);
      return;
    }
    if (data.spare) spare.push(data.spare);
    const shape = portrait.update(data.pixels, data.mask, data.extent, data.arrival);
    if (!shape) { postMessage({ shape: null }); return; }
    const [targets, raster] = spare.pop() ?? [new Float32Array(shape.targets.length), new Float32Array(shape.raster.length)];
    targets.set(shape.targets);
    raster.set(shape.raster);
    postMessage({ shape: { targets, raster, area: shape.area } }, [targets.buffer, raster.buffer]);
  } catch (error) {
    postMessage({ error: error.message || String(error) });
  }
};
