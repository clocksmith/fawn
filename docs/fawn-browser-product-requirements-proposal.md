# Fawn browser scope

**Fawn is a WebGPU-focused browser.** It runs web applications on Doe, its own
WebGPU implementation, at the browser's actual WebGPU boundary. Ordinary
browsing stays usable so GPU workflows can run in ordinary pages.

Out of scope:

- daily-driver browser replacement;
- sync;
- general-purpose agent automation.

Shared workspaces, delegated work, consequential actions and recovery belong to
Gammatron, the workspace service. Fawn keeps the browser integration that hosts
it. The narrow Review Inbox exception is described in
[its README](../browser/extension/review-inbox/README.md).

Publication of a Fawn release (milestone M4 in
[`browser-milestones.json`](../browser/chromium/bench/workflows/browser-milestones.json))
is paused until the byline, licence and patch release are resolved. Release
qualification is tracked separately from publication.

This note replaces the full browser requirements proposal, which is maintained
privately. The earlier public text remains in Git history.
