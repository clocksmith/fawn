// Generated tracks stand in for the camera or microphone they were made from.
const dressed = Symbol('Fawn track');
// The call asks its track about its device, so answer for the device behind it.
export function dress(track, source, release = () => {}, users = { live: 0 }) {
  users.live++;
  track[dressed] = true;
  const stop = track.stop.bind(track), clone = track.clone.bind(track), settings = track.getSettings.bind(track);
  let stopped = false;
  const own = (name, value) => Object.defineProperty(track, name, { configurable: true, value });
  Object.defineProperty(track, 'label', { configurable: true, get: () => source.label });
  // Video reports the size actually sent; audio is the microphone's own.
  own('getSettings', () => (track.kind === 'audio' ? source.getSettings()
    : { ...source.getSettings(), ...settings(), deviceId: source.getSettings().deviceId }));
  own('getCapabilities', () => source.getCapabilities());
  own('getConstraints', () => source.getConstraints());
  own('applyConstraints', constraints => source.applyConstraints(constraints));
  own('clone', () => dress(clone(), source, release, users));
  own('stop', () => {
    stop();
    if (stopped) return;
    stopped = true;
    if (--users.live === 0) { source.stop(); release(); }
  });
  // Unplugging the device ends what was made from it.
  if (track.kind === 'audio') source.addEventListener('ended', () => {
    if (stopped) return;
    track.stop();
    track.dispatchEvent(new Event('ended'));
  });
  return track;
}
// Copying a whole stream skips the track's own clone, which would lose count of who still needs the device.
const cloneStream = MediaStream.prototype.clone;
MediaStream.prototype.clone = function clone() {
  const tracks = this.getTracks();
  return tracks.some(track => track[dressed]) ? new MediaStream(tracks.map(track => track.clone())) : cloneStream.call(this);
};
