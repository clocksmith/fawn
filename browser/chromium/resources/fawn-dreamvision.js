// DreamVision renders into the shared canvas area on its own device.
let loading;
function loadScript(file) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL(file, document.baseURI).href;
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      reject(new Error('Could not load DreamVision.'));
    };
    document.head.append(script);
  });
}
function loadDreamvision() {
  return loading ??= (async () => {
    // Classic scripts also load from the bundled file:// start page.
    if (typeof Dreamvision === 'undefined') await loadScript('./dreamvision/vendor/renderer.js');
    if (typeof GravityTrial === 'undefined') await loadScript('./dreamvision/gravity.js');
    if (typeof GravityScore === 'undefined') await loadScript('./dreamvision/gravity-score.js');
    if (typeof createDreamvisionWebGpuState === 'undefined') await loadScript('./dreamvision/preview-state-webgpu.js');
    if (typeof createFawnDreamvisionCheckpointBridge === 'undefined') {
      await loadScript('./dreamvision/preview-state-doe.js');
    }
    if (typeof createDreamvisionRunner === 'undefined') await loadScript('./dreamvision/preview-runner.js');
    if (typeof mountGravityTrial === 'undefined') await loadScript('./dreamvision/controls.js');
  })().catch(error => {
    loading = undefined;
    throw error;
  });
}

export function createDreamvisionMode() {
  const element = id => document.getElementById(id);
  const stage = element('dream-stage'), canvas = element('dream-canvas');
  const status = element('dream-status'), choices = element('dream-choices');
  const tryButton = element('dream-try'), resumeButton = element('dream-resume'), resetButton = element('dream-reset');
  let trial, active = false, generation = 0;

  async function enter() {
    active = true;
    const current = ++generation;
    stage.hidden = false;
    document.body.classList.add('dreamvision');
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    status.textContent = 'Loading DreamVision…';
    tryButton.disabled = resetButton.disabled = true;
    resumeButton.hidden = true;
    try {
      await loadDreamvision();
      if (generation !== current) return;
      trial = mountGravityTrial({ root: stage, canvas, status, choices, template: element('dream-card'),
        tryButton, resumeButton, resetButton, shortCopy: true });
    } catch (error) {
      if (generation !== current) return;
      status.textContent = error.message;
      resetButton.textContent = 'Retry';
      resetButton.disabled = false;
      resetButton.onclick = enter;
    }
  }
  function leave() {
    generation++;
    active = false;
    trial?.stop();
    trial = undefined;
    resetButton.onclick = null;
    status.textContent = '';
    choices.hidden = true;
    choices.replaceChildren();
    stage.hidden = true;
    document.body.classList.remove('dreamvision');
  }
  element('dream-save').onclick = () => {
    canvas.toBlob(blob => {
      if (!blob || !active) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'dreamvision.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    }, 'image/png');
  };
  return { active: () => active, enter, leave };
}
