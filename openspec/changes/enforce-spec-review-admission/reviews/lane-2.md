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
