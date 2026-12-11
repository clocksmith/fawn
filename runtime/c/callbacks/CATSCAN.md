# CATSCAN: C callback payloads

Parent: [C compiler and runtime](../CATSCAN.md)

## Target

Own native callback payload allocation, publication and retirement with explicit event and full-call instance lifetime.

## Authority

- Owns one callback payload allocation, context transfer, event lease and readiness-call lease.
- Does not own future selection, typed API resources, device/backend objects, task scheduling or production selection.

## Scope

- Includes this independent C owner and its default-off retained native adapter.

## Contracts

- Inputs: [payload contract](CONTRACT.md), [retained seam](integration/CONTRACT.md), [accepted futures](../futures/CONTRACT.md).
- Outputs: [plain-C API](include/doe_callbacks.h), owned reply lifetime and explicit pre-transfer errors.

## Invariants

- The accepted future queue is the only pending list and identity source.
- Callback/resource cleanup precedes retirement, payload free and event lease release.
- A full-call lease outlives callback-driven payload and last-caller release.
- Failed allocation consumes no identity or reference and leaves context with its caller.
- Retained typed deliverers own API statuses, resources and borrowed pointee lifetimes.
- The labeled Zig reference and historical evidence remain intact, never qualifying in place of C; CPU rejection-path evidence never qualifies GPU success.

## Acceptance

- Independent C/native tests cover the [frozen obligations](CONTRACT.md#acceptance-before-implementation-admission), actual retained consumers and reversible build selection before migration claims.
- Evidence: [independent acceptance and reproduction](RESULTS.md).

## Non-goals

- New scheduler, device-loss or successful pipeline ownership, production replacement, GPU execution and performance claims.

## Freedom

Any implementation is permitted if it preserves these boundaries and passes the acceptance evidence.
