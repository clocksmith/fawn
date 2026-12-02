# Gammatron durable workspace

(**Naming boundary:** **Gammatron** (`browser/workspace/`, `@doe/blitzen`, formerly
"Blitzen" and earlier "Fawn Workspace") is the browser-agnostic durable workspace and workflow-memory
layer above stock Chrome; **Fawn** names the custom Chromium browser build and
**Doe** names the WebGPU runtime. Historical paths (`docs/status/fawn-workspace.md`,
`reports/fawn-workspace/...`) and strategy keys (`fawnWorkspace`) are retained so
frozen evidence hashes remain valid.)

The [workspace contract](../fawn-workspace-contract.md) owns authority,
observation/action binding and recovery. The [product client](../../browser/workspace/README.md#human-workspace-client)
adds explicit delegation, human takeover, scoped multi-page access and connected
investigation records above stock Google Chrome by default (with optional
hash-pinned Fawn browser selection). Planning remains outside the trusted
dispatcher. Restart returns control to the human without starting model calls.

Protocol 4 gives pages separate identities and permissions. Legacy journals and
omitted `pageId` inputs remain readable through the main-page compatibility path.
Service config schema 5 adds explicitly selected file uploads, bounded staging and
site-bound file grants without changing journal replay. The
[local upload checks](../../browser/workspace/README.md#explicit-file-uploads)
cover both adapters and human disclosure confirmation; real-site acceptance and
cross-platform upload qualification remain open.
The [implementation decision](../../reports/fawn-workspace/20261109-product-client/decision.json)
binds current development checks, local qualification and rejected promotion.
Its raw development evidence stays local; the projection is not a portable
replacement for semantic revalidation.

## Promoted boundary

The [strategy contract](../../config/doe-product-strategy.json) still binds the
previously admitted [platform evidence](../../reports/fawn-workspace/20261026-platforms/README.md)
and frozen differentiation suites to their recorded sources and controls. Their
scoped advantage concerns outcome ownership across interruption and scoped
observation. Scripted workflows show no material overall advantage over competent
stock automation. None of that evidence transfers automatically to the new client,
protocol, browser build or platform.

The opt-in [workflow API](../../browser/workspace/trace-dag.md) has
[matched Sonnet reuse evidence](../../reports/fawn-workspace/20261109-workflow-reuse/decision.json)
on a frozen synthetic application. The diagnostic establishes verified learning,
parameterized replay and safe fallback within that fixture. It preserves the
initial failed trial and all paired results; it does not promote the broader
product or establish superiority over scripted automation.

The opt-in [personal store](../../browser/workspace/workflow-store.md) adds local
account-isolated persistence, verified changed-form repair suffixes and explicit
loopback UI delegation for host-installed task definitions. Its
[process tests](../../browser/workspace/test/unit/workflow-store.test.js),
[synthetic browser check](../../browser/workspace/test/browser/workflow-store.test.js),
[separate-process repair check](../../browser/workspace/test/browser/workflow-repair.test.js)
and [UI workflow check](../../browser/workspace/test/browser/product-workflow-ui.test.js)
exercise publication, repair reuse and secret containment on synthetic forms.
[`engineering-investigation.js`](../../browser/workspace/src/workflows/engineering-investigation.js)
([unit check](../../browser/workspace/test/unit/engineering-investigation.test.js))
and the [`engineeringInvestigation`](../../config/fawn-engineering-investigation-suite.json)
differentiation suite cover incident evidence capture, foreign-origin skipping,
precondition guards, postmortem export and interruption recovery against the
revalidating Playwright control. In addition, the
[held-out and live-site runner](../../browser/workspace/qualification/held-out-and-live-investigations.js)
([browser check](../../browser/workspace/test/browser/held-out-investigations.test.js),
[diagnostic receipt](../../reports/fawn-workspace/20261110-heldout-and-live-investigations/decision.json))
evaluates `WorkspaceService` on stock Chrome against stock Chrome plus a local
tracker across three held-out local investigations (multi-page cache bleed with
ungranted-origin rejection, mid-run human takeover with stale-generation
rejection, and interrupted failover POST reconciliation with zero duplicate
commits versus one duplicate on unguarded retry) and two read-only live public
HTTPS investigations (`w3.org` + `developer.mozilla.org` with live
ungranted-origin rejection, and `rfc-editor.org` paired with local code
evidence), strictly separate from Doe GPU and Fawn browser runtime claims.
Pre-indexing DOM selector uniqueness in `page-query.js` and separating
ungranted-origin probe time from task timing (`d6e8fa805`) brought live
`completeTaskMs` to `3724.85ms` versus `2674.55ms` on `w3.org` + `developer.mozilla.org`
(`delegatedMs`: `694.21ms` vs `499.18ms`) and `1660.09ms` versus `1457.16ms` on
`rfc-editor.org` (`delegatedMs`: `239.92ms` vs `392.69ms`). On read-only
multi-page capture without interruption or authority handoff, stock Chrome plus
a local tracker still completes in less total wall-clock time than
`WorkspaceService` navigation setup and mediation (`productReleaseQualified:
false`). Together with the controlled [shopping comparison](../../browser/workspace/qualification/shopping/README.md),
these checks do not establish live-site merchant or ATS mutation support.

A [real-investigation handoff and reuse diagnostic](../../reports/fawn-workspace/20261116-handoff-and-reuse/decision.json)
runs one engineering investigation through a lost tracker acknowledgement, a
crash, a scripted human restart and a different model resuming
([`real-handoff.js`](../../browser/workspace/qualification/real-handoff.js)).
Fawn and stock Chrome plus a tracker passed every fixed acceptance check in all
six pairs with zero duplicate posts. At `052b5b0c23` Fawn used more planner
calls (21, 17, 21 versus 14, 15, 15), cost more and took longer in all three
pairs. At `bf865f931f` a resumed session checks each unknown action's recorded
completion condition on the live page before the planner runs, and the planner
view marks form-submitting controls; Fawn then used 12 calls versus 15 to 16,
about $2.26 versus $3.09 and 87 to 95 s versus 114 to 138 s in all three pairs.
That advantage was a product default, not something stock automation cannot
do: the stock control had no automatic outcome check. Given the same check
(`73de12f7a2`, `--stock-outcome-check`), both arms passed with 12 planner calls
at the same cost in all three pairs, and stock finished sooner in two of them
(mean 72.6 s versus 84.2 s). No advantage over that control is established on
this investigation. The tracker is a local fixture and the human step is
scripted. The same record binds an uncontaminated
[product workflow reuse run](../../browser/workspace/qualification/workflow-reuse.md#unmodified-product-revisions):
at `052b5b0c23`, 5 planner calls versus 18 for fresh planning with all 18 cases
correct but no elapsed-time advantage, because one browser shutdown stalled for
300 s. After the release bound (`d0f4680434`) one clean run completed in 25.8 s
with 5 calls versus 70.1 s with 17 for fresh planning; an earlier run at that
revision is retained as invalid because a planner timeout failed a control row.
The prepared stock script finished in 3.8 s with no model calls, so reuse does
not beat a script. A follow-up
[six-task, three-repeat ordinary workflow reuse benchmark](../../reports/fawn-workspace/20261117-ordinary-workflow-reuse/decision.json)
([`ordinary-workflow-reuse.js`](../../browser/workspace/qualification/ordinary-workflow-reuse.js),
[notes](../../browser/workspace/qualification/workflow-reuse.md#ordinary-multi-task-reuse-six-tasks-three-repeats))
at `7e9682b0e0` ran two form-fill tasks, two search-and-extract tasks (including
unmodified Simulatte `500167e0` `/system-diagram`) and two multi-page navigation
tasks from cold private workflow stores per repeat on stock Chrome `158.0.8127.36`
with `claude-sonnet-5-5` (72 browser runs, all 72 correct, zero submissions and
zero rejected site writes). Across the three repeats, saved-workflow reuse
finished the six-task suite in `12.284 s`, `12.859 s` and `13.479 s` (mean
`12.874 s`, SD `0.598 s`) with `0` model calls per repeat, versus `88.359 s`,
`89.030 s` and `105.720 s` (mean `94.370 s`, SD `9.835 s`) and `37` calls per
repeat for fresh planning, winning all 18 matched task-repeat pairs after one
verified `37`-call learning pass per repeat (mean `88.836 s`). The hand-written
Playwright script floor took `3.145 s`, `3.373 s` and `3.629 s` (mean `3.382 s`,
`0` calls), keeping the same claim boundary: reuse beats fresh re-planning, not
a prepared script. A separate
[controlled preflight of goal-aware overlapping-request reuse](../../reports/fawn-workspace/20261117-overlapping-requests-preflight/decision.json)
([`overlapping-requests-reuse.js`](../../browser/workspace/qualification/overlapping-requests-reuse.js),
[request rows](../../reports/fawn-workspace/20261117-overlapping-requests-preflight/request-rows.json),
[retained traces](../../reports/fawn-workspace/20261117-overlapping-requests-preflight/retained-traces.json))
separates goal completion predicates (`goalTerminals`) from shared `TraceDag`
nodes and exercises `63` task-completion cases, `9` lookalike-account refusal
cases and `3` ambiguous-target probes across `fawn-graph`, `stock-reusable-parts`
(parameterized helpers, preconditions, persistent notes and outcome checks) and
`fresh-planning`: all `63` task cases completed (`11`-step zero-call held-out
`A->C` composition on `R3`, `5+5`-step mid-path repair persistence on `R6`, and
`12`-step zero-call post-restart replay on `R7`), all `9` lookalike refusals and
`3` ambiguous probes stopped with zero pre-refusal actions or duplicate effects,
and the subsequent live comparison covers this workflow family
([approval spec](../../browser/workspace/qualification/overlapping-requests-approval.md),
[authoring-cost receipt](../../reports/fawn-workspace/20261118-overlapping-requests-approval/authoring-cost-summary.json):
`72` SLOC hand-written `R1..R8` script reaches `4.200 s` verified at `0` calls
after a `+11` SLOC manual `Gate_v2` patch, while `461`-SLOC `stock-reusable-parts`
spends `30` vs `22` planner calls/repeat and `17` vs `9` post-teaching calls for
the same `44/45` reused actions). With `TraceDag` machinery frozen,
[`overlapping-requests-reuse.js`](../../browser/workspace/qualification/overlapping-requests-reuse.js),
[`budget-ledger.js`](../../browser/workspace/qualification/budget-ledger.js), and
[`overlapping-requests-approval.md`](../../browser/workspace/qualification/overlapping-requests-approval.md)
enforce atomic pre-call spend/call reservations, predeclare paired latency/cost/economic-loss
rules (`--latency-claim faster|non-inferior`, classifying fewer calls with worse
time and higher USD as `stock-win`), separate teaching, repair, replay, retry and
safe-stop outcome buckets, require `6/6` zero-call completions on legitimate
lookalike page redesigns (`R9_legitimate_lookalike_redesign`), and cut 3-repeat
`$0` `fawn-graph` verified time from `20.588 s` down to `7.827 s` vs `5.633 s` on
`stock-reusable-parts` (`40 ms` bounded `valueSettleMs`, `63.36 ms`/action mean,
`0.274 s/call` break-even).

The live Sonnet comparison on stock Chrome met the predeclared composition gate for this workflow family. Both arms completed 21 of 21 tasks. Including teaching and repair, Gammatron took 56.670 seconds and 22 calls per seven-task repeat, versus 80.654 seconds and 35.33 calls for reusable helpers. Gammatron won all three paired repeats, with mean model usage of $0.1453 versus $0.3958. All six wrong-account refusals preceded any action, all three ambiguous targets stopped safely, and all six legitimate redesigns completed with zero calls. The result covers one fixture family. [Source, measured costs, and paired results](../../reports/fawn-workspace/20261120-overlapping-requests-live/decision.json)

Adjudicating the retained `256`-episode
[`20261118` scaling preflight](../../reports/fawn-workspace/20261118-multi-site-scaling-preflight/decision.json)
([adjudication](../../reports/fawn-workspace/20261119-multi-site-scaling-preflight/adjudication.json),
[`20261119` rerun](../../reports/fawn-workspace/20261119-multi-site-scaling-preflight/decision.json),
[curve](../../reports/fawn-workspace/20261119-multi-site-scaling-preflight/scaling-curve.json))
eliminated four `90 s` `stock-reusable-parts` verifier timeouts (`13.507 s` ->
`0.689 s`/task), restored Stock `hAB` + `persistentNotes` parity (`120` -> `110`
calls/order vs `78` on `fawn-graph` at `1.063 s`/task and `238` on `fresh-planning`
at `1.117 s`/task), replaced the uniform site template with four structurally
distinct DOM/control architectures (`dl`, `section`, `table`, `article`; `0.89 ms`
max DP lookup at `70` nodes; `1,295` bytes/workflow), and verified budget-enforced
same-origin read-only transfer on [`reploid` PR #6 (`7df3c3b63`)](../../browser/workspace/qualification/specs/reploid-pr6-readonly.json)
(`2` learn calls, `[0, 0]` reuse calls, `0` dispatched or blocked writes; no live
LLM speed or cost claim is made before an approved live run).

Investigation memory now follows source changes. The client re-reads every
saved repository source on resume or on request, saves a changed file as the
next revision of the same evidence record, and reports
([`validity.js`](../../browser/workspace/src/client/validity.js)) which records
rest on it and need rechecking, which still hold, which explanations were
already rejected and the next useful step. Competing explanations are
`hypothesis` records; supporting or rejecting one needs a reason and a record it
rests on. A [controller and planner check](../../browser/workspace/test/unit/investigation-validity.test.js)
and a [real-browser UI check](../../browser/workspace/test/browser/investigation-memory-ui.test.js)
cover a changed file, a deleted file, a resuming agent and a person correcting
through the UI. Saved pages are not re-read automatically, and no comparison
shows yet that this improves a real investigation.

A [paired investigation across a real source change](../../reports/fawn-workspace/20261117-changing-source-investigation/decision.json)
([`changing-source-investigation.js`](../../browser/workspace/qualification/changing-source-investigation.js))
had one agent read the adapter code, the installed Playwright source and a live
documentation page, interrupted it, moved the investigated files between two
commits and had a different model finish. The first run is retained as invalid:
both arms stopped on planner context limits, which led to old page observations
and other large results being reduced after three later results (a 149 KB
request became 65 KB). In the second run the Fawn arm completed: the workspace
re-read the changed files, the one conclusion resting on them was marked and
rewritten, and the final records describe the adapter as it now is. Its
diagnosis of the Playwright side was graded incorrect against a cause
established separately: the deciding code lies beyond the 6,000 characters of a
saved source that are shown at a time, and the agent did not page to it. The
stock control was cut short by the harness's per-request budget cap, so the pair
compares nothing. No advantage is established. The harness now sets that cap
well clear of an ordinary request and [reports a pair as not comparable](../../browser/workspace/qualification/changing-source-judge.js)
when a harness limit stops a request or an arm never reaches the interruption;
applied to the retained second run it gives that verdict. Two further pairs
were valid. In the third neither arm passed: the resuming Fawn agent read for
fourteen requests, tried to call the record tool directly inside the model
CLI, was told no such tool exists and finished with its conclusions only in
the summary, while the control saved four records and ran out of requests.
The planner prompt now says how tools are reached, and a finish that leaves
records marked for recheck is [returned once](../../browser/workspace/test/unit/finish-returns-stale-records.test.js)
(in both arms) and otherwise ends as needing attention. In the fourth pair
Fawn passed all eight mechanical checks and the control failed one, at the
same planner calls and usage (37 versus 36). Graded against the separately
established cause, the control's diagnosis was correct and Fawn's only partly
correct: for the second time the Fawn agent recorded that Playwright has no
close deadline without reading the part of `browserType.js` that implements
one, and the control paged to it. Neither arm is accepted. A pointer to that
unseen code, attached to the saved conclusion, was ignored in a Fawn-only run.
The client now [returns a claim that something is absent or unbounded](../../browser/workspace/test/unit/unread-mentions.test.js)
once, unsaved, with the saved text around the code it names where that code is
defined in a part of a source no agent was shown; sending the record again
saves it. In the two live sessions where that fired with the deciding code,
the agent corrected the conclusion. In the fifth pair the outcome reversed:
Fawn's diagnosis was graded correct and the control's partly correct (it never
read that file), while the control passed all mechanical checks and Fawn
failed one, because it used its 24 resume requests before saving the
open-question and decision records. Fawn used 31 planner calls to the
control's 36. Across three valid pairs no arm was accepted and the outcome
varied more between runs than between arms: no advantage over stock automation
with a durable tracker is established. The changes between runs were made on
this same investigation, so none of it is held out.

## Active blockers

- Closing a Playwright persistent context on stock Chrome is slow once the
  browser has run for about 30 s: 14 s alone and 586 s with several instances
  on one machine, on a blank page with a fresh profile. An earlier version of
  this note said Playwright waits without a limit; a traced run shows otherwise.
  Playwright 1.58.2 force-kills the browser 30 s after the close request
  (`closeOrKill` in its `browserType.js`) and the browser process dies, but it
  then waits for the child's `close` event, which needs the child's standard
  streams to close. Chrome has by then started its updater and a crash handler
  in other process groups; they survive the kill and hold those inherited
  streams open until they exit. In the trace three browsers were killed at
  30 s and the close had still not returned four minutes later, with the
  streams held by `chrome_crashpad_handler` and `GoogleUpdater` processes. The
  14 s single-instance case was not traced to the same cause. That stalled
  the reuse run (300 s in the Fawn arm, 7.7 to 24.2 s in four stock rows). The
  Playwright adapter now [bounds the release](../../browser/workspace/src/adapters/bounded-close.js)
  at the action timeout and then ends that profile's browser (16 s in the same
  586 s conditions, no process left). The release reports what it established:
  `graceful`, `forced` or `already-exited` only when no browser remains on the
  profile, and `unresolved`, with the surviving process ids and the failed
  step, when exit could not be shown; the adapter keeps owning an unresolved
  browser and the next handoff says so. Why Chrome is slow to exit is not
  established, a forced exit can lose the profile's last unflushed site data,
  and Windows is not covered. The CDP adapter bounds its release the same way,
  using its own child process handle. The first clean reuse run after
  the bound had no stall; in the `7e9682b0e0` 72-run ordinary-task campaign,
  one `fawn-fresh` run hit the stall after 18.7 s of task work and released at
  the 15.0 s bound while the other 71 runs closed in under 1 s. A
  [real-Chromium check](../../browser/workspace/test/browser/forced-release-durability.test.js)
  ends the browser with no time to exit and restarts: the journal bytes and
  every recorded action survive and the profile reopens. A session cookie set
  just before the release was lost in two of three runs; the workspace then
  shows the site as signed out. The product client records a forced release
  and the next handoff warns that sign-ins may be lost.
- Sign-in belongs to a person. Observations report a password field only as
  empty or `[hidden]`, the service refuses to fill one for any owner (admitted
  values are journaled), and a delegated agent that proposes it is stopped for
  attention. A [real-Chromium check](../../browser/workspace/test/browser/sign-in-handback.test.js)
  on a local signed-in fixture loses the session across a forced release, has
  the agent ask for sign-in, has a person type the password at the browser and
  a later agent finish, with the password absent from observations, planner
  inputs and both journals. Planners are scripted there. No real external
  account, live model, one-time code, single sign-on redirect or headless
  deployment (where a person cannot reach the browser window) is exercised.

- Personal workflow learning, verified repair-suffix reuse and UI delegation
  require host-installed task definitions and local verifiers. Live ATS and
  merchant account/review verifiers, variable-length loops and open-web workflow
  generalization remain unimplemented and unqualified.
- The product client has development and live-planner probe evidence, not
  general task superiority or release admission. Its matched investigation probe
  completed on both arms; Fawn did not establish an advantage.
- The separate frozen model-driven differentiation campaign has not run. The
  product probe does not satisfy it or its held-out application coverage.
- Multi-page behavior has local browser checks; the new protocol needs its own
  cross-platform qualification and external retention evidence.
- [Integrated proof](../thesis.md#three-proofs) still requires direct Doe wire
  ownership in Chromium and complete-application correctness/performance
  admission over Dawn. Retained diagnostic runs and passing workloads do not
  qualify a release browser or establish the aggregate performance win.

Workspace evidence, [GPU integration](../browser-lane.md) and
[hosted artwork](fawn-start.md) have separate authority and acceptance.

[Previous detailed status and historical evidence routing](https://github.com/clocksmith/fawn/blob/c8834c7ddb3bdbb7bc52f21a12bdb74221c80753/docs/status/fawn-workspace.md).
