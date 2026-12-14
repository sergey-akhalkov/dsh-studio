# Backlog automation — acceptance evidence

This record collects the local, credential-free verification for `add-backlog-automation`.
Live GitHub App credentials, the Desktop profile, and the owner's `~/.dsh` are never used.

## 14.2 assignment-aware review status

- `assignmentReviewStatus` in `review-status.ts` binds the actual dispatch worktree,
  starting revision, whole-spec/section/individual-task/integration kind, resolved section
  key and heading ordinal, assigned checked ids, recorded run id, reviewed inputs digest,
  and the complete current checked set. It is read-only, writes no evidence/gates/settings,
  and returns `current-pass`, `current-findings`, `current-error`, `pending`, `missing`, or
  `stale`.
- `workflowsReviewStatus.assignmentStatus` wires the service in `index.ts`.
- `review-status.test.ts` covers current PASS, repeated reads without writes, wrong
  worktree, wrong starting revision, another assigned id, another run, a grown checked set,
  FINDINGS/ERROR, and whole-spec/changed-input/task checks.

## Local integration evidence

- `pnpm exec vitest run packages/plugin-backlog/test packages/plugin-session-retro/test scripts/test/accept-retro-tool.test.ts`
  — 38 files, 870 tests passed (isolated temp checkouts, fake GitHub command/API boundaries,
  persistent issue sessions, monitor transitions/recovery, proposal/implementation archive,
  release preparation/recovery, board, discovery, retro publisher tool without repository-local
  script).
- `pnpm exec vitest run packages/plugin-workflows/test/acceptance.test.ts` — 2 local
  acceptance tests passed (two lanes, whole-spec review, required integration review, PASS,
  aborted refused close).
- `packages/plugin-workflows/test/{review,review-snapshot,review-status,tasks,automation-receipt,archive-authorization,gates,owned-gates}.test.ts`
  cover section evidence, receipt A/A acceptance / A/B refusal, revoked approval, archive
  authorization refusals and parser exemptions (narrow targeted run 22 passed after the
  S7 changes; baseline broader run had one unrelated `host-wiring.test.ts` timeout).
- `pnpm gen:check` — 964 generated files match; `pnpm validate:repo` — no problems;
  `pnpm validate:composition` — setup composes on DSH 0.2.2-rc.2; `pnpm validate:installer`
  — install.ps1 enables setup on DSH 0.2.2-rc.2.
- `openspec validate add-backlog-automation --strict` — exit 1 only on long-requirement
  warnings (no structural errors reported).

## Remaining for lead before lifting the activation hold

- One single isolated end-to-end acceptance round with a throwaway OpenSpec repository,
  dedicated automation checkout, throwaway `DSH_HOME`, and a GitHub App test boundary
  exercising the complete path in tasks 10.3 (idle installation, bootstrap, schedules,
  parallel issue sessions, exploration/proposal/discussion/merge/apply/implementation/H1/
  integration/H2/merge/labels/board/release-only closure, owner main tree untouched).
- Exercise 10.4 in that isolated checkout (retro/discovery against the fake boundary,
  disabled old weekly task, resume from main checkout progress, publication limits and
  read-only tree).
- Run 10.5 concurrent monitor and nightly ticks in that environment (grouped issues,
  direct apply, nightly-only eligibility, deferrals, > legacy caps, durable sessions,
  recovery, second tick reporting existing PR without another worker).
- Run 10.6 integrated #55 and migration regressions in that same environment and record
  results plus deployment prerequisites before lifting the activation hold.
- 10.1 full `pnpm check` on the pinned integrated revision (with the configured worker pool)
  and resolution/acceptance of the strict openspec warning output remain lead-owned.
