# Physical calibration checks

`check.mjs` writes test signals and checks recordings made with them. It works on files only and
never opens an audio device. `rig.html` is the page that runs the app side of the test. No physical recording has been checked yet.

A pass covers the supplied files. It cannot show that the cables, the app or the person were as described.

## Record

Use wired equipment at 48 kHz and save 24-bit PCM or 32-bit float WAV. Record two channels together
on one recorder:

- Channel 0: the signal fed to the computer's audio input
- Channel 1: the computer's headphone output

Record through analog inputs. Exact digital silence of 10 ms or more on either channel counts as a
dropout and fails, unless it is padding at the very start. The checks find the signal in channel 0 and
allow for clock drift between the player and the recorder. Use `--reference` and `--return` for other
channel numbers.

1. Run `python3 -m http.server --bind 127.0.0.1` in `browser/chromium/jinxycat` and open
   `http://127.0.0.1:8000/experiments/waveform/calibration/rig.html` in Chrome.
2. Choose a check, confirm that everything is wired, and press Start. The page refuses an input that is
   not raw 48 kHz audio.
3. Start the recorder, then play the file that the page names into the input from another device.
4. Wait at least a second after the file ends, press Finish, and save the page's files beside the recording.

The page keeps no audio. It stops if you leave the tab.

## Check

Run from this directory with Node 22.

```sh
node check.mjs stimulus DIR                          # chirps.wav and stop-input.wav
node check.mjs settings settings.json                # input settings saved by the page
node check.mjs chirps loop.wav --timestamps ts.json  # delay from channel 0 to channel 1
node check.mjs stop stop.wav --run run.json          # time from the marker to a silent output
node check.mjs consent-template raw_48k.wav > consent.json
node check.mjs recording consent.json                # room recording of at least 15 minutes
```

Each check prints JSON. Exit code 0 is a pass, 1 is a failed check and 2 is a usage or file error.

- **Chirps:** the page plays its input straight back. The check fails without the page's timestamps. It
  also fails when the return arrives within 128 samples, which means crosstalk or a copied channel, or
  when a louder return follows the measured one. An interrupted playback is skipped if a complete one
  follows. Read `returnLevelDb`, the return level relative to the reference. A very low value suggests a
  leak between channels, which the check cannot tell from a quiet app when nothing louder follows.
- **Stop:** the page plays a 440 Hz tone through the lab's forecast queue and fade. `stop-input.wav` is a
  360 Hz carrier in place of speech, which ends at a marker. Keep recording for at least 0.9 seconds after
  the marker. Record each route separately:
  - *Input goes quiet:* the lab's own stop gate must notice.
  - *Explicit off:* the page sees the marker and sends an off message, as a button would. This adds the
    message delay and up to 2 ms to find the marker.
  - *Control:* the app is never told to stop, so this recording must fail.

  The tone starts at a random moment, which `run.json` records with the time and reason of the stop. The
  check requires the recorded tone to be as long as the app says, within 1 ms, and times the stop from
  where the tone starts. The tone must be unbroken
  from its start to the marker. A pulled cable or another run's log therefore fails. Keep each log with its
  recording: two runs can still match by chance, about once in 350. A pass means the output fell by
  40 dB within 30 ms, not that it is silent. It covers the electrical headphone output, not sound at the
  ear, and the forecast route, not the live companion.
- **Room recording:** the template fills in the file's hash and format. The speaker and operator supply
  every `null` field. Keep the WAV beside `consent.json`, and keep both out of the repository. See [CONSENT.doc.jsonl](CONSENT.doc.jsonl) before recording anyone.

## Limits

- In a digital run with no audio hardware, the forecast route took up to 18.5 ms to reach -40 dB after its
  input went quiet. That leaves about 11.5 ms of the 30 ms limit for the input and output path.
- The quiet-input route compares the input with the carrier's level. In synthetic tests, noise of 0.002 RMS, a DC
  offset of 0.01 and 60 Hz hum with a 0.01 peak all stopped within 30 ms, 240 runs each. Noise of 0.01 RMS spoiled
  26 of 80 runs with the carrier 5 dB above it, and none of 160 at 14 dB or more. Raise the carrier or lower the
  noise if this route fails.
- In headless Chrome with no sound card, the output timestamps drifted by up to 13 ms, over the 3 ms limit
  of the chirps check. Real devices have not been tried.
- The rig has only been run with synthetic audio. No microphone or sound card has been tested.
