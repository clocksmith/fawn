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
    let currentGravity = settings.gravity;
    const setGravity = gravity => {
      currentGravity = gravity;
      fluid.applySettings({ ...settings, gravity });
    };
    setGravity(0);
    return {
      get fields() { return fluid.fields; },
      get gravity() { return currentGravity; },
      setGravity,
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

  function seed(surface) {
    for (let i = 0; i < 16; i++) {
      const x = 0.33 + i * 0.022;
      surface.step([{ x, y: 0.36 + 0.025 * Math.sin(i / 3), dx: 0.025, dy: 0.006, color: [0.1, 0.8, 1] },
        { x: 1 - x, y: 0.66 + 0.018 * Math.cos(i / 3), dx: -0.03, dy: 0, color: [1, 0.21, 0.35] }]);
    }
  }
  return { surface, seed };
})();
