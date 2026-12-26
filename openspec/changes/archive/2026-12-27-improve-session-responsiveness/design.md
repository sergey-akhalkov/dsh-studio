# Design

## Context

In session `9d93a71c…`, the Workflows `record()` mark was 3.890 s after `turn/start`, with another 384.572 s before `step/start`. The request header followed `step/start` by 15 ms. Across 108 matched first steps longer than a minute, more than 90% of the delay fell after the mark. That mark establishes when the event was observed. It does not establish when `record()` returned or which listener held up the step.

The observed workspace had 1,553 workflow run records. A sequential stat, read, and parse took 2.13 s before signature checks. This makes repeated history reads worth measuring, but that measurement alone cannot explain a six-minute wait.

## Goals / Non-Goals

**Goals.** Locate the delay within a single step, let Stop interrupt the responsible wait, and give the user usable feedback while the host is busy. Compare the same interactions across two history sizes.

**Non-Goals.** Production latency guarantees, changes to prompt content or the tool catalog, a separate metrics log, and machine-local patches to the installed Desktop application.

## Decisions

### Measure two groups of intervals before optimizing

Group measurements by session, turn, step, and operation. Use paired marks on the same clock for each duration. Correlate client and host observations by identity. An unmatched mark stays unmeasured. Use bounded timing fields in the existing evidence and keep prompt text out. A single turn timer cannot distinguish the following causes.

| Group | Measurement | Cause it distinguishes |
| --- | --- | --- |
| Step | `turn/start` → first `step/start`, with pairs around `tools.resolve()` and `systemPrompt.assemble()` | Overall preparation time and the cost of tool resolution or prompt assembly |
| Step | Root first-step `implementationFingerprint()` entry → return | Repository fingerprint work before the recorder |
| Step | Session event enqueue → execution start, then `seedTriggerIdentities` entry → return | Waiting for earlier session events versus restoring identities from authenticated runs |
| Step | Shared access requested → acquired, then acquired → released | Contention versus work performed while others must wait |
| Step | Intent handling entry → return | Time spent evaluating or preparing an intent-triggered action |
| Step | Each listener’s entry → call to `next()`, then return from `next()` → listener exit | The listener’s own work on each side of delegation, including post-delegation projections |
| Step | `record()` entry → return, then return → `step/start` | Work inside the recorder versus work remaining after it returns |
| Step | Model request → first chunk | Provider and transport wait after local preparation |
| Interaction | Open or Stop click → first painted response, separately for each button | Renderer feedback latency while the host is busy |
| Interaction | Open click → empty chat ready to send, with connection request → result | A usable editor versus a connected session ready to accept the first message |
| Interaction | Cancel RPC received → phase signal aborted, then abort → active operation exit | Host command handling versus an operation slow to yield |
| Interaction | `turn/end` observed by client → idle frame | Delay updating the UI after the turn has actually finished |

A nested interval can explain part of its parent. Do not add a whole listener duration to the durations of its downstream listeners. Reproduce a long queue with a deliberately held predecessor to check attribution, then use an unforced slow run to select the optimization.

### Record each boundary in its owner's journal

The Workflows journal owns the plugin phases. Workflows records its own pre-step listener pair under a
distinct identity, `listener:agent/pre-step:workflows:before` and `listener:agent/pre-step:workflows:after`,
and measures its background intent handling on the originating step's trace. Starting the intent task
never waits in `agent/pre-step`; if the step closes first, the still-running intent phase remains an
unfinished start and renders as "Not measured" rather than delaying the step.

The DSH session journal owns the DSH phases and every other listener's chain. A compatible host records
DSH boundaries as session events whose event time is the mark time: `step/phase` (or
`agent/step-phase`) with `turn`, `step`, `phase`, `executionId`, and `boundary` (`start` or `end`), or an
already-paired `step/phases` (`agent/step-phases`) record carrying bounded `{phase, start, end?}` spans.
The accepted DSH phase names are `turn-start-to-first-step`, `tool-permission`, `tools-resolve`,
`prompt-assembly`, `after-recorder`, and `request-to-first-chunk`; listener phases use
`listener:<event>:<listenerId>:before|after`. DSH pairs start and end marks by `executionId` inside the
same turn, step, and phase. A start without its own end, an end without its start, and a mark from
another step never form a duration. The Workflows reader merges both journals read-only, keeps only the
allow-listed timing fields, drops stray fields, unknown phases, and prompt text, and leaves an older
host without DSH marks readable with the plugin phases it does have. `dsh-agent-loop` owns emitting the
DSH marks and wrapping every registered `agent/pre-step` listener with its own identity; Workflows can
observe only its own listener until DSH emits the other pairs.

### Validate latency targets per history size on the controlled bench

