// Dreamvision owns the solver. These surfaces own independent GPU fields and a readable frame.
const GravityTrial = (() => {
  const width = 448, height = 252;
  const format = 'rgba8unorm';
  const resolution = { simResolution: 128, dyeResolution: 320 };
  const settings = { ...Dreamvision.DEFAULT_SETTINGS, gravity: 0, glow: 0, heatCooling: 0.05,
    heatPerDye: 2, pressureIterations: 16, splatRadius: 0.0018 };

  function surface(device) {
    const output = device.createTexture({ size: [width, height], format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const buffer = device.createBuffer({ size: width * height * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const fluid = Dreamvision.createFluidRenderer(device, { getCurrentTexture: () => output },
      format, width, height, resolution);
    const setGravity = gravity => fluid.applySettings({ ...settings, gravity });
    setGravity(0);
    return {
      fields: fluid.fields, setGravity,
      step(splats = []) { fluid.frame(splats, 1 / 60, [0, -1], [0, 0]); },
      async read() {
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({ texture: output }, { buffer, bytesPerRow: width * 4 }, [width, height]);
        device.queue.submit([encoder.finish()]);
        await buffer.mapAsync(GPUMapMode.READ);
        try { return new ImageData(new Uint8ClampedArray(buffer.getMappedRange().slice(0)), width, height); }
        finally { buffer.unmap(); }
      },
      destroy() { fluid.destroy(); output.destroy(); buffer.destroy(); },
    };
  }

  function copyFields(device, source, target) {
    const encoder = device.createCommandEncoder();
    const copy = (from, to) => encoder.copyTextureToTexture({ texture: from }, { texture: to },
      [from.width, from.height]);
    for (const field of ['velocity', 'pressure', 'dye']) {
      const a = source.fields[field], b = target.fields[field];
      // The live face can differ when reusing the preview renderer for a second run.
      for (const offset of [0, 1]) copy(a.textures[a.readFace ^ offset], b.textures[b.readFace ^ offset]);
    }
    for (const field of ['divergence', 'curl']) copy(source.fields[field], target.fields[field]);
    device.queue.submit([encoder.finish()]);
  }

  function measure(image) {
    let total = 0, middle = 0;
    for (let y = 0; y < height; y++) {
      let line = 0;
      for (let i = y * width * 4, end = i + width * 4; i < end; i += 4)
        line += 0.2126 * image.data[i] + 0.7152 * image.data[i + 1] + 0.0722 * image.data[i + 2];
      total += line;
      if (y >= height * 0.43 && y < height * 0.57) middle += line;
    }
    return { total, share: total ? middle / total : 0 };
  }

  async function run(surface, gravity, initial) {
    surface.setGravity(gravity);
    let best, passed = false;
    const samples = [];
    for (let frame = 10; frame <= 60; frame += 10) {
      for (let step = 0; step < 10; step++) surface.step();
      const image = await surface.read();
      const { total, share } = measure(image);
      const retainsDye = initial > 0 && total >= initial * 0.70;
      if (!best || (retainsDye && (!best.retainsDye || share > best.share)))
        best = { image, share, frame, retainsDye };
      passed ||= retainsDye && share >= 0.25;
      samples.push(image);
    }
    return { gravity, best, passed, samples };
  }

  function seed(surface) {
    for (let i = 0; i < 16; i++) {
      const x = 0.33 + i * 0.022;
      surface.step([{ x, y: 0.36 + 0.025 * Math.sin(i / 3), dx: 0.025, dy: 0.006, color: [0.1, 0.8, 1] },
        { x: 1 - x, y: 0.66 + 0.018 * Math.cos(i / 3), dx: -0.03, dy: 0, color: [1, 0.21, 0.35] }]);
    }
  }
  return { width, height, surface, copyFields, measure, run, seed };
})();
