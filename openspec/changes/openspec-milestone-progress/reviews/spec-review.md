# Spec Review

- **Change**: `openspec-milestone-progress`
- **Reviewers**: fresh read-only Codex CLI sessions (round 1, round 2, final round); plan author is
  `lead`
- **Session**: `codex-exec-ephemeral-spec-review-milestones` (final round; CLI `codex-cli 0.164.0`,
  ephemeral read-only snapshot review)
- **Preferred reviewer**: Codex; **actual reviewer**: Codex for all rounds; no fallback
- **Reviewed Commit**: f5cdc32ce0d3ab1b4cde5e846b0496973bb5daba
- **Verdict**: PASS
- **Scope**: revised `proposal.md`, `design.md` (D1–D10), delta specs `openspec-life-line`,
  `openspec-delivery-flow`, `openspec-panel` and `openspec-review-admission`, `tasks.md`,
  `design/approved/approval.md` with the approved `status-model.html`, and related existing plugin
  code/specs plus the parent change `enforce-spec-review-admission`. Static plan review only; no
  installation, build, server or test was run, and this is not implementation approval.

## Round 1 — FINDINGS at `03fe19e02`

The reviewer returned five blocking findings:

1. Technical warnings simultaneously forbade and allowed completed milestones; handoff gates and
   later warnings were not separated, and precedence for confirmed PR milestones and Done-Done was
   missing.
2. The schema allowed impossible PR sequences (implementation PR before merged plan PR, merge
   commit on an open PR) without interfield validation or defined invalid-record behavior.
3. The plan did not commit/push its own delivery record through plan PR open, plan merge before
   Apply, implementation PR open, owner-confirmed implementation merge and the PR-merged task.
4. `not-required` weakened the owner's approved Done-Done definition, which requires release.
5. The new plan-merge dependency was not wired into the Host/panel admission gate with tests.

The reviewer confirmed the stacked dependency on `enforce-spec-review-admission` was acceptable and
that style alignment belonged to the separate dock change.

## Round 2 — FINDINGS at `f2f9cdf84`

The plan was revised for all five findings, merged fresh `origin/main` (including style PR #118) and
re-reviewed. The reviewer returned three blocking findings:

1. Re-review of an edited plan bypassed the plan-merge requirement: a fresh PASS with the old
   `planPr: merged` reopened Apply before the changed plan was merged.
2. Panel `complete` requirements contradicted each other when a merged implementation PR and all
   tasks checked met later stale/findings spec review.
3. D5 simultaneously classified a missing file as legacy and invalid in one sentence.

## Final round — PASS at `f5cdc32ce`

The plan was revised to address the round-2 findings:

- `planPr.mergeCommit` is required when merged and forbidden when open. The Host derives a
  plan-merge status by comparing the plan-input digest at `planPr.mergeCommit` with current
  working-tree plan inputs using the existing allowlist and checkbox normalization. Apply and
  managed implementation writes stay closed on `mismatch` or `unverified` even with a fresh spec
  PASS; an updated or new plan PR must be merged and recorded first. Review milestone stays done.
- Panel `complete` is confirmed by a valid merged implementation PR and all tasks checked and is
  not revoked by later stale/findings spec or integration warnings; ready/applying require a
  current plan-merge match and canonical PASS.
- ENOENT only is legacy; an existing but unreadable file is invalid, never legacy.

The owner also requested placing the OpenSpec life line directly above Goal. The plan adds a
one-line dock registration order change from `30` to `5` (Todo `0`, OpenSpec `5`, Goal `10`,
Timeline `20`) with a registration test and no CSS/shell change. The fresh reviewer verified that
order matches the documented `conversation.input.dock` ordering and found no blocking
contradictions or coverage gaps. It confirmed all prior findings closed.

Runtime checks and implementation remain pending; style alignment is owned by merged PR #118 and
verified in this change's final evidence.