The bench harness keeps each history size as its own measurement group. A compatible DSH build supplies
client/server samples through `--dsh-measurements` for `open-click-to-frame`, `stop-click-to-frame`,
`open-to-ready`, `turn-start-to-first-step`, and `request-to-first-chunk` at both `small` and `large`
fixtures. Old or incompatible builds leave those intervals explicitly `unavailable`, never measured from
proxy timings. Acceptance checks p95 independently for both groups against 100 ms for each button, 1 s
for empty-chat readiness, and 5 s for the first step; any exceeding interval in either group makes
acceptance `failed` and excludes successful acceptance, while missing intervals make it `incomplete`.
`request-to-first-chunk` is reported separately as external model latency and is not mixed into local
preparation thresholds. The harness self-check exercises passing, exceeding, and incomplete synthetic
groups even when no compatible DSH build is installed.

### Let the client acknowledge intent and the host establish completion

`dsh-client-ui-workspace` currently awaits `connectBlank()` before `replaceMain()`. Display the local composer on Open and bind that same draft to the session when connection succeeds. “Ready” means the chat can send. On failure, keep the draft editable and offer retry. A late connection result must still match the active opening before it can bind the editor.

`dsh-client-ui-chat` currently derives “Deep diving” from `turn/start`. Drive preparation and model-wait status from the owning step’s boundaries. On Stop, paint “Stopping…” immediately and coalesce repeated clicks for that turn. `{ accepted: true }` acknowledges the command. Observe the matching `turn/end` or authoritative terminal state before showing idle. If the RPC fails, reconcile session state: show idle if the turn ended, otherwise expose the failure and allow retry. A late reply for an earlier turn cannot clear a newer turn’s status. Keep drafts and pending messages outside the cancellation transition.

### Give cancellation priority without dropping cleanup

`dsh-agent-loop` aborts its phase signal synchronously. Carry that signal through root fingerprinting, the session queue, run-history work, shared access, and intent handling. A queued caller must be able to leave while its predecessor remains blocked. Its abandoned entry must also be unable to start later. Checking cancellation only after the queue drains satisfies neither condition.

Keep the relative order of surviving events. Check the owning turn again before reservation and dispatch. If cancellation wins after reservation, settle or release it through the existing cleanup path. Let active model streams and tools follow their cancellation and cleanup paths. Stop neither acknowledges pending messages nor rolls back tool effects that already occurred.

### Reuse authenticated work and narrow the shared hold

Reuse a signature-verified result across processes only with proof that it belongs to the current workspace, run-store revision, and signing authority. Additions, replacements, deletions, or a change of key can invalidate that proof. A filename, size, or modification time alone cannot authenticate a revision. On a miss or uncertain revision, use the existing verification path. An incomplete read cannot stand in for an empty history.

Prepare candidates outside shared access. Inside, recheck freshness, cancellation, eligibility, and live coverage together, then reserve once. If the revision changed, release access before refreshing the result. Dispatch after release. A process-local cache would repeat verification after restart. Moving the final coverage check outside the reservation would allow concurrent starts to dispatch the same review twice.

### Deliver each change through its owner

This repository ships Workflows queue, history, admission, and phase presentation changes. The existing
Workflows surface owns the workflow phase breakdown and reads both the Workflows journal and compatible
DSH session marks. `dsh-agent-loop` owns emitting the DSH step and per-listener boundaries, and
`dsh-client-ui-workspace`/`dsh-client-ui-chat` own the client interaction marks. Missing evidence on an
older host remains readable as “Not measured”.

The workspace editor, chat status, agent-loop phase boundaries, and session-controller cancellation contract belong to DSH. Deliver their changes in a compatible DSH release and verify that version with the setup. A plugin-only change cannot paint a workspace editor before the client creates it.

## Risks / Trade-offs

- [Build mismatch] → The locally installed `workflows/lib/index.js` differs from the repository sources. Record the loaded bundle identity and source revision for each bench run, and reproduce against the intended build before attributing a delay or improvement.
- [Delay in DSH core] → If the dominant interval is outside Workflows, fix it in the owning DSH component and repeat the same trace against the compatible build.
- [Stale evidence or lost cancellation race] → Exercise history replacement, competing processes, and Stop during reservation. Verify authentication, single dispatch, event order, and cleanup together.

## Risk posture

- **Deployment model.** A setup-wide plugin release used with a compatible DSH host. Multiple local sessions and processes can access the same workspace.
- **Threat model.** Workspace run files can be modified or replayed. Processes can race, and replies can arrive after their turn ends. The host signing key remains the trust boundary.
- **Data loss.** Dropping, overwriting, duplicating, or misdelivering a draft or pending message, losing a required session event, or abandoning required cleanup counts as loss.
- **Security exposure.** Trusting unsigned, altered, stale, or cross-workspace evidence for admission, or exposing prompt text, credentials, or signing material in timing output, counts as exposure.
- **P1 defect budget.** Fix reproducible defects in the changed interactions, timing attribution, or benchmark comparison. Record unrelated hardening separately with its evidence.

## Migration Plan

First capture the baseline, then introduce paired timing compatible with existing journals. Use it to fix the measured bottleneck in its owning layer. Verify the setup and compatible DSH build together before rollout. Roll back through the previous compatible versions if acceptance fails. Historical records remain readable without backfilling measurements.
