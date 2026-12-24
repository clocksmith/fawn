// The shared WebGPU frontend on a real driver: textures, render passes, bundles and indirect draws. Exact pixels.
//   node build-host-library.js && node --test gpu-frontend-render.test.js
import assert from 'node:assert/strict';
import { GPUBufferUsage as B, GPUTextureUsage as T } from './gpu-constants.js';
import { deviceTest, readPixels, readWords, submit, validationError } from './tests/frontend-fixture.js';

const SIZE = 16;
const FORMAT = 'rgba8unorm';
const VERTEX_BYTES = 28;
const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];
const YELLOW = [255, 255, 0, 255];
const SHADER = `
struct Out { @builtin(position) position: vec4f, @location(0) color: vec4f }
@vertex fn vs(@location(0) position: vec3f, @location(1) color: vec4f) -> Out {
  var out: Out;
  out.position = vec4f(position, 1.0);
  out.color = color;
  return out;
}
struct Targets { @location(0) a: vec4f, @location(1) b: vec4f }
@fragment fn fs(@location(0) color: vec4f) -> Targets {
  var out: Targets;
  out.a = color;
  out.b = vec4f(1.0, 1.0, 0.0, 1.0);
  return out;
}`;

/** Two triangles from x0 to x1 over the full height, at depth z. */
const quad = (z, x0, x1, [r, g, b, a]) => [[x0, -1], [x1, -1], [x0, 1], [x0, 1], [x1, -1], [x1, 1]]
  .flatMap(([x, y]) => [x, y, z, r / 255, g / 255, b / 255, a / 255]);

/** A pipeline with depth and two targets, and vertices of a near red left half followed by a far blue full quad. */
function scene(device) {
  const module = device.createShaderModule({ code: SHADER });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module,
      buffers: [
        {
          arrayStride: VERTEX_BYTES,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x4' },
          ],
        },
      ],
    },
    fragment: { module, targets: [{ format: FORMAT }, { format: FORMAT }] },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
  });
  const data = new Float32Array([...quad(0.25, -1, 0, RED), ...quad(0.5, -1, 1, BLUE)]);
  const vertices = device.createBuffer({ size: data.byteLength, usage: B.VERTEX | B.COPY_DST });
  device.queue.writeBuffer(vertices, 0, data);
  const depth = device.createTexture({ size: [SIZE, SIZE], format: 'depth24plus', usage: T.RENDER_ATTACHMENT });
  const targets = [0, 1].map(() =>
    device.createTexture({ size: [SIZE, SIZE], format: FORMAT, usage: T.RENDER_ATTACHMENT | T.COPY_SRC })
  );
  /** Clear the first target to green, run `record`, and return the pixels of both. */
  async function draw(record, extra = {}) {
    submit(device, encoder => {
      const pass = encoder.beginRenderPass({
        colorAttachments: targets.map((view, i) => ({
          view,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: i === 0 ? [0, 1, 0, 1] : [0, 0, 0, 0],
        })),
        depthStencilAttachment: {
          view: depth,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          depthClearValue: 1,
        },
        ...extra,
      });
      record(pass);
      pass.end();
    });
    return [await readPixels(device, targets[0]), await readPixels(device, targets[1])];
  }
  return { draw, pipeline, vertices };
}
const LAYOUT = Object.freeze({ colorFormats: [FORMAT, FORMAT], depthStencilFormat: 'depth24plus' });

function assertNearQuadWins([first, second]) {
  assert.deepEqual([first(0, 0), first(7, 8), first(8, 8), first(15, 15)], [RED, RED, BLUE, BLUE]);
  assert.deepEqual([second(0, 0), second(15, 15)], [YELLOW, YELLOW]);
}

deviceTest('an index buffer set again with only another size', async device => {
  const code = `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i) - 0.5, 0.0, 0.0, 1.0); }
    @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }`;
  const module = device.createShaderModule({ code });
  const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: FORMAT }] },
    primitive: { topology: 'point-list' } });
  const indices = device.createBuffer({ size: 8, usage: B.INDEX | B.COPY_DST });
  device.queue.writeBuffer(indices, 0, Uint16Array.of(7, 7, 0, 1));
  const target = device.createTexture({ size: [2, 1], format: FORMAT, usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
  submit(device, encoder => {
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(pipeline);
    pass.setIndexBuffer(indices, 'uint16', 4, 2);
    pass.setIndexBuffer(indices, 'uint16', 4, 4);
    pass.drawIndexed(2);
    pass.end();
  });
  const pixel = await readPixels(device, target);
  assert.deepEqual([pixel(0, 0), pixel(1, 0)], [[255, 255, 255, 255], [255, 255, 255, 255]]);
});

