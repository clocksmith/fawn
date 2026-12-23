# CanvasContext artwork

Start at `fawn-cycle.html`. The homepage uses one WebGPU canvas and one resident parcel
population; scenes change the forces and appearance of that material.

| Change | Owner |
| --- | --- |
| Scene order, labels, hold time and outgoing blend duration | `fawn-scenes.js` |
| Quintic smootherstep, named scene weights, visible-time clock and handoff events | `fawn-cycle-clock.js` |
| Pointer stroke accumulation, charge/release and one-time frame consumption | `fawn-cycle-interaction.js` |
| Scene field passes and arrival preparation | `fawn-scene-passes.js` |
| Buffer lifetime, bindings, uniform packing and parcel dispatch | `fawn-cycle-gpu.js` |
| Parcel forces, retained position/velocity/pigment, gather and release | `fawn-parcels.js` |
| Shared surface/point footprints, relief, lighting and trails | `fawn-parcel-renderer.js` |
| Mark geometry, boundary field and formation response | `fawn-formation.js` |
| Camera consent, frame capture, and person arrival or departure | `fawn-camera.js` |
| Person mask network, run as WGSL on the page's device | `fawn-person.js`, `fawn-person.bin` |
| Silk currents, travel, pigment and lighting | `fawn-silk.js` |
| Camera frame and mask to persistent sites, outline distances and colour | `fawn-portrait.js` |
| Shared control and focus styling for the start page and Dreamvision | `fawn-ui.css` |
| Frame submission, page lifecycle, controls and completed-frame meter | `fawn-cycle.js` |
| DreamVision scene mounting and export | `fawn-dreamvision.js` |
| GPU transfer kernels | `fawn-cycle-transfers.js` |

The sequence is Flows (8-second hold, 6-second blend), Magnets (8 + 6), then
Particles (8 + 6): 42 seconds of visible time. A blend is a pulse that travels
out from the centre. Liquid crystallises into facets on its way to Magnets, cracks and
breaks into drifting shards on its way to Particles, and swells and runs together on its way
back to liquid: each place belongs to the old scene until the front reaches
it and to the new one after, in both the forces and the picture. The clock returns one set of named
weights used by input, parcel forces and rendering. Only uniform packing turns
those into WGSL `theme.xyz` in flow / wave / particles order. `wave` is the stable
internal identifier for the scene labelled Magnets.

At blend start, `prepareScene(encoder, destination)` runs once. Entering Magnets
seeds the wave surface from the live flow. Entering Particles copies nothing.
Entering Flows deposits parcel pigment and momentum and clears pressure/curl.
Both neighboring field solvers run during the blend. Parcels advance once after
the solvers, then the shared renderer draws them; no handoff resets parcels.

Magnets reuses one source field across the frame's physics substeps. The
renderer computes magnetic slopes on the simulation grid and interpolates them
when shading the canvas. Only frames with a Particles contribution read and
write the trail textures. The host allows up to two frame submissions to await
GPU completion, which is still what the FPS meter counts.

## Opening and camera

The page opens with every parcel on the fawn, holds it for 3.5 seconds, then
releases it into Flows. The page asks for the camera
as it opens; the browser remembers the answer for the site, and the page
remembers **Stop** in `localStorage`. **Camera** turns it back on. It scatters the parcels and
gathers the same population into the person in view. A portrait holds its shape
through every scene and blend. Arrival eases over 6 seconds
(`CAMERA_POLICY.arrivalMs`). After 0.7 seconds with nobody in view the parcels
return to the fawn over 5 (`HOST_POLICY.returnS`). **Stop**, Draw, DreamVision, a hidden page and leaving the
page all release the camera. Returning to a hidden tab reopens a previously active camera. Frames are processed on this device and never sent;
the 222 KB model downloads only after permission. Camera is hidden on `file:`.

The outline raster's third channel holds the artwork mask (at most 1) or, for a
portrait, 2 plus a 21-bit colour. The fourth float of each site marks a portrait.
Portrait sites keep their place while the person still covers them.

`fawn-person.bin` is MediaPipe's selfie segmenter (Apache-2.0), repacked by
`scripts/build-fawn-person.mjs` from the source file whose hash it checks.

## Input and the mark

The cycle selects local interaction in its formation policy. Pointer movement
pauses further gathering; a held press frees nearby parcels from formation and
return forces in `fawn-parcels.js`. It does not separately dissolve the entire
mark. After the hand leaves, the same retained velocities carry material back.
Each guide follows the local current on a coarse displacement grid. A spring
steers each parcel toward its moving site. In Particles the sites also orbit
within the thickness of each feature. The renderer draws those same parcels in
each scene. Scene blends release the mark and carry every parcel into the next
field with its velocity intact.

