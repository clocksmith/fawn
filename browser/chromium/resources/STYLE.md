# Fawn browser resource style

Authored browser C and C++ bridges and controls follow the [native adapter rules](../../../runtime/c/STYLE.md#native-adapter-subset).
Run `make -C runtime/c check-style` from the repository root after changes.

Follow the [Doe JavaScript style guide](../../../packages/doe-gpu/STYLE.md) for
authored JavaScript. Use local ES modules for the Cycle, which the native
packager links for offline launch. Dreamvision's classic-script entry loads the
vendored renderer first. Keep its authored scripts dependency-ordered and give
each one a single named interface until the offline entry supports ES modules.

- The UI owns input, focus, status, and presentation. The trial runner owns the
  review lifecycle and the point where a validated candidate becomes original.
- GPU state adapters own resource copies and release. Keep simulation rules,
  frame sampling, and scoring in the application. Preserve the original on
  unsuccessful or cancelled Apply.
- Use the shared Fawn control styles. Keep the hosted and offline control flows
  aligned. List Dreamvision assets in `dreamvision/package-assets.json` for
  both packaging paths.
- Treat the vendored renderer as an upstream input. Keep its license and pin.
  Exercise the native and hosted entries before claiming parity.
