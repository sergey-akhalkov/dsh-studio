# Lane 2 Review

- **Change**: `enforce-spec-review-admission`
- **Lane**: 2 — runtime gate (`review-gate.ts`, Host wiring)
- **Reviewers**: fresh read-only `subagent_codex` sessions `lane2-reviewer-admission` (initial),
  `lane2-checker-admission` (round 2), `lane2-checker3-admission` (round 3),
  `lane2-checker4-admission` (round 4), `lane2-checker5-admission` (round 5) and
  `lane2-checker6-admission` (final); plan/implementation author `lead`
- **Preferred reviewer**: Codex; **actual reviewer**: Codex; no fallback
- **Verdict**: PASS
- **Reviewed commits**: `ab6035cfc` (initial), `332a7a3eb` (round 2), `eec5ad7e6` (round 3),
  `bb698b0fc` (round 4), `0543ee73e` (round 5), `373a71332` (final)
- **Scope**: `packages/plugin-openspec/src/host/review-gate.ts`, `src/host/review-admission.ts`,
  `src/host/index.ts`, `test/review-gate.test.ts`, `test/lifecycle.test.ts`, admission delta
  scenarios and design decisions D3–D6.

## Findings and closure

Initial review found ten issues: reviewer child role overwritten by `agent/pre-step`; generic
delegation misclassified as review; worktree overriding an explicit change; Explore prose
mentioning `openspec-propose` enabling the gate; multi-file `apply_patch` guard checking one path;
aborted/error finish and unload races releasing buffered chunks; derived unavailable disappearing
without explicit retry; reload assigning reviewer by creation time; external archive not clearing a
binding; and incomplete full-lifecycle/Host-listener regression coverage. All were fixed.

Round 2 found six follow-ups: new Propose inheriting the previous PASS; generic prompts mentioning
a reviewer still treated as review attempts; failed reviewer call before child start leaving a
pending attempt; repeated-label reload choosing a historical child; release loop not rechecking
cancellation before every chunk; and Host-level lifecycle evidence using an invalid catalog v3
one-shot payload, artificial event awaiting and memory-only archive. All were fixed.

Round 3 found four follow-ups: a Propose steer re-binding an old change from the worktree; a prompt
about implementing changes requested by the spec reviewer still matching the review-intent phrase;
a new review attempt before its child catalog matching an old child; and the Host regression not
verifying turn-stopping synchronization. All were fixed.

Round 4 found two follow-ups: role phrase matching still catching non-review references and a
turn-stopping race with asynchronous canonical admission settlement. Fixed with prompt-start role
detection and `#settling` synchronization.

Round 5 found two final follow-ups: the prompt role start check ran against concatenated
description/name/prompt text, and the Host regression lacked controlled admission delay. Fixed by
checking prompt fields separately and by holding git/execFile in the Host listener regression,
verifying pending turn-stopping and no steer before release and exactly one steer afterwards.

The final review at `373a71332` confirmed no blocking findings. Static lane review only; tests,
build, installation and servers were not run by the reviewer. Working-tree lane 3 edits were
excluded from this lane review.

## Post-lane delta review

After lane 2 PASS, lane 3 and integration review extended the gate with persisted session overlays
(`review-overlays.json`), replay-safe restoration, delivery-evidence exclusion and session-less
panel reads. Fresh read-only lane-2 delta reviews checked the combined result:

- `61f739ae1`: found one blocker — replay A → B → A cleared the persisted overlay for the final A
  during historical binding resets, so `onTurnStopping` could steer without explicit retry. Fixed in
  `fc4c28723` by keeping persisted overlays separately from the active table, suppressing deletions
  during replay and restoring idempotently after the final binding; added A → B → A/repeated-rebuild
  tests for `unavailable`, `draft` and `cancelled`.
- `51364dd6c`: found one blocker — a normal-mode clear/retry for one session deleted all persisted
  entries absent from the active table, erasing an un-restored overlay of another session. Fixed in
  `b5c08a6f6` by emitting address-scoped `SessionOverlayChange` events (`transition`/`clear`/
  `clear-change`) and deleting persisted state only for the affected session/change (or change);
  added the two-session isolation test “keeps another session persisted overlay when one session
  retries”.

The fresh delta reviewer on `a17b7caa7` returned PASS: address-scoped clears preserve the other
session's overlay, replay restoration is idempotent, PASS/archive/reset cleanup still works, prior
delivery-evidence/session-less/life-route/guard/publication checks are unchanged, and generated/vendored
outputs match the fix. The reviewer read sources/diff and ran read-only in-memory checks on built
`lib`; it did not run Vitest, installation or build. Visual/GIF and integration acceptance remain
separate.

Integration review on `2bbdbe112` then found two more lane-2 blockers:

- A persisted explicit `cancelled` overlay was lost when replay restored `reviewing` from an open
  reviewer call in the session log; fixed in `41b10e09e` by giving a persisted explicit overlay
  priority over the historical replay-derived `reviewing` state while preserving normal-mode retry,
  PASS, archive and reset clears; added the regression “keeps an explicit cancelled overlay over a
  replayed open reviewer call”.
- `archiveChange` cleared same-named changes across workspaces; fixed in `41b10e09e` by passing the
  canonical workspace through the Host archive callback and scoping binding/overlay cleanup to that
  workspace + change; added the regression “archives one workspace change without clearing a
  same-named change in another workspace” (two workspaces, persisted draft, managed edit remains
  denied).

The fresh lane-2 reviewer on `e78d3f759` returned PASS after verifying both fixes, prior delta
paths, and byte-identical generated/vendored outputs; it did not run full Vitest, build or live UI.
