# Physical calibration checks

`check.mjs` writes test signals and checks recordings made with them. It works on files only and
never opens an audio device. No physical recording has been checked yet.

A pass covers the supplied files. It cannot show that the cables, the app or the person were as described.

## Record

Use wired equipment at 48 kHz and save 24-bit PCM or 32-bit float WAV. Record two channels together
on one recorder:

- Channel 0: the signal fed to the app's microphone input
- Channel 1: the app's headphone output

Record through analog inputs. Exact digital silence of 10 ms or more on either channel counts as a
dropout and fails, unless it is padding at the very start. Start recording before playback. The checks find the signal in channel 0 and allow
for clock drift between the player and the recorder. Use `--reference` and `--return` for other
channel numbers.

## Check

Run from this directory with Node 22.

```sh
node check.mjs stimulus DIR                          # chirps.wav, stop-marker.wav, stop-tone.wav
node check.mjs settings settings.json                # MediaStreamTrack.getSettings() from the app
node check.mjs chirps loop.wav --timestamps ts.json  # delay from channel 0 to channel 1
node check.mjs stop stop.wav                         # time from the marker to a silent output
node check.mjs consent-template raw_48k.wav > consent.json
node check.mjs recording consent.json                # room recording of at least 15 minutes
```

Each check prints JSON. Exit code 0 is a pass, 1 is a failed check and 2 is a usage or file error.

- **Chirps:** `ts.json` is an array of `AudioContext.getOutputTimestamp()` results from the app,
  from just before the first chirp to just after the last. Leave out the rest of a longer log, because
  clock drift is judged over the whole array. The check fails without timestamps. It also fails when
  the return arrives within 128 samples, which means crosstalk or a copied channel, or when a louder
  return follows the measured one. An interrupted playback is skipped if a complete one follows.
  Read `returnLevelDb`, the return level relative to the reference. A very low value suggests a leak
  between channels, which the check cannot tell from a quiet app when nothing louder follows.
- **Stop:** the app must be playing the 440 Hz tone and must stop it itself. Start both files together.
  `stop-tone.wav` continues for 30 seconds after the marker, so replaying the pair fails. Keep recording
  for at least 0.9 seconds after the marker. The marker only records the time of abandonment. It does
  not tell the app to stop. The check cannot tell an app that stopped from a cable that was pulled.
  Also record a control with the same wiring, in which the app is never told to stop. The control must fail
  this check. Log the app's stop time and reason, and label an explicit off separately from a detected
  abandonment. The result covers the electrical headphone output, not sound at the ear.
- **Room recording:** the template fills in the file's hash and format. The speaker and operator supply
  every `null` field. Keep the WAV beside `consent.json`, and keep both out of the repository.

## Still needed for a physical run

- The app has no way to play the tone as its forecast or to stop it when the marker sounds. The tone must go
  through the real forecast queue and fade, and stop by the route being measured.
- The app does not log when or why it stopped.
- The app does not save `getOutputTimestamp()` results or track settings.
