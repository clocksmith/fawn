// The drawing is a formation target. Exports read the visible simulation canvas.
export function createDrawingMode(view, { apply, schedule, isPaused }) {
  const element = id => document.getElementById(id);
  const dialog = element('drawing-dialog'), pad = element('sketch');
  const ink = pad.getContext('2d'), draw = element('draw');
  const animate = element('animate-sketch'), clear = element('clear-sketch');
  const restore = element('restore-fawn'), still = element('still'), video = element('video');
  const status = element('export-status'), scene = element('drawing-scene');
  let saved = null, hasInk = false, pointer = null, previous;
  let snapshot = false, recorder = null;
  const videoType = typeof MediaRecorder === 'undefined' ? '' :
    ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/mp4'].find(type => MediaRecorder.isTypeSupported(type));

  function setInk(value) {
    hasInk = value;
    clear.disabled = animate.disabled = !value;
  }
  function finishPointer() {
    if (pointer !== null && pad.hasPointerCapture(pointer)) pad.releasePointerCapture(pointer);
    pointer = null;
  }
  function point(event) {
    const rect = pad.getBoundingClientRect();
    return [(event.clientX - rect.left) * pad.width / rect.width,
      (event.clientY - rect.top) * pad.height / rect.height];
  }
  function paint(event) {
    const next = point(event);
    ink.lineWidth = 16;
    ink.lineCap = 'round';
    ink.fillStyle = ink.strokeStyle = '#fff';
    ink.beginPath();
    if (previous) {
      ink.moveTo(...previous);
      ink.lineTo(...next);
      ink.stroke();
    } else {
      ink.arc(...next, ink.lineWidth / 2, 0, Math.PI * 2);
      ink.fill();
    }
    previous = next;
    setInk(true);
  }
  pad.addEventListener('pointerdown', event => {
    if (pointer !== null || event.button !== 0) return;
    pointer = event.pointerId;
    pad.setPointerCapture(pointer);
    previous = null;
    paint(event);
  });
  pad.addEventListener('pointermove', event => {
    if (pointer === event.pointerId) paint(event);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    pad.addEventListener(type, event => { if (pointer === event.pointerId) finishPointer(); });
  }
  draw.onclick = () => {
    ink.clearRect(0, 0, pad.width, pad.height);
    if (saved) ink.drawImage(saved, 0, 0);
    setInk(Boolean(saved));
    dialog.showModal();
  };
  dialog.addEventListener('close', finishPointer);
  clear.onclick = () => {
    ink.clearRect(0, 0, pad.width, pad.height);
    setInk(false);
  };
  element('cancel-sketch').onclick = () => dialog.close();
  function use(sketch) {
    saved = sketch;
    document.body.classList.toggle('drawing', Boolean(saved));
    draw.textContent = saved ? 'Edit drawing' : 'Draw';
    still.hidden = video.hidden = restore.hidden = !saved;
    element('drawing-scene-control').hidden = !saved;
    if (!saved) scene.value = '';
    video.disabled = !videoType || !view.captureStream;
    status.textContent = saved && video.disabled ? 'Animation recording is unavailable in this browser.' : '';
    dialog.close();
    apply();
  }
  animate.onclick = () => {
    if (!hasInk) return;
    const sketch = pad.cloneNode(false);
    sketch.getContext('2d').drawImage(pad, 0, 0);
    use(sketch);
  };
  restore.onclick = () => use(null);

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  still.onclick = () => {
    snapshot = true;
    still.disabled = true;
    schedule();
  };
  video.onclick = () => {
    if (recorder) { stop(); return; }
    if (isPaused()) { status.textContent = 'Resume the simulation to record motion.'; return; }
    let stream;
    try {
      stream = view.captureStream(30);
      const session = new MediaRecorder(stream, { mimeType: videoType });
      const chunks = [];
      let failed = false;
      session.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      session.onerror = () => { failed = true; status.textContent = 'Recording failed.'; };
      session.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        recorder = null;
        video.textContent = 'Record animation';
        draw.disabled = false;
        if (!failed && chunks.length) {
          download(new Blob(chunks, { type: videoType }), 'fawn-animation.' + (videoType.includes('mp4') ? 'mp4' : 'webm'));
          status.textContent = 'Animation exported.';
        } else status.textContent = 'No animation was captured.';
      };
      session.start();
      recorder = session;
      video.textContent = 'Stop and save';
      draw.disabled = true;
      status.textContent = 'Recording your simulation…';
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop());
      status.textContent = 'Recording unavailable. ' + error.message;
    }
  };
  function stop() {
    if (recorder?.state === 'recording') recorder.stop();
  }
  function afterDraw() {
    if (!snapshot) return;
    snapshot = false;
    view.toBlob(blob => {
      still.disabled = false;
      if (blob) download(blob, 'fawn-drawing.png');
      status.textContent = blob ? 'PNG exported.' : 'Frame capture failed.';
    }, 'image/png');
  }
  return { artwork: () => saved || document.querySelector('.brand-logo'),
    active: () => Boolean(saved), scene: () => saved && scene.value, stop, afterDraw };
}
