// What the frontend makes of a driver that fails, and what it never passes to one. The driver is real; a test replaces
// single methods to make them fail.
//   node build-host-library.js && node --test gpu-driver-errors.test.js
import assert from 'node:assert/strict';
import { DRIVER_ERROR, DriverError, describeCommands } from './driver-contract.js';
import { GPUBufferUsage as B, GPUMapMode, GPUTextureUsage as T } from './gpu-constants.js';
import { gpuWithDriver, readWords, skipReason, submit } from './tests/frontend-fixture.js';
import { testUnless } from './tests/test-unless.js';

const SHADER = `
  @group(0) @binding(0) var<storage, read_write> data: array<u32>;
  @compute @workgroup_size(1) fn main() { data[0] += 1u; }`;
const fail = code => () => { throw new DriverError(code, 'the driver says no'); };

function driverTest(name, change, body) {
  testUnless(skipReason())(name, async () => {
    const context = {};
    const adapter = await gpuWithDriver((driver, options) => {
      context.driver = driver;
      context.options = options;
      change(driver, context);
    }).requestAdapter();
    const device = await adapter.requestDevice();
    try {
      await body(device, context);
    } finally {
      device.destroy();
    }
  });
}

/** Every error of `action`, innermost scope first. */
async function errorsOf(device, action) {
  const filters = ['validation', 'internal', 'out-of-memory'];
  for (const filter of filters) device.pushErrorScope(filter);
  await action();
  const errors = [];
  for (let i = 0; i < filters.length; i++) errors.push(await device.popErrorScope());
  return errors.filter(Boolean);
}

driverTest('a driver out of memory is an out-of-memory error, and the buffer is invalid', driver => {
  driver.createBuffer = fail(DRIVER_ERROR.OUT_OF_MEMORY);
}, async device => {
  let buffer;
  const [error, ...rest] = await errorsOf(device, () => {
    buffer = device.createBuffer({ size: 16, usage: B.COPY_DST });
  });
  assert.equal(error.constructor.name, 'GPUOutOfMemoryError');
  assert.deepEqual(rest, []);
  const [use] = await errorsOf(device, () => device.queue.writeBuffer(buffer, 0, new Uint8Array(4)));
  assert.equal(use.constructor.name, 'GPUValidationError');
});

driverTest('a pipeline the driver cannot build is an internal error, sync and async', driver => {
  driver.createComputePipeline = fail(DRIVER_ERROR.INTERNAL);
  driver.createComputePipelineAsync = undefined;
}, async device => {
  const descriptor = { layout: 'auto', compute: { module: device.createShaderModule({ code: SHADER }) } };
  const [error] = await errorsOf(device, () => device.createComputePipeline(descriptor));
  assert.equal(error.constructor.name, 'GPUInternalError');
  assert.match(error.message, /the driver says no/);
  await assert.rejects(device.createComputePipelineAsync(descriptor), { name: 'GPUPipelineError', reason: 'internal' });
});

driverTest(
  'a device the driver loses rejects pending maps, reports no errors and ignores later calls',
  () => {},
  async (device, { options }) => {
    const buffer = device.createBuffer({ size: 16, usage: B.MAP_READ | B.COPY_DST });
    submit(device, encoder => encoder.clearBuffer(buffer));
    const mapping = buffer.mapAsync(GPUMapMode.READ);
    options.onLost('the GPU is gone');
    await assert.rejects(mapping, { name: 'AbortError' });
    const { reason, message } = await device.lost;
    assert.equal(reason, 'unknown');
    assert.match(message, /the GPU is gone/);
    assert.deepEqual(
      await errorsOf(device, () => {
        device.createBuffer({ size: 3, usage: 0 });
        submit(device, encoder => encoder.clearBuffer(buffer));
      }),
      []
    );
    await device.queue.onSubmittedWorkDone();
  }
);

driverTest('nothing invalid reaches the driver', (driver, context) => {
  context.calls = [];
  for (let owner = driver; owner !== Object.prototype; owner = Object.getPrototypeOf(owner)) {
    for (const name of Object.getOwnPropertyNames(owner)) {
      // Releases and the driver's own helpers are not the app's calls.
      if (!/^(create|write|map|submit|recordCommands)/.test(name) || typeof driver[name] !== 'function') continue;
      const original = driver[name];
      driver[name] = function count(...values) {
        context.calls.push(name);
        return original.apply(this, values);
      };
    }
  }
}, async (device, { calls }) => {
  const source = device.createBuffer({ size: 16, usage: B.COPY_SRC | B.COPY_DST | B.STORAGE });
  const destroyed = device.createBuffer({ size: 16, usage: B.COPY_SRC | B.COPY_DST });
  const texture = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: T.COPY_DST });
  const module = device.createShaderModule({ code: SHADER });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
  destroyed.destroy();
  await device.queue.onSubmittedWorkDone();
  calls.length = 0;
  const encoded = record => () => submit(device, record);
  const invalid = {
    'buffer usage': () => device.createBuffer({ size: 16, usage: B.MAP_READ | B.MAP_WRITE }),
    'texture size': () => device.createTexture({ size: [0, 4], format: 'rgba8unorm', usage: T.COPY_DST }),
    'view range': () => texture.createView({ baseMipLevel: 4 }),
    'sampler anisotropy': () => device.createSampler({ maxAnisotropy: 4 }),
    'layout duplicate': () =>
      device.createBindGroupLayout({
        entries: [0, 0].map(binding => ({ binding, visibility: 4, buffer: {} })),
      }),
    'bind group count': () => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [] }),
    'pipeline entry point': () =>
      device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'missing' } }),
    'write range': () => device.queue.writeBuffer(source, 8, new Uint8Array(12)),
    'texture write range': () =>
      device.queue.writeTexture({ texture }, new Uint8Array(4), { bytesPerRow: 16 }, [4, 4]),
    'map usage': () => source.mapAsync(GPUMapMode.READ).catch(() => {}),
    'copy range': encoded(encoder => {
      encoder.clearBuffer(source);
      encoder.copyBufferToBuffer(source, 0, destroyed, 8, 16);
    }),
    'destroyed at submit': encoded(encoder => encoder.copyBufferToBuffer(source, 0, destroyed, 0, 16)),
    'dispatch without bind group': encoded(encoder => {
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.dispatchWorkgroups(1);
      pass.end();
    }),
  };
  for (const [name, action] of Object.entries(invalid)) {
    const errors = await errorsOf(device, action);
    assert.deepEqual(errors.map(error => error.constructor.name), ['GPUValidationError'], name);
    assert.deepEqual(calls, [], `${name} reached the driver`);
  }
});