Drag to stir Flows. Hold to attract in Magnets and release to scatter. Press to
repel in Particles or drag to sweep. **More** offers half, standard and double
hand force independently of the particle count.
Standalone demos retain their previous global interaction response.

**Draw** inks the same canvas immediately.
Scenes keep cycling while you draw. Choose a scene to hold it or choose
**More → Pause** to stop the animation. After 600 ms without another stroke, the
particles gather where you drew. **Done** applies pending strokes
immediately. **Undo** and **Clear** edit the sketch. Escape discards pending
strokes. Scene transitions keep the same sketch and particle population.

The center dock puts **Camera**, **Mic** and **Record** below the visual and sound
choices. Tap an effect to transition over four seconds and hold there. The marker moves
with the material, so changing your mind mid-way reverses or redirects the change without
a jump. **More → Effect → Cycle** returns to automatic changes. **More → Save PNG**
captures the rendered canvas, including a paused frame. Once someone has played, the
controls fade after four idle seconds and return with any movement or key. They stay
visible while using the microphone or recording.

**Mic** starts live audio without recording. The first visit selects **Unison**, which
plays the second voice through your headphones or speakers as you talk. Only the second
voice goes to playback; during steady vowels, live playback leads by the browser's
reported audio latency and drops back to reactive follow or silence on transitions and
stops, while recordings and calls keep zero lead. The microphone requests echo cancellation. Headphones work best.
Tap the speaker to mute or restore playback independently of the recording. **Solo**
keeps just the original microphone in the recording and sends nothing to the speakers.
Tapping either voice starts the microphone if needed. **Silent** or turning **Mic** off
releases it. A mode chosen on the switch is remembered; turning **Mic** off is not, so the next visit starts
on Unison again. Reloading never opens the microphone by itself.

**Record** saves the canvas to WebM or MP4 on **Stop and save**. A live microphone stays
on across takes. If Record opens it, the microphone closes at the end of the take.
Unison records both voices even when playback is muted. Recording continues with just
video if microphone permission is refused. Turning the microphone off during a take
silences the rest of it. The camera is requested separately unless turned off. Hiding
or leaving the page releases both devices and stops recording. The call extension
keeps its original single output. The voice is the [Jinxycat library](../jinxycat/README.md);
`fawn-voice.js` and `fawn-voice-worklet.js` are its copies, written by `scripts/build-fawn-call.mjs`.

Flows is liquid silk (`fawn-silk.js`). Each grid cell stores how far its material has
travelled; folds, pigment and light are functions of where it came from, so ribbons stay
sharp as they stretch, and the sheet relaxes over about five seconds. Its pigment also
feeds the dye field, which is the colour parcels carry into the next scene.
`fawn-person.js` matches consecutive camera frames on the GPU into a 64 × 64 velocity
field, which stirs the same fluid. Scene time, forces and fields share one step of at
most 33 ms, so a stalled frame slows all of them together.

## Shader editing and packaging

Edit `fawn-flow-shaders.js` and `fawn-wave-shaders.js` directly. The app imports
these readable modules; there is no generated shader bundle or source projection.

```sh
node browser/chromium/tests/test-fawn-cycle.mjs
node browser/chromium/tests/test-fawn-camera.mjs <chrome> <page URL> <person-then-empty.y4m>
node browser/chromium/tests/test-fawn-recorder.mjs <chrome> <page URL> <person.y4m>
python3 browser/chromium/scripts/package-fawn-resources.py --output /tmp/fawn-native
```

The native packager embeds the real module graph through an import map for
`file:` launch, without relaxing browser file-access protections. Its generated
HTML belongs only in build output. Hosted CanvasContext loads the direct modules;
D4DA packages one index page, and Firebase rewrites the existing legacy URLs to it.
On the packaged start page, **Settings** links to `fawn-build.json`, which
records the Fawn page source revision and a SHA-256 hash of each bundled page
asset. The GPU-process diagnostics establish the provider executing a request.

The five old standalone workloads live only under `bench/browser/fixtures/fawn/`
because maintained benchmark consumers use them. Fluid fixtures import these same
solver modules and keep their distinct benchmark rendering/interaction code.
`formation-material.js` there owns the old transported-sheet helpers. Historical
receipts retain their original source paths; new runs bind the moved fixture and
its shader dependencies. Benchmark fixtures are excluded from product packaging.

## Interactive Dreamvision trial

Open the page with `?scene=dreamvision`, then choose **Try gravity**. DreamVision
occupies the canvas area and has its own WebGPU device. The Cycle clock and its
GPU resources stay in place while you explore. Choose **Cycle** or another
scene to return to the same Cycle drawing. DreamVision is a manual selection.

