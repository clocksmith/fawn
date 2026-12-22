// The live microphone with an optional second speaker, as one audio track. Used by Record and by the call extension.
const START_LIMIT_MS = 1000;
const within = (promise, message) => Promise.race([promise,
  new Promise((resolve, reject) => setTimeout(() => reject(Error(message)), START_LIMIT_MS))]);

// Takes ownership of the context, and closes it on failure or close().
export async function mixVoice(context, source, url, on) {
  try {
    await context.audioWorklet.addModule(url);
    context.resume();
    // A context that is not allowed to run would silence the person.
    if (context.state !== 'running') await within(new Promise(resolve =>
      context.addEventListener('statechange', () => context.state === 'running' && resolve())), 'Audio could not start.');
    const channels = source.getSettings().channelCount ?? 1;
    const node = new AudioWorkletNode(context, 'fawn-voice', { outputChannelCount: [channels] });
    await within(new Promise(resolve => {
      node.port.onmessage = ({ data }) => {
        if (data.ready) resolve();
        else console.warn('Fawn: the companion stopped; the microphone continues.', data.error);
      };
    }), 'The companion could not start.');
    const output = context.createMediaStreamDestination();
    output.channelCount = channels;
    context.createMediaStreamSource(new MediaStream([source])).connect(node).connect(output);
    const set = value => node.port.postMessage({ on: value });
    set(on);
    return { track: output.stream.getAudioTracks()[0], set, close() {
      node.port.postMessage({ close: true });
      context.close();
    } };
  } catch (error) {
    context.close();
    throw error;
  }
}