driverTest(
  'buffers and textures destroyed right after submit() live until the GPU is done with them',
  () => {},
  async (device, { driver }) => {
    const SIZE = 64;
    const ROUNDS = 20;
    const WORDS = 64;
    const results = [];
    for (let round = 0; round < ROUNDS; round++) {
      const texture = device.createTexture({
        size: [SIZE, SIZE],
        format: 'rgba8unorm',
        usage: T.RENDER_ATTACHMENT | T.COPY_SRC,
      });
      const middle = device.createBuffer({ size: SIZE * SIZE * 4, usage: B.COPY_SRC | B.COPY_DST });
      const result = device.createBuffer({ size: WORDS * 4, usage: B.COPY_SRC | B.COPY_DST });
      submit(device, encoder => {
        const clearValue = [round / 255, 0, 0, 1];
        encoder
          .beginRenderPass({
            colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store', clearValue }],
          })
          .end();
        encoder.copyTextureToBuffer({ texture }, { buffer: middle, bytesPerRow: SIZE * 4 }, [SIZE, SIZE]);
        encoder.copyBufferToBuffer(middle, middle.size - result.size, result, 0, result.size);
      });
      texture.destroy();
      middle.destroy();
      results.push(result); // the next round may take the memory just freed
    }
    for (const [round, result] of results.entries()) {
      assert.deepEqual(await readWords(device, result), Array(WORDS).fill((0xff000000 | round) >>> 0));
    }
    await device.queue.onSubmittedWorkDone();
    const { retired } = driver.diagnostics?.() ?? {};
    if (retired !== undefined) assert.equal(retired, 0, 'and are freed once it is');
  }
);

driverTest(
  'a pass names every buffer its indirect draws read, so that the driver can order them',
  (driver, context) => {
    const { submit: run } = driver;
    driver.submit = commandBuffers => {
      context.submitted = commandBuffers.map(({ commands }) => describeCommands(commands));
      return run.call(driver, commandBuffers);
    };
  },
  async (device, context) => {
    const module = device.createShaderModule({
      code: `
    @vertex fn vs() -> @builtin(position) vec4f { return vec4f(); }
    @fragment fn fs() -> @location(0) vec4f { return vec4f(); }`,
    });
    const format = 'rgba8unorm';
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module },
      fragment: { module, targets: [{ format }] },
    });
    const target = device.createTexture({ size: [1, 1], format, usage: T.RENDER_ATTACHMENT });
    const indirect = device.createBuffer({ size: 20, usage: B.INDIRECT });
    const index = device.createBuffer({ size: 4, usage: B.INDEX });
    const record = encoder => {
      encoder.setPipeline(pipeline);
      encoder.setIndexBuffer(index, 'uint32');
      encoder.drawIndirect(indirect, 0);
      encoder.drawIndexedIndirect(indirect, 0);
    };
    const bundleEncoder = device.createRenderBundleEncoder({ colorFormats: [format] });
    record(bundleEncoder);
    const bundle = bundleEncoder.finish();
    for (const draw of [record, pass => pass.executeBundles([bundle])]) {
      submit(device, encoder => {
        const pass = encoder.beginRenderPass({
          colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store' }],
        });
        draw(pass);
        pass.end();
      });
      const [commands] = context.submitted;
      const { pass } = commands.find(({ name }) => name === 'BEGIN_RENDER_PASS');
      const bundled = commands
        .filter(({ name }) => name === 'EXECUTE_BUNDLE')
        .flatMap(command => describeCommands(command.bundle.commands));
      const draws = [...commands, ...bundled].filter(({ name }) => /^DRAW.*_INDIRECT$/.test(name));
      assert.equal(draws.length, 2);
      for (const { name, buffer } of draws) {
        assert.ok(pass.buffers.includes(buffer), `${name} reads a buffer the pass leaves out`);
      }
      assert.equal(new Set(pass.buffers).size, pass.buffers.length);
    }
  }
);
