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
| Shared control and focus styling for the start page and Dreamvision | `fawn-ui.css` |
| Frame submission, page lifecycle, controls and completed-frame meter | `fawn-cycle.js` |
| DreamVision scene mounting and export | `fawn-dreamvision.js` |
| GPU transfer kernels | `fawn-cycle-transfers.js` |

The sequence is Flows (8-second hold, 6-second blend), Magnets (8 + 4), then
Particles (8 + 4): 38 seconds of visible time. The clock returns one set of named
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
repel in Particles or drag to sweep. Settings offers half, standard and double
hand force independently of the particle count.
Standalone demos retain their previous global interaction response.

**Move** uses the scene's forces. **Draw** inks the same canvas immediately.
Scenes keep cycling in either mode. Choose a scene to hold it or choose
**Pause** to stop the animation. After 600 ms without another stroke, the
particles gather where you drew. Switching to **Move** applies pending strokes
immediately. **Undo** and **Clear** edit the sketch. Escape discards pending
strokes. Scene transitions keep the same sketch and particle population.

The bottom toolbar keeps **Scene** and **Export** in fixed positions as drawing
actions change. **Move**, **Draw**, **Pause**, and **Settings** share the bottom
row. The FPS readout sits beside GitHub, with its graph inside Settings. Under
**Export**, **Save PNG** captures the rendered canvas, including the current
scene with no sketch or a paused frame. **Record animation** captures the live
canvas until **Stop and save**, using WebM or MP4 according to browser support.

Flow relief uses the cell-centred height and central-difference normal treatment
from the standalone shader before `8e5e6b113`, with current smooth pigment and
lighting. The renderer's `flowCellRelief` and `flowCellPigment` switches isolate
that appearance from solver math; they do not change simulation resolution or
frame scheduling. The alternate full-cell pigment preview is outside the repo.

## Shader editing and packaging

Edit `fawn-flow-shaders.js` and `fawn-wave-shaders.js` directly. The app imports
these readable modules; there is no generated shader bundle or source projection.

```sh
node browser/chromium/tests/test-fawn-cycle.mjs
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

Choose **Scene → DreamVision**, then choose **Try gravity**. DreamVision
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
