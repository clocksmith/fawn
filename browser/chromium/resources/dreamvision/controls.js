// Dreamvision's page view and input controls.
/** Mount one gravity trial on either the standalone page or Cycle's shared viewport. */
function mountGravityTrial({
  root, canvas, status, choices, template, tryButton, resumeButton, resetButton,
  shortCopy = false, onDecision = null,
}) {
  const output = canvas.getContext('2d');
  const originalCaption = root.querySelector('#original-caption');
  const score = GravityScore;
  const ui = shortCopy
    ? { discard: 'Discard', cancel: 'Cancel', reset: 'Reset', retry: 'Retry' }
    : { discard: 'Resume original', cancel: 'Cancel trial', reset: 'Reset demo', retry: 'Retry demo' };
  let device;
  let runner;
  let results;
  let activeProposal;
  let phase = 'loading';
  let pointer;
  let lastPoint;
  let generation = 0;

  function setPhase(next, message) {
    if (phase === 'closed') return;
    phase = next;
    root.dataset.phase = next;
    canvas.setAttribute('aria-disabled', next === 'edit' ? 'false' : 'true');
    if (originalCaption) {
      originalCaption.textContent = next === 'review'
        ? 'Original (held — choose Resume original to draw)'
        : 'Original';
    }
    tryButton.disabled = next !== 'edit';
    const canResume = ['comparing', 'review', 'applying'].includes(next);
    resumeButton.hidden = !canResume;
    resumeButton.textContent = next === 'review' ? ui.discard : ui.cancel;
    resetButton.disabled = !['edit', 'review', 'failed'].includes(next);
    resetButton.textContent = next === 'failed' ? ui.retry : ui.reset;
    if (next !== 'review') {
      choices.hidden = true;
      choices.replaceChildren();
    }
    status.textContent = message;
    if (next !== 'edit') pointer = null;
  }

  function fail(error) {
    if (phase === 'failed' || phase === 'closed') return;
    setPhase('failed', 'The trial stopped. ' + error.message);
    runner?.cancel().catch(() => {});
  }

  function present(image) {
    output.putImageData(image, 0, 0);
  }

  async function reset() {
    setPhase('loading', 'Preparing the starting scene…');
    results = undefined;
    const image = await runner.reset();
    if (phase !== 'loading') return;
    present(image);
    setPhase('edit', 'Ready. Draw more dye or try both settings.');
  }

  function addDye(event) {
    const box = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    const y = Math.max(0, Math.min(1, (event.clientY - box.top) / box.height));
    const splat = { x, y, dx: lastPoint ? (x - lastPoint.x) * 10 : 0,
      dy: lastPoint ? (y - lastPoint.y) * 10 : 0, color: [0.95, 0.58, 0.1] };
    lastPoint = { x, y };
    runner.paint(splat, image => {
      if (phase !== 'failed' && phase !== 'closed') present(image);
    })?.catch(fail);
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

  function formatGravityLabel(gravity) {
    const rounded = Number.isInteger(gravity) ? gravity : Number(gravity.toFixed(1));
    if (rounded > 0) return `Gravity +${rounded} (lifts hot dye up)`;
    if (rounded < 0) return `Gravity −${Math.abs(rounded)} (pulls hot dye down)`;
    return 'Gravity 0 (neutral buoyancy)';
  }

  async function apply(index) {
    if (phase !== 'review') return;
    const chosen = results?.[index];
    const proposal = activeProposal;
    setPhase('applying', 'Verifying the selected preview…');
    resumeButton.focus();
    try {
      const image = await runner.apply(index);
      if (phase !== 'applying') return;
      results = undefined;
      activeProposal = undefined;
      present(image);
      setPhase('edit',
        'Applied. Your drawing now matches the preview, and all six frames from the original matched.');
      onDecision?.({ decision: 'applied', gravity: chosen?.gravity ?? null, proposal });
      tryButton.focus();
    } catch (error) {
      if (phase === 'applying') showReview(error.message);
    }
  }

  function card(result, index) {
    const element = template.content.cloneNode(true);
    const label = formatGravityLabel(result.gravity);
    const finalShare = Math.round(result.finalShare * 100);
    const bestShare = Math.round(result.best.share * 100);
    element.querySelector('figcaption').textContent = label;
    const picture = element.querySelector('canvas');
    picture.setAttribute('aria-label', label + ', frame ' + score.LAST_FRAME + ' preview');
    picture.getContext('2d').putImageData(result.image, 0, 0);
    const final = 'Frame ' + score.LAST_FRAME;
    const summary = result.best.frame === score.LAST_FRAME
      ? `${finalShare}% in the middle at frame ${score.LAST_FRAME}`
      : `${final} shown (${finalShare}% in middle; peak ${bestShare}% at frame ${result.best.frame})`;
    element.querySelector('p').textContent = summary + (result.passed ? ' · Target met' : ' · Target missed');
    const button = element.querySelector('button');
    button.setAttribute('aria-label', 'Apply ' + label.toLowerCase() + ' to original');
    button.onclick = () => apply(index);
    choices.append(element);
  }

  function showReview(message) {
    setPhase('review', message);
    choices.replaceChildren();
    results.forEach(card);
    choices.hidden = false;
    resumeButton.focus();
  }

  async function compare(gravities, proposal = null) {
    activeProposal = proposal ?? undefined;
    const peerHeader = proposal
      ? `Peer ${proposal.peerId} suggested [${gravities.join(', ')}] for "${proposal.prompt}". `
      : '';
    setPhase('comparing', peerHeader + 'Holding the original and running both previews…');
    resumeButton.focus();
    try {
      const previews = await runner.compare(gravities);
      if (phase !== 'comparing') return;
      results = previews;
      showReview(
        proposal
          ? `${peerHeader}Original held — click Apply to original to approve, or Resume original to discard.`
          : shortCopy ? 'Original held. Apply a preview or discard both.' :
            'Original held. Resume original discards the previews and returns to your drawing; ' +
            'Apply to original updates your drawing to match the selected preview. ' +
            'Target: 25% light in the middle, 70% retained.'
      );
    } catch (error) {
      activeProposal = undefined;
      if (phase === 'comparing') fail(error);
    }
  }

  tryButton.onclick = () => compare();
  resetButton.onclick = () => {
    if (phase === 'failed') restart().catch(fail);
    else reset().catch(fail);
  };
  resumeButton.onclick = async () => {
    const proposal = activeProposal;
    setPhase('cancelling', 'Returning to your original drawing…');
    try {
      await runner.cancel();
      if (phase !== 'cancelling') return;
      results = undefined;
      activeProposal = undefined;
      setPhase('edit', 'Previews discarded; original resumed. Draw or try again.');
      if (proposal) onDecision?.({ decision: 'discarded', gravity: null, proposal });
      tryButton.focus();
    } catch (error) {
      fail(error);
    }
  };
  async function releaseDevice() {
    const previous = runner;
    const previousDevice = device;
    runner = undefined;
    device = undefined;
    try {
      await previous?.close();
    } finally {
      previousDevice?.destroy();
    }
  }

  async function start() {
    const current = ++generation;
    const adapter = await navigator.gpu?.requestAdapter();
    if (current !== generation) return;
    if (!adapter) throw new Error('WebGPU is unavailable.');
    const nextDevice = await adapter.requestDevice();
    if (current !== generation) {
      nextDevice.destroy();
      return;
    }
    device = nextDevice;
    device.addEventListener('uncapturederror', event => {
      if (current === generation) fail(event.error);
    });
    device.lost.then(info => {
      if (current === generation) fail(new Error(info.message || 'GPU connection lost.'));
    });
    const bridge = createFawnDreamvisionCheckpointBridge(device);
    const state = bridge
      ? createDreamvisionDoeState(device, bridge)
      : createDreamvisionWebGpuState(device);
    runner = createDreamvisionRunner({ device, trial: GravityTrial, score, state });
    await reset();
  }

  async function restart() {
    generation++;
    setPhase('loading', 'Connecting to WebGPU…');
    await releaseDevice();
    if (phase !== 'closed') await start();
  }

  setPhase('loading', 'Connecting to WebGPU…');
  start().catch(fail);
  return {
    getPhase: () => phase,
    compareWith(gravities, proposal = null) {
      if (phase !== 'edit' && phase !== 'review') return Promise.resolve(false);
      return compare(gravities, proposal).then(() => true);
    },
    stop() {
      if (phase === 'closed') return;
      phase = 'closed';
      generation++;
      canvas.onpointerdown = null;
      canvas.onpointermove = null;
      canvas.onlostpointercapture = null;
      tryButton.onclick = null;
      resumeButton.onclick = null;
      resetButton.onclick = null;
      void releaseDevice().catch(() => {});
    },
  };
}
