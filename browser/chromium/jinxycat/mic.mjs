// The live microphone with an optional second speaker and a separate headphone mix.
const START_LIMIT_MS = 1000;
const MONITOR_GAIN = 0.65;
const MONITOR_FADE_S = 0.008;
const within = (promise, message) => Promise.race([promise,
  new Promise((resolve, reject) => setTimeout(() => reject(Error(message)), START_LIMIT_MS))]);

function closeAudio(context) {
  if (context.state !== 'closed') context.close().catch(() => {});
}

// Measure the live audio round-trip latency reported by the running browser and microphone.
function monitorLeadS(context, source) {
  const base = Number.isFinite(context.baseLatency) ? context.baseLatency : 0;
  const output = Number.isFinite(context.outputLatency) ? context.outputLatency : 0;
  const input = Number.isFinite(source.getSettings?.().latency) ? source.getSettings().latency : 0;
  return Math.max(0, Math.min(0.08, base + output + input));
}

// Takes ownership of the context, and closes it on failure or close().
export async function mixVoice(context, source, url, on, { monitor = false } = {}) {
  try {
    await context.audioWorklet.addModule(url);
    if (context.state === 'closed') throw Error('Audio was closed.');
    context.resume();
    // A context that is not allowed to run would silence the person.
    if (context.state !== 'running') await within(new Promise(resolve =>
      context.addEventListener('statechange', () => context.state === 'running' && resolve())), 'Audio could not start.');
    const channels = source.getSettings().channelCount ?? 1;
    const outputs = monitor ? [channels, 1] : [channels];
    const node = new AudioWorkletNode(context, 'fawn-voice', {
      numberOfOutputs: outputs.length, outputChannelCount: outputs,
    });
    await within(new Promise(resolve => {
      node.port.onmessage = ({ data }) => {
        if (data.ready) resolve();
        else console.warn('Fawn: the companion stopped; the microphone continues.', data.error);
      };
    }), 'The companion could not start.');
    const output = context.createMediaStreamDestination();
    output.channelCount = channels;
    context.createMediaStreamSource(new MediaStream([source])).connect(node).connect(output, 0);
    // Local playback has a separate gain and can never feed the outgoing track.
    const level = monitor ? context.createGain() : null;
    if (level) {
      level.gain.value = 0;
      node.connect(level, 1).connect(context.destination);
    }
    let selectedLead = null;
    const syncLead = () => {
      if (monitor && selectedLead === null) node.port.postMessage({ leadS: monitorLeadS(context, source) });
    };
    const listen = enabled => {
      if (enabled) syncLead();
      level?.gain.setTargetAtTime(enabled ? MONITOR_GAIN : 0, context.currentTime, MONITOR_FADE_S);
    };
    function set(value, leadMs = null) {
      selectedLead = leadMs;
      const leadS = leadMs === null ? (monitor ? monitorLeadS(context, source) : 0) : leadMs / 1000;
      node.port.postMessage({ on: value, predict: leadMs !== null && leadS > 0, leadS });
    }
    set(on);
    return { track: output.stream.getAudioTracks()[0], set, listen, close() {
      node.port.postMessage({ close: true });
      closeAudio(context);
    } };
  } catch (error) {
    closeAudio(context);
    throw error;
  }
}

// The page owns one live input. Record can borrow it or open one just for a take.
export function createMicrophone(onEnded) {
  let session = null;
  function close() {
    const active = session;
    if (!active) return;
    session = null;
    active.source?.stop();
    if (active.mix) active.mix.close();
    else closeAudio(active.context);
  }
  async function open(unison) {
    if (session) return session.mix;
    const context = new AudioContext({ latencyHint: 'interactive' });
    const active = session = { context };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: false,
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } });
      const [source] = stream.getAudioTracks();
      active.source = source;
      if (active !== session || document.hidden) {
        source.stop();
        throw Error('Microphone cancelled.');
      }
      source.addEventListener('ended', () => {
        if (session !== active || !active.mix) return;
        close();
        onEnded();
      }, { once: true });
      active.mix = await mixVoice(context, source, new URL('./worklet.js', import.meta.url).href,
        unison, { monitor: true });
      if (source.readyState === 'ended') throw Error('The microphone stopped.');
      return active.mix;
    } catch (error) {
      if (active === session) close();
      if (error.name === 'NotAllowedError') throw Error('Microphone access is blocked.');
      if (error.name === 'NotFoundError') throw Error('No microphone was found.');
      throw error;
    }
  }
  return { open, close, current: () => session?.mix };
}
