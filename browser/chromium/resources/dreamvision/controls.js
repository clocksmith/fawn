(() => {
  const $ = id => document.getElementById(id);
  const main = document.querySelector('main');
  const canvas = $('original'), output = canvas.getContext('2d');
  const originalCaption = $('original-caption');
  const status = $('status'), choices = $('choices');
  const trial = GravityTrial;
  let device, original, preview, pixels;
  let phase = 'loading', paintTask, pointer, lastPoint;
  const splats = [];

  function setPhase(next, message) {
    if (phase === 'closed' || (phase === 'failed' && next !== 'failed')) return;
    phase = next;
    main.dataset.phase = next;
    canvas.setAttribute('aria-disabled', next === 'edit' ? 'false' : 'true');
    originalCaption.textContent = next === 'review'
      ? 'Original (held — choose Resume original to draw)'
      : 'Original';
    $('try').disabled = next !== 'edit';
    $('resume').hidden = next !== 'review';
    $('reset').disabled = !['edit', 'review', 'failed'].includes(next);
    $('reset').textContent = next === 'failed' ? 'Retry demo' : 'Reset demo';
    if (next !== 'review') {
      choices.hidden = true;
      choices.replaceChildren();
    }
    status.textContent = message;
    if (next !== 'edit') pointer = null;
  }
  function fail(error) {
    if (phase === 'closed') return;
    setPhase('failed', 'The trial stopped. ' + error.message);
  }
  function present(image) {
    pixels = image;
    output.putImageData(image, 0, 0);
  }
  async function reset() {
    setPhase('loading', 'Preparing the starting scene…');
    await paintTask;
    original?.destroy();
    original = trial.surface(device);
    trial.seed(original);
    present(await original.read());
    setPhase('edit', 'Ready. Draw more dye or try both settings.');
  }
  function paint() {
    if (paintTask) return;
    paintTask = (async () => {
      while (splats.length) {
        original.step(splats.splice(0, 32));
        present(await original.read());
      }
    })().catch(fail).finally(() => { paintTask = null; });
  }
  function addDye(event) {
    const box = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    const y = Math.max(0, Math.min(1, (event.clientY - box.top) / box.height));
    splats.push({ x, y, dx: lastPoint ? (x - lastPoint.x) * 10 : 0,
      dy: lastPoint ? (y - lastPoint.y) * 10 : 0, color: [0.95, 0.58, 0.1] });
    lastPoint = { x, y };
    paint();
  }
  canvas.onpointerdown = event => {
    if (phase !== 'edit' || pointer != null || event.button !== 0) return;
    pointer = event.pointerId;
    lastPoint = null;
    canvas.setPointerCapture(pointer);
    addDye(event);
  };
  canvas.onpointermove = event => { if (event.pointerId === pointer) addDye(event); };
  canvas.onlostpointercapture = () => { pointer = null; };

  async function apply(result, initial) {
    if (phase !== 'review' || !result.passed) return;
    setPhase('applying', 'Applying to the original…');
    const live = await trial.run(original, result.gravity, initial);
    present(live.samples.at(-1));
    const matched = live.samples.every((sample, i) =>
      sample.data.every((value, j) => value === result.samples[i].data[j]));
    if (!matched) throw new Error('The original differed from its preview.');
    setPhase('edit', 'Applied. Your drawing now matches the preview, and all six frames from the original matched.');
    $('try').focus();
  }
  function card(result, initial) {
    const element = $('card').content.cloneNode(true);
    const label = result.gravity > 0
      ? 'Gravity +25 (lifts hot dye up)'
      : 'Gravity −25 (pulls hot dye down)';
    const finalImage = result.samples.at(-1);
    const finalShare = Math.round(trial.measure(finalImage).share * 100);
    const bestShare = Math.round(result.best.share * 100);
    element.querySelector('figcaption').textContent = label;
    const picture = element.querySelector('canvas');
    picture.setAttribute('aria-label', label + ', frame 60 preview');
    picture.getContext('2d').putImageData(finalImage, 0, 0);
    const summary = result.best.frame === 60
      ? `${finalShare}% in the middle at frame 60`
      : `Frame 60 shown (${finalShare}% in middle; peak ${bestShare}% at frame ${result.best.frame})`;
    element.querySelector('p').textContent = summary + (result.passed ? ' · Target met' : ' · Target missed');
    const button = element.querySelector('button');
    button.disabled = !result.passed;
    button.setAttribute('aria-label', 'Apply ' + label.toLowerCase() + ' to original');
    button.onclick = () => apply(result, initial).catch(fail);
    choices.append(element);
  }
  async function compare() {
    setPhase('comparing', 'Holding the original and running both previews…');
    await paintTask;
    if (phase !== 'comparing') return;
    preview ??= trial.surface(device);
    const initial = trial.measure(pixels).total;
    const results = [];
    for (const gravity of [-25, 25]) {
      trial.copyFields(device, original, preview);
      results.push(await trial.run(preview, gravity, initial));
    }
    if (phase !== 'comparing') return;
    setPhase(
      'review',
      'Original held. Resume original discards the previews and returns to your drawing; Apply to original updates your drawing to match the selected preview. Target: 25% light in the middle, 70% retained.'
    );
    results.forEach(result => card(result, initial));
    choices.hidden = false;
    $('resume').focus();
  }
  $('try').onclick = () => compare().catch(fail);
  $('reset').onclick = () => {
    if (phase === 'failed') location.reload();
    else reset().catch(fail);
  };
  $('resume').onclick = () => {
    setPhase('edit', 'Previews discarded; original resumed. Draw or try again.');
    $('try').focus();
  };
  addEventListener('pagehide', () => {
    phase = 'closed';
    original?.destroy(); preview?.destroy(); device?.destroy();
  });
  addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
  (async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('WebGPU is unavailable.');
    device = await adapter.requestDevice();
    device.addEventListener('uncapturederror', e => fail(e.error));
    device.lost.then(info => fail(new Error(info.message || 'GPU connection lost.')));
    await reset();
  })().catch(fail);
})();
