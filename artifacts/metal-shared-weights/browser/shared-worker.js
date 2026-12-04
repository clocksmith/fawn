// Stock-browser control: one device and one copy of the weights for every tab of this origin.
import { openDevice, uploadWeights, openSession, wallMs } from './fixture-core.js';
let device = null, weights = null, adapter = null, loading = null;
const guarded = async (work) => { try { return await work(); } catch (error) { return { ok: false, reason: String(error?.message || error) }; } };
self.onconnect = (event) => {
  const port = event.ports[0];
  let session = null;
  port.onmessage = async ({ data }) => {
    let result;
    if (data.op === 'load') result = await guarded(async () => {
      const marks = { start: wallMs() };
      const uploaded = loading === null; // Only the first tab uploads; later tabs reuse the copy.
      loading ??= (async () => { const opened = await openDevice(); device = opened.device; adapter = opened.adapter; marks.deviceOpen = wallMs(); weights = await uploadWeights(device, data.weightWords, marks); })();
      await loading;
      session = openSession(device, weights, data.weightWords, data.seed); marks.sessionOpen = wallMs();
      return { ok: true, adapter, weightBytes: data.weightWords * 4, origin: self.location.origin, uploaded, marks };
    });
    else if (data.op === 'step') result = await guarded(() => session.step(data.count));
    else if (data.op === 'destroyDevice') result = await guarded(async () => { device.destroy(); return { ok: true }; });
    port.postMessage({ id: data.id, result });
  };
};
