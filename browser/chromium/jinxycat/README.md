# Jinxycat

The voice library behind Unison on canvascontext.com, in the Fawn call extension and on Jinxycat's own page.
Edit voice code here and nowhere else.

| File | What it does |
| --- | --- |
| `unison.mjs` | Hears pitch, voicing and loudness every 5 ms, stops when the person stops, and speaks a known sentence with them |
| `live.mjs` | A second voice for any words, made from what was just said. Live monitoring leads slightly on steady vowels |
| `worklet.js` | Runs `live.mjs` on the browser's audio thread |
| `room.mjs` | Works out when people in a room start and finish a line, even while the app is talking, and spots the app's own words in a transcript. `pauses` finds where in a line somebody else may have taken over |
| `mic.mjs` | Opens the microphone and mixes in the second voice |
| `index.mjs` | Everything above, for import |

Prediction in `live.mjs` happens only in `LiveCompanion.listen()`, and reaches only the live monitor.
Recordings and calls never contain predicted sound.

`room.mjs` waits for a pause of up to 600 ms before a line ends, so it never decides when a live second voice
stops. Run it outside the audio thread. Its levels were set with computer voices and noise, not with real people
in a room. `createEcho` compares words; it does not remove sound.

After a change:

```bash
node scripts/build-fawn-call.mjs   # from browser/chromium: writes resources/fawn-voice.js, resources/fawn-voice-worklet.js and the extension
node jinxycat/sync.mjs             # copies unison.mjs to public/jinxycat in a sibling Simulatte checkout
```

`resources/fawn-voice.js`, `resources/fawn-voice-worklet.js` and Simulatte's `public/jinxycat/unison.mjs` are copies.
`unison.mjs` must stay a single file without imports: Jinxycat's tools load it on its own.
