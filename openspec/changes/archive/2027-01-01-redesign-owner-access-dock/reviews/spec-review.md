# Spec Review — redesign-owner-access-dock

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Session**: `/root` subagent sessions (no UUID exposed)
- **Reviewed Commit**: 76e6ed0b0e67f5d6442bfcb274c77734b7419b2a
- **Verdict**: PASS
- **Findings**: none (round 3; rounds 1–2 must-fix findings closed)
- **Reviewer**: Codex (`subagent_codex`), independent read-only sessions; preferred reviewer Codex, actual reviewer Codex (no fallback).
- **Session**: `/root` (fresh subagent sessions per round; no UUID exposed).
- **Preferred output redaction**: source/tests/docs/prototypes only; no credentials, tokens, keys, cookies, or session dumps were in scope.

## Round history

| Round | Reviewed commit | Verdict | Must-fix findings and closure |
| --- | --- | --- | --- |
| 1 | `34ce0ac3bb6ecac52947c0d138c8177cc0ea3e96` | FINDINGS | 1) Contradiction: design.md allowed collapsing after auto-expand for stale/revoke-error/revoking while prototype forced the body open. 2) GREEN was planned before rebuilding the built client bundle tested by `client.test.ts`. 3) Narrow grid rule in the approved prototype lost on specificity and narrow check was optional. Closed in `9d5074b9d636fe9be9fe148787acbd2a9867f954`: unified D3 disclosure rules (auto-expand on new failure/revocation start, collapse allowed for stale/revoke-error with alert+Retry outside the collapsible body, forced open + disabled toggle while revoking, Escape returns focus); build step moved before GREEN; media selector fixed; narrow check made mandatory; owner follow-up spawned-session links integrated in D5 and delta spec. |
| 2 | `9d5074b9d636fe9be9fe148787acbd2a9867f954` | FINDINGS | 1) Prototype lacked Escape/focus-return required by D3. 2) Delta spec unconditionally required clickable local links despite design's plain-text degradation when session navigation is unavailable. Closed in `76e6ed0b0e67f5d6442bfcb274c77734b7419b2a`: Escape handler closes a non-revoking expanded panel and focuses `.owner-toggle` in both `design/demos/variant-c.html` and `design/approved/index.html` (verified by CDP: ESCAPE_AND_FOCUS_OK, ignored while revoking); delta spec conditions opening on session-navigation availability and adds the unavailable-service scenario; tasks add plain-text fallback and Escape/focus tests; optional D5 reference fixed. |
| 3 | `76e6ed0b0e67f5d6442bfcb274c77734b7419b2a` | PASS | Same reviewer verified round-2 findings closed, checked closure of round-1 items, delta structure/language, prototype parity (identical SHA-256 for variant-c and approved copy), feasibility of `ctx.get('uiWorkspace')`, `uiWorkspace.openSession(sessionId)`, session title lookup, and `lineageChildren()` campaign filtering. No must-fix or optional findings remain. |

## Verdict

**Verdict**: **PASS** (round 3, commit 76e6ed0b0e67f5d6442bfcb274c77734b7419b2a).

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Session**: `/root` subagent sessions (no UUID exposed)
- **Reviewed Commit**: 76e6ed0b0e67f5d6442bfcb274c77734b7419b2a
- **Verdict**: PASS

Planning checks performed by reviewers were static: proposal/design/tasks/delta spec, all three
prototypes and approved copy, prior owner-consent spec, current Host/Client code, pinned DSH
session-navigation source. Reviewers did not run build, tests, generation, network, or file edits.
The author's headless CDP checks (prototype interactions, Escape/focus, narrow single-column grid)
were reported to the reviewers but not independently rerun by them.
