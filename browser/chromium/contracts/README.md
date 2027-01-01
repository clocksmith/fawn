# Contracts Index

This directory contains contract drafts for the Chromium WebGPU lane.

Chromium hooks and browser-runtime integration are added only when measured
benefits justify their compatibility and maintenance costs. Every draft here,
including any execution cadence, approval schedule, or release name it states,
applies only after that selection; no draft authorizes integration work or a
standing maintenance commitment by itself. Fawn's durable browser workspaces
above stock Chromium are governed by the
[workspace contract](../../../docs/fawn-workspace-contract.doc.jsonl), not these drafts.

These files define candidate module boundaries and promotion expectations before implementation.

Archived Track B module filenames retain their historical `fawn-*` identifiers
because the archived schemas and fixtures still use those ids.

## Files

1. `runtime-selector-and-fallback.contract.doc.jsonl`
   - Track A runtime selection, kill switch, denylist, and fallback contract.
2. `fawn-2d-sdf-renderer.contract.doc.jsonl`
   - Track B 2D SDF/MSDF renderer module contract.
3. `fawn-path-engine.contract.doc.jsonl`
   - Track B path processing and fallback contract.
4. `fawn-effects-pipeline.contract.doc.jsonl`
   - Track B effects graph contract.
5. `fawn-compute-services.contract.doc.jsonl`
   - Track B internal compute services contract.
6. `fawn-resource-scheduler.contract.doc.jsonl`
   - Track B resource and submit-cadence scheduler contract.
7. `module-contract-matrix.doc.jsonl`
   - Cross-module input/output schema fields, required gates, and rollout KPIs.
8. `browser-benchmark-superset.contract.doc.jsonl`
   - Layered browser benchmark superset contract (`L0`/`L1`/`L2`) and projection/gate rules.
   - includes hash-synchronization, status-code taxonomy, cadence, and promotion-approval policy.
9. `browser-claim-methodology.contract.doc.jsonl`
   - Forced-runtime browser claim methodology and required runtime-selection
     artifact fields.
10. `browser-responsibility-map.contract.doc.jsonl`
   - CPU/GPU browser responsibility map contract and claim-candidate binding
     rules.
11. `browser-gpu-flight-recorder.contract.doc.jsonl`
   - Page-level GPU capture artifact contract for shaders, IR, backend output,
     command graphs, frame hashes, timings, and typed failures.
12. `browser-canvas-webgpu-fusion.contract.doc.jsonl`
   - Canvas 2D, WebGPU, image-filter, and presentation graph-sharing probe
     contract.
13. `browser-shader-links.contract.doc.jsonl`
   - Developer-visible source-to-IR-to-backend shader provenance contract.
14. `browser-gpu-scheduler.contract.doc.jsonl`
   - Page-level GPU scheduler probe contract for WebGPU, canvas, video, CSS
     effects, local AI, and compositor-adjacent work.
15. `browser-webgpu-effect-experiment.contract.doc.jsonl`
   - WebGPU-backed browser visual effect experiment contract that keeps
     layout, accessibility, and security semantics browser-owned.
16. `browser-local-ai-workloads.contract.doc.jsonl`
   - Browser local AI workload and receipt contract for embeddings, ranking,
     image/video transforms, and model inference.
17. `browser-pipeline-cache-receipts.contract.doc.jsonl`
   - Developer-visible cache hit/miss and pipeline creation receipt contract.
18. `browser-fallback-explanations.contract.doc.jsonl`
   - Developer-visible unsupported-capability and fallback explanation
     contract.
19. `browser-media-path-probe.contract.doc.jsonl`
   - External texture, external image copy, and shared texture/import probe
     contract.
20. `browser-recovery-parity.contract.doc.jsonl`
   - Dawn-vs-Doe crash, hang, device-loss, validation-error, and recovery
     parity contract.
21. `browser-cts-subset.contract.doc.jsonl`
   - Browser CTS subset contract for paired Dawn and forced-Doe evidence.
22. `browser-published-release.contract.doc.jsonl`
   - Published Chromium-family browser release contract for downloadable
     forced-Doe Chromium browser artifacts, per-run receipts, Dawn-vs-Doe comparison mode,
     hosted proof gallery with public comparison links, and local diagnostics
     page requirements.
23. `../bench/workflows/browser-milestones.json`
   - schema-backed M0-M6 status manifest for current nursery state and local evidence.

## Contract Rules

1. Every contract must define:
   - input shape,
   - output artifacts,
   - failure taxonomy,
   - fallback policy,
   - gate coverage,
   - promotion criteria.
2. Any runtime-visible field promoted from these drafts must gain:
   - schema entries under `config/*schema*.json`,
   - status/process updates when behavior changes.
3. No draft in this directory may silently alter core runtime behavior.

## Draft Status

All contracts here are `draft` and non-binding until promoted through Doe stage and gate policy.
