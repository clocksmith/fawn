import { loopback, timingReport } from './timing.mjs';
import { mountCompare } from './compare.mjs';

mountCompare({
  record: document.querySelector('#record'),
  lead: document.querySelector('#lead'),
  summary: document.querySelector('#summary'),
  status: document.querySelector('#status'),
  timerEl: document.querySelector('#timer'),
  review: document.querySelector('#review'),
  playBtn: document.querySelector('#play'),
  scrub: document.querySelector('#scrub'),
  saveSaidBtn: document.querySelector('#saveSaid'),
  savePredBtn: document.querySelector('#savePredicted'),
  saidCanvas: document.querySelector('#saidCanvas'),
  predCanvas: document.querySelector('#predCanvas'),
  radios: [...document.querySelectorAll('#trackSwitch input[name="track"]')],
  audioActual: document.querySelector('#audioActual'),
  audioPredicted: document.querySelector('#audioPredicted'),
  audioGated: document.querySelector('#audioGated'),
  scoreEl: document.querySelector('#score'),
  stopsEl: document.querySelector('#stops'),
  latencyEl: document.querySelector('#latency'),
});

// Optional offline calibration only. No tone is played and no device is opened.
const calibration = document.querySelector('#calibration');
calibration.onchange = async () => {
  const file = calibration.files[0];
  if (!file) return;
  const label = document.querySelector('#path');
  label.textContent = 'Checking return signal…';
  try {
    if (file.size > 8 * 1024 * 1024) throw Error('Choose a short stereo recording under 8 MB.');
    const offline = new OfflineAudioContext(2, 1, 48000);
    const track = await offline.decodeAudioData(await file.arrayBuffer());
    if (track.numberOfChannels !== 2) throw Error('Use stereo with reference left and return right.');
    const ms = loopback(track.getChannelData(0), track.getChannelData(1));
    label.textContent = 'Recorded loopback ' + ms.toFixed(2) + ' ms · ' + timingReport(offline, ms).split(' · ').at(-1);
    label.classList.toggle('warning', ms > 45);
  } catch (error) {
    label.textContent = error.message;
    label.classList.add('warning');
  }
};