deviceTest('writeTexture places rows, and copies move a region', async device => {
  const usage = T.COPY_DST | T.COPY_SRC;
  const source = device.createTexture({ size: [SIZE, SIZE], format: FORMAT, usage });
  const data = new Uint8Array(SIZE * SIZE * 4).map((_, i) => i % 251);
  device.queue.writeTexture({ texture: source }, data, { bytesPerRow: SIZE * 4 }, [SIZE, SIZE]);
  const texel = (x, y) => [...data.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4)];
  const whole = await readPixels(device, source);
  assert.deepEqual([whole(0, 0), whole(5, 3), whole(15, 15)], [texel(0, 0), texel(5, 3), texel(15, 15)]);
  const destination = device.createTexture({ size: [SIZE, SIZE], format: FORMAT, usage });
  submit(device, encoder =>
    encoder.copyTextureToTexture(
      { texture: source, origin: [4, 2] },
      { texture: destination, origin: [8, 9] },
      [3, 2]
    )
  );
  const part = await readPixels(device, destination);
  assert.deepEqual([part(8, 9), part(10, 10)], [texel(4, 2), texel(6, 3)]);
  assert.deepEqual([part(7, 9), part(11, 10), part(8, 11)], [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
});

deviceTest('depth, two targets and an occlusion query', async device => {
  const { draw, pipeline, vertices } = scene(device);
  const querySet = device.createQuerySet({ type: 'occlusion', count: 2 });
  assertNearQuadWins(await draw(pass => {
    pass.setPipeline(pipeline);
    pass.setVertexBuffer(0, vertices);
    pass.beginOcclusionQuery(1);
    pass.draw(12);
    pass.endOcclusionQuery();
  }, { occlusionQuerySet: querySet }));
  const results = device.createBuffer({ size: 16, usage: B.QUERY_RESOLVE | B.COPY_SRC });
  submit(device, encoder => encoder.resolveQuerySet(querySet, 0, 2, results, 0));
  const [unusedLow, unusedHigh, low, high] = await readWords(device, results);
  assert.deepEqual([unusedLow, unusedHigh], [0, 0]);
  assert.ok(low !== 0 || high !== 0);
});

deviceTest('a query set can be empty', async device => {
  assert.equal(await validationError(device, () => assert.equal(device.createQuerySet({ type: 'occlusion', count: 0 }).count, 0)), null);
});

deviceTest('a bundle draws like the pass it replaces', async device => {
  const { draw, pipeline, vertices } = scene(device);
  const encoder = device.createRenderBundleEncoder(LAYOUT);
  encoder.setPipeline(pipeline);
  encoder.setVertexBuffer(0, vertices);
  encoder.draw(12);
  const bundle = encoder.finish();
  assertNearQuadWins(await draw(pass => pass.executeBundles([bundle])));
  assertNearQuadWins(await draw(pass => pass.executeBundles([bundle, bundle])));
});

deviceTest('indirect draws are checked one by one, in a pass and in a bundle', async device => {
  const { draw, pipeline, vertices } = scene(device);
  const indices = device.createBuffer({ size: 24, usage: B.INDEX | B.COPY_DST });
  device.queue.writeBuffer(indices, 0, Uint16Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
  const indirect = device.createBuffer({ size: 88, usage: B.INDIRECT | B.COPY_DST });
  device.queue.writeBuffer(indirect, 0, Uint32Array.of(
    6, 1, 6, 0, // the far blue quad
    6, 1, 0, 1, // a first instance, which needs a feature this device lacks: draws nothing
    6, 1, 0, 0, 0, // the near red quad, indexed
    6, 1, 7, 0, 0, // one index past the end: draws nothing
    7, 1, 6, 0)); // one vertex past the end: draws nothing
  const record = pass => {
    pass.setPipeline(pipeline);
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint16');
    pass.drawIndirect(indirect, 0);
    pass.drawIndexedIndirect(indirect, 32);
  };
  assertNearQuadWins(await draw(record));
  const [untouched] = await draw(pass => {
    pass.setPipeline(pipeline);
    pass.setVertexBuffer(0, vertices);
    pass.setIndexBuffer(indices, 'uint16');
    pass.drawIndirect(indirect, 16);
    pass.drawIndexedIndirect(indirect, 52);
    pass.drawIndirect(indirect, 72);
  });
  assert.deepEqual([untouched(0, 0), untouched(15, 15)], [GREEN, GREEN]);
  const encoder = device.createRenderBundleEncoder(LAYOUT);
  record(encoder);
  const bundle = encoder.finish();
  assertNearQuadWins(await draw(pass => pass.executeBundles([bundle])));
});

deviceTest('a draw past its vertex buffer is refused when the encoder finishes', async device => {
  const { pipeline, vertices } = scene(device);
  const view = () => device.createTexture({ size: [SIZE, SIZE], format: FORMAT, usage: T.RENDER_ATTACHMENT });
  const depth = device.createTexture({ size: [SIZE, SIZE], format: 'depth24plus', usage: T.RENDER_ATTACHMENT });
  assert.match(await validationError(device, () => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [view(), view()].map(texture => ({ view: texture, loadOp: 'clear', storeOp: 'store' })),
      depthStencilAttachment: { view: depth, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
    });
    pass.setPipeline(pipeline);
    pass.setVertexBuffer(0, vertices);
    pass.draw(13);
    pass.end();
    encoder.finish();
  }), /hold 12 vertices, the draw reads 13/);
});
