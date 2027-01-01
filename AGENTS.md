# Fawn code agent

When working inside Deco, follow the shared operating and safety rules in
[the workspace instructions](../AGENTS.md). This file adds Fawn's build,
verification and ownership guidance. Standalone checkouts use this file directly.

## Start with the code

This file routes work in the Fawn repository, including its Doe GPU component.
The canonical checkout is `deco/fawn`; do not create a `deco/doe` alias.
Sibling repositories have their own instructions.
Read the code you change and trace its real consumer. [Project goals](GOALS.doc.jsonl),
[intent.json](intent.json), `catscan.json` files, [component charters](docs/component-charters.doc.jsonl)
and the [component index](docs/component-index.json) are references: open them
when a question needs them, not as a checklist before editing. Update a charter
when you deliberately move a boundary.

The table is a lookup for where each kind of change keeps its owner docs, not a
reading list.

| Change | Read at the owner |
| --- | --- |
| Compiler, native objects, backend or ABI | [Default C runtime map](runtime/c/README.md), [C work guide](runtime/c/AGENTS.md), [C style](runtime/c/STYLE.doc.jsonl), relevant [architecture](docs/architecture.doc.jsonl) section |
| Native C/C++ integration | [Adapter subset](runtime/c/STYLE.doc.jsonl#native-adapter-subset), adapter's charter and README |
| C runtime (`runtime/c`) | [C work guide](runtime/c/AGENTS.md), [C style](runtime/c/STYLE.doc.jsonl), [migration gates](docs/c-migration/MIGRATION.doc.jsonl); owner-focused checks under the C work guide |
| JavaScript package | [Package README](packages/doe-gpu/README.md), [JavaScript style](packages/doe-gpu/STYLE.doc.jsonl); native addon: [addon guide](runtime/bridge/webgpu-addon/AGENTS.md) |
| Python tools or evidence | [Python style](bench/STYLE.doc.jsonl), owning tool's help/tests; [benchmark front door](bench/README.md) when running workloads |
| Config or contract | [Config style](config/STYLE.doc.jsonl), owning schema and applicable [process law](docs/process.doc.jsonl) section |
| Formal proof or trace | [Lean guide](pipeline/lean/README.md), [Lean style](pipeline/lean/STYLE.doc.jsonl), or [trace guide](pipeline/trace/README.md), according to the changed boundary |
| Improvement agent | [Agent guide](pipeline/agent/README.md) |
| Documentation or retained artifacts | [Documentation owners](docs/INDEX.doc.jsonl), [status policy](docs/status/README.md), [evidence retention](reports/README.md) |
| Performance or claim | [Performance contract](docs/performance-strategy.doc.jsonl), [benchmark front door](bench/README.md), [benchmark skills](SKILLS.doc.jsonl); inspect bound artifacts before making a claim |
| Installation, toolchain or upstream code | [Upgrade policy](docs/upgrade-policy.doc.jsonl), [licensing](docs/licensing.doc.jsonl), integration's existing runbook |

Public/internal/archive classification belongs to
[tool surfaces](config/tool-surfaces.json) and [internal tooling](docs/internal-tooling.doc.jsonl).
The [glossary](docs/glossary.doc.jsonl) owns product names. Use the
[ONNX installation guide](docs/onnx-vulkan-installation.doc.jsonl) for existing ONNX
distribution and [Cerebras front door](docs/cerebras.doc.jsonl) for that lane.

## Work selection

[Project goals](GOALS.doc.jsonl) and [the thesis](docs/thesis.doc.jsonl#three-proofs) describe the
current direction; within it, pick the most ambitious useful work and build it.
Commercial strategy and the ordered roadmap remain private.

## Development verification

Follow [focused verification](docs/process.doc.jsonl#development-verification) and
[refactor law](docs/process.doc.jsonl#refactor-law). Use the touched behavior's test;
full suites, physical GPU runs and release qualification remain separate.
Once relevant checks pass, continue unless another change, failure or concrete
unresolved question warrants more. A local pass proves only its exercised scope.

## Git workflow and handoff

Follow the workspace Git delivery and reporting rules in `../AGENTS.md`. Keep generated output and local archives out of commits under the [retention policy](reports/README.md#retention), and update a contract's owner, consumer, and checks together.

Edit goals in `ouroboros/deco/mesh/registry/goals/fawn.json`.
