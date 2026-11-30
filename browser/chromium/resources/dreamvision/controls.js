(() => {
  const $ = id => document.getElementById(id);
  const canvas = $('original'), output = canvas.getContext('2d');
  const status = $('status'), choices = $('choices');
  const trial = GravityTrial;
  let device, original, preview, pixels;
  let phase = 'loading', paintTask, pointer, lastPoint;
  const splats = [];

  function setPhase(next, message) {
    if (phase === 'closed' || (phase === 'failed' && next !== 'failed')) return;
    phase = next;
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
    setPhase('edit', 'Applied. All six frames from the original matched the preview.');
    $('try').focus();
  }
  function card(result, initial) {
    const element = $('card').content.cloneNode(true);
    const label = 'Gravity ' + (result.gravity > 0 ? '+25' : '−25');
    element.querySelector('figcaption').textContent = label;
    const picture = element.querySelector('canvas');
    picture.setAttribute('aria-label', label + ', frame ' + result.best.frame);
    picture.getContext('2d').putImageData(result.best.image, 0, 0);
    element.querySelector('p').textContent = Math.round(result.best.share * 100) +
      '% in the middle at frame ' + result.best.frame + (result.passed ? ' · Target met' : ' · Target missed');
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
    setPhase('review', 'Original held. The target is 25% of the light in the middle, with at least 70% retained.');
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
    setPhase('edit', 'Original resumed. Draw or try again.');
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
