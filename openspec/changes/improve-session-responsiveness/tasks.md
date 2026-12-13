# Tasks

## 1. Establish comparable baselines

- [ ] 1.1 Prepare isolated small-history and large-history workspaces, using approximately 1,553 run records for the large case. Record fixture counts, DSH version, loaded Workflows bundle identity, repository revision, and the repeatable bench procedure.
- [ ] 1.2 Measure Open and Stop click-to-frame, Open-to-ready, `turn/start` to first `step/start`, and request-to-first-chunk at both sizes. Record sample counts, median, p90, p95, and maximum for each interval, with unavailable measurements identified.

## 2. Attribute the delay

- [x] 2.1 Add paired timing at the step and interaction boundaries in the design. Verify a trace distinguishes queue wait, history seeding, shared wait and hold, intent handling, work on both sides of each listener’s `next()`, and recorder return.
- [x] 2.2 Expose measured durations in the existing Workflows surface and document their boundaries. Verify complete, zero-duration, interrupted, and legacy samples, including that the view exposes no prompt text and opening it has no effect on a turn.
- [ ] 2.3 Hold a predecessor in a session queue and verify the induced delay appears under queue wait. Capture an unforced slow step separately and identify the dominant interval and its owner before changing it.

## 3. Reduce pre-step work and honor Stop

- [x] 3.1 Reuse authenticated run results by revision across processes. Verify a second process avoids full-history revalidation on a hit and handles replacement, deletion, tampering, and a change of signing authority without trusting stale evidence.
- [x] 3.2 Move preparation outside shared access and keep the final check and reservation atomic. Verify independent admission proceeds during a slow read and two processes racing for the same review dispatch exactly one reviewer. Evidence: the review start now reads its verified history before `acquireAdmission`, pins it to the run-store revision, rechecks and refreshes it outside the hold on a move, and keeps selection refresh, coverage decision and the single reservation inside; `review-host.test.ts` passes the concurrent-start reuse case and the tool-boundary listing spy proves the review start performs no generic limit listing. A two-process race is exercised only through the in-process admission, since the hold is process-local.
- [x] 3.3 Propagate turn cancellation through fingerprinting, session and shared-access waits, history work, and intent preparation. Stop a queued turn while its predecessor remains blocked. Verify prompt exit, no later dispatch, ordered surviving events, and completed cleanup. Evidence: the review start and the load-time adoption now pass the owning turn and its signal into `acquireAdmission`, and a stop releases the hold at once with no run created; `host-wiring.test.ts` "binds a signal-less review start to the journaled turn and refuses a stop during the wait" passes (both queued starts reject with `stopped`, zero reviewer prompts, the seeded run stays interrupted). DSH-side fingerprinting and intent preparation stay with their owning component.
- [ ] 3.4 Replay the unforced slow case from 2.3. If the preceding changes leave the confirmed bottleneck in place, correct it in its owning plugin or DSH component. Verify the reduction with the same pair of marks and document the before-and-after interval.

## 4. Deliver opening and stopping feedback in DSH

- [ ] 4.1 Show the composer on the first frame in `dsh-client-ui-workspace`. Delay, fail, and retry the connection while typing. Verify the same draft survives, binds to the intended session, and can be sent when ready.
- [ ] 4.2 Connect chat status to agent-loop preparation and request boundaries. Delay preparation and the first model chunk independently and verify the displayed phase identifies each wait.
- [ ] 4.3 Show “Stopping…” on the first frame in `dsh-client-ui-chat` and reconcile `dsh-api-session-controller` replies with the owning turn. Verify double-click, delayed acknowledgement, RPC failure and retry, and a previous turn’s late reply while a new turn is active.
- [ ] 4.4 Exercise Stop while queued, during preparation, during model streaming, and during a tool call. In each case verify actual operation exit and cleanup, truthful final status, an intact draft, and pending messages retained exactly once in order. Document the distinction between Stop acceptance and completion.

## 5. Verify the integrated result

- [ ] 5.1 Run the setup with the updated compatible DSH build in an isolated profile. Verify the complete Open, send, prepare, wait, and Stop sequence, and record the versions that supplied the client, runtime, and plugin behavior.
- [ ] 5.2 Repeat the baseline procedure at both history sizes. Compare median, p90, p95, and maximum side by side. Verify p95 ≤ 100 ms for each button’s visible response, ≤ 1 s for empty-chat readiness, and ≤ 5 s for the first step. Report external model time separately and identify the measured phase responsible for any remaining long tail.
