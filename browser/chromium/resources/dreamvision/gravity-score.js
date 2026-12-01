// Dreamvision's sampling schedule and scoring rules.
const GravityScore = (() => {
  const SAMPLE_INTERVAL = 10;
  const LAST_FRAME = 60;
  const MIDDLE_START = 0.43;
  const MIDDLE_END = 0.57;
  const DYE_RETAINED = 0.70;
  const MIDDLE_TARGET = 0.25;

  function measure({ data, width, height }) {
    let total = 0;
    let middle = 0;
    for (let y = 0; y < height; y++) {
      let line = 0;
      for (let i = y * width * 4, end = i + width * 4; i < end; i += 4) {
        line += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      }
      total += line;
      if (y >= height * MIDDLE_START && y < height * MIDDLE_END) middle += line;
    }
    return { total, share: total ? middle / total : 0 };
  }

  async function run(surface, gravity, initial, signal) {
    surface.setGravity(gravity);
    let best;
    let passed = false;
    const samples = [];
    for (let frame = SAMPLE_INTERVAL; frame <= LAST_FRAME; frame += SAMPLE_INTERVAL) {
      signal.throwIfAborted();
      for (let step = 0; step < SAMPLE_INTERVAL; step++) surface.step();
      const image = await surface.read();
      signal.throwIfAborted();
      const { total, share } = measure(image);
      const retainsDye = initial > 0 && total >= initial * DYE_RETAINED;
      if (!best || (retainsDye && (!best.retainsDye || share > best.share))) {
        best = { share, frame, retainsDye };
      }
      passed ||= retainsDye && share >= MIDDLE_TARGET;
      samples.push(image);
    }
    return { gravity, best, passed, samples, finalShare: measure(samples.at(-1)).share };
  }

  return { LAST_FRAME, measure, run };
})();
