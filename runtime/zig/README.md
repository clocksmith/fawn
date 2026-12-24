# CSL tools

What is left of the Zig runtime: five Cerebras (CSL) command line tools that have
no C version, with their tests and example inputs. They are
[parked and opt-in](../../docs/csl-quarantine.md). Nothing else in the repository
is built from this folder; the WebGPU runtime and compiler are in
[`runtime/c`](../c/README.md).

With Zig 0.15.2, from this folder:

```sh
zig build csl -Denable-csl=true
zig build test-csl -Denable-csl=true
```
