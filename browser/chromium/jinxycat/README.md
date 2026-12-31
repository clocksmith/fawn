# Jinxycat

The Fawn call extension and Jinxycat Studio share the voice engines in this directory.
Edit the engines here. The Studio interface lives in Simulatte's `public/jinxycat`.

| File | What it does |
| --- | --- |
| `unison.mjs` | Hears pitch, voicing and loudness every 5 ms, stops when the person stops, and speaks a known sentence with them |
| `live.mjs` | A second voice for any words, made from what was just said. Live monitoring leads slightly on steady vowels |
| `worklet.js` | Runs `live.mjs` on the browser's audio thread |
| `room.mjs` | Works out when people in a room start and finish a line, even while the app is talking, and spots the app's own words in a transcript. `pauses` finds where in a line somebody else may have taken over |
| `mic.mjs` | Opens the microphone and mixes in the second voice |
| `index.mjs` | Everything above, for import |

`LiveCompanion.sample()` returns a reactive voice. Its `monitorOut` property holds a second
version with optional pitch and volume prediction during steady vowels. The call worklet
sends the reactive voice in Follow mode and routes `monitorOut` into the outgoing mix only
when the user selects Predict. Local headphone playback is a separate opt-in output.

`room.mjs` waits for a pause of up to 600 ms before a line ends, so it never decides when a live second voice
stops. Run it outside the audio thread. Its levels were set with computer voices and noise, not with real people
in a room. `createEcho` compares words; it does not remove sound.

From `browser/chromium`, check the engines and build the extension with

```bash
node jinxycat/sync.mjs --check --part waveform
node jinxycat/sync.mjs --check --part engine
node scripts/build-fawn-call.mjs
```

Run `node jinxycat/sync.mjs [--part engine|waveform|all]` after editing the shared engines
(`unison.mjs`, `live.mjs`) or waveform compare modules (`experiments/waveform/{compare,capture,timing,samples}.mjs`
and `samples.json`) to update the sibling Simulatte checkout. Plain `node jinxycat/sync.mjs --check`
checks both parts and currently reports `live.mjs`, because Simulatte still carries the older live engine.
Keep `unison.mjs` self-contained because Jinxycat's tools load it on its own.
The extension build packages Studio in `out/fawn-call/jinxycat` using the local engines.
It writes no voice files to the CanvasContext site.

The Chrome Studio's [Waveform Lab](experiments/waveform/README.md) tests a separate
sample predictor on short microphone takes. Its predictions stay in the lab.
