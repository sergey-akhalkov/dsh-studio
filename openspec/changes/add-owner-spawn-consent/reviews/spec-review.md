# Spec Review — add-owner-spawn-consent

- **Change**: `add-owner-spawn-consent`
- **Final reviewed commit**: `55acc4736ac6b3abfab00d1fad5d9c0d60a081a6`
- **Final reviewer**: `spec-review-consent-r3` (fresh read-only Codex subagent, non-author)
- **Verdict**: PASS
- **Validation**: `openspec validate add-owner-spawn-consent --strict` passed on the reviewed tree.
- **Scope**: `proposal.md`, `design.md`, `specs/owner-spawn-consent/spec.md`, `tasks.md`, `direction-approved.md`, approved variant-1 prototype and captures, checked against the checkout and installed DSH `0.4.0-rc.1` sources read-only.

## Review history

| Round | Reviewed commit | Reviewer | Verdict | Findings and closure |
| --- | --- | --- | --- | --- |
| 1 | `90c5017b8` | `spec-review-owner-spawn-consent` | FAIL | B1 memory-only child lineage lost across restart; B2 revoked/expired grant scope blocked consent target prevalidation; B3 unsupported per-session HTTP isolation claim. Plus non-blocking notes (`ASK_ABORTED`, wait deadline, polling/revoke failure and stale responses, frozen contract/ownership, PR-before-mergeability). Repair committed in `2b087d71d`. |
| 2 | `2b087d71d` | `spec-review-consent-r2` | FAIL | B1 legacy grammar did not cover controller-returned nonmatching ids and failed registry writes lost refusal across restart; B3 route auth used an unsupported `connection.requestRejection`/WebServer owner assumption. B2 closed; earlier non-blocking notes addressed. Repair committed in `55acc4736`. |
| 3 | `55acc4736` | `spec-review-consent-r3` | PASS | No blocking findings. B1 closed via explicit legacy-nonmatching unknown-provenance contract plus write-ahead pending-intent/atomic completion protocol with restart-safe fail-closed and owner recovery; B2 stayed closed; B3 closed via DSH owner-only exact Fetch routes (`connection.fetch.register`) with real admission tests for unauthenticated, non-owner, owner, cross-origin, and disposed Peer cases. Expiry wording and pre-lane contract commit closed. |

## Final findings

None blocking. The reviewer approved the specification and implementation plan only; implementation evidence and lane/integration reviews remain mandatory.

Non-blocking notes recorded for implementation (no reviewed plan input changed): blocking approval reconnect delivery is carried by pending Gateway remote events rather than the timed-question projection; pending intents contain `callerSessionId` for recovery metadata, while no completed lineage graph is persisted. Implementation and README will describe these accurately.

## Gate statement

`reviews/spec-review.md` is the spec-review precondition for `openspec apply`; it is not a task checkbox. Approved prototype, journey record, and user-choice evidence were verified unchanged since approval.