Draw into the seeded scene or use it as supplied. Both previews run 60 fixed steps from
the same captured simulation state. Both previews can be applied. The score shows
whether a sampled frame put at least 25% of visible light in the middle band
while retaining at least 70% of the starting light. Apply reruns the setting on
an isolated candidate and compares all six sampled frames before replacing the
original. Reset restores the seed.

This offline interactive adaptation uses Dreamvision's MIT-licensed fluid
renderer at [b4f5f48b](https://github.com/nemolize/dreamvision/tree/b4f5f48b9e1430d1fc8c112115ae4c2669e5f784).
It copies application fields on one device. The browser-managed worker fork
and the separately instrumented Dreamvision benchmark have their own tests.
The product package needs no server, runtime downloads, or debugger.
See the [browser resource style](STYLE.md) for the runner, state adapter and
packaging boundaries.

To qualify the standard WebGPU copy baseline on an installed copy of Chrome:

```sh
node browser/chromium/scripts/qualify-dreamvision-copies.mjs /tmp/dreamvision-copies.json
```

The check alternates the full and selective policies, verifies the same six
sampled frames per preview, and records copy sizes from the submitted extents.
It reports renderer and pipeline creation separately from the warm preview.
The driver cache is uninstrumented. The test uses sandboxed Chrome and requires
a hardware adapter. The result describes the tested Chrome run.
To refresh the vendored renderer, run `dreamvision/vendor/build.py` with the
pinned upstream source tarball and the path to esbuild 0.28.2.

## Video calls

`extension/` is an unpublished Chrome extension that gives Google Meet and Zoom in the
browser a camera track made of the same material. It wraps `getUserMedia`, runs the
page's own modules, and fades between the plain camera and the effect chosen. While a call
holds a camera or microphone, the fawn on the call page opens the same two switches as the
toolbar popup; drag it out of the way, or tap it to fold them. Both start on Off and Solo.

The picture is drawn at the screen's pace, up to 60 frames a second, whatever the camera
gives. Finding the person runs beside it, once per camera frame. In a hidden tab the
camera sets the pace. One body of material per camera carries on through a new size and from
the lobby into the call. The call chooses its own bitrate, which still softens fine detail.

Frames and the person model stay on the device; the extension
makes no requests. With an effect already chosen, the call sees black until
the effect is ready, and black again if it fails, until someone picks Off. The person stays
recognisable, so this is not a disguise. It uses stock Chrome WebGPU and does not need Fawn.

```bash
node scripts/build-fawn-call.mjs   # writes out/fawn-call
node tests/test-fawn-call.mjs <Chromium that loads unpacked extensions> out/fawn-call <person.y4m>
```

The test uses a stand-in page on Meet's address and a WebRTC loopback, not a real call.

### Unison voice

**Unison** adds a second speaker who says what you are saying, as you say it. It reshapes
the live microphone: one pitch period at a time, it moves your voice to another register,
changes the apparent size of the vocal tract, and gives it a calmer melody of its own.
Low voices get a higher companion and high voices a lower one. It follows about 10 to 20 ms
behind and stops when you do. It is following, not predicting: it never says a word you
have not begun.

It is off until chosen, and can be turned on or off during a call. The microphone always
goes through the audio worklet; on Solo it comes out sample for sample. If the worklet cannot
start, the call gets the original microphone. Your own voice passes through at its original level, with the companion added at 0.8. Others hear
it; you do not hear it locally. Nothing is recorded, transcribed or sent anywhere else.

The voice is the [Jinxycat library](../jinxycat/README.md), running in an AudioWorklet. It uses no GPU: waiting for a result would take longer than the work.

```bash
node tests/test-fawn-voice.mjs <Chromium that loads unpacked extensions> out/fawn-call <person.y4m>
```

This test uses synthetic sentences and a mock microphone, plus a recording of a person if
`HUMAN` names one. With `WHISPER` set to a whisper.cpp model it also compares the words.
It is not a live call.

## Slow GPUs

Phones start with 32,768 particles, two physics steps and a device pixel ratio of at most
1.5. When frames arrive more than 17.6 ms apart, and the GPU is what they wait for, in two
measurements running, the page gives up camera rate, then canvas pixels (down to 0.75 per
CSS pixel, remembered for the next visit and undone if it does not help), then half its physics steps. Motion never slows.

The camera network is timed when it loads. A slow GPU runs it in up to six slices, one per
drawn frame, so the person updates less often but drawing does not wait. Reading the camera
and shaping the person happen in `fawn-portrait-worker.js`. Parcels are drawn at the lowest
resolution that keeps their radius at four texels. Settled scenes use smaller shaders
compiled after the first frame, and free silk skips the particle pass it would hide.
**More** shows the frame rate, canvas size and time to the first frame on the device.
