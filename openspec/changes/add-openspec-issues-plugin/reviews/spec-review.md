# Spec Review — add-openspec-issues-plugin

- **Change**: `add-openspec-issues-plugin`
- **Reviewers**: Codex `plan-review-1` (round 1), `plan-review-2` (round 2), `plan-review-3` (round 3)
- **Session**: `plan-review-3` (final PASS round)
- **Preferred reviewer**: Codex (`subagent_codex`) for every round
- **Actual reviewer**: Codex (`subagent_codex`) for every round; each prior reviewer was a completed one-shot context that cannot receive follow-up, so each repair got a fresh non-author Codex reviewer
- **Reviewed commit**: `f5bb58e2b`
- **Verdict**: PASS
- **Findings**: none remaining; all must-fix findings from rounds 1 and 2 are closed
- **Redaction**: reviewer requests contained no credentials, tokens, keys or other secret values; no redaction was required
- **Scope**: proposal, design, tasks and both new capability deltas (`openspec-issue-orchestration`, `openspec-issue-workflow`), checked against existing delivery, review-admission, session, automation, credentials and Host-package contracts. Static plan review only; no implementation, runtime reproduction or live provider call was performed.

## Round history

| Round | Reviewed commit | Reviewer | Verdict | Must-fix findings and closure |
| --- | --- | --- | --- | --- |
| 1 | `e1d30010c` | Codex `plan-review-1` | FINDINGS | Three must-fix findings: a single PR per phase conflicted with the existing new plan-only PR required after a merged plan changes; answers to material questions before publication were not defined across turn end and restart; setup-changing tasks omitted composition and installer validation. Closed in `7f914f2af` by defining plan-PR iterations with one PR per iteration and preserved history, adding durable pending-question resumption, and adding both setup validators to tasks 1.2 and 8.4. |
| 2 | `7f914f2af` | Codex `plan-review-2` | FINDINGS | One must-fix finding: the pending-question rule unconditionally kept work and intent state, conflicting with review feedback that keeps a reviewed phase and its PR. Closed in `f5bb58e2b` by distinguishing pre-publication waiting (work, intent, no review) from review waiting (review label and current PR kept, no intent restored), with restart, one follow-up and no-reprocessing tests in tasks 6.3 and 7.1. |
| 3 | `f5bb58e2b` | Codex `plan-review-3` | PASS | All prior findings verified closed. Plan-PR iteration, pre-publication and in-review question resumption, and setup validation coverage are consistent; no new must-fix finding or optional suggestion remains. |

## Verdict

**PASS** at commit `f5bb58e2b`. This is a static plan review, not implementation approval. The reviewer changed no files and ran no installation, build, tests or live provider calls.

The plan preserves the owner-approved direction: one deterministic Host coordinator, one lead session per work item, durable item and outbox state, bot-scoped provider writes, and all existing OpenSpec review, merge, release and closeout gates. Automatic failover, issue mirroring, multi-repository aggregation and tracker-independent HTML hosting remain out of scope.

## Handoff

The plan is ready for owner review in a plan-only pull request. The owner merges that PR before Apply starts; agents do not merge it. Implementation has not started.
