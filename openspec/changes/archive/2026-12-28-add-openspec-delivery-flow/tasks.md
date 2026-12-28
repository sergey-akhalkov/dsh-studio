# Tasks

> Preconditions: implementation runs in its own changes worktree; a spec-review PASS is recorded
> in `reviews/spec-review.md`.

## 1. Working-principles fallback

**Owns:** `packages/plugin-working-principles/**`

- [x] 1.1 Replace the always-on contract with the short fallback. Test first: update
  `prompt.test.ts` and `budget.test.ts` to require active-workflow precedence, the scope/question,
  evidence and worktree rules, no `workflows(...)`, no goal-policy variables, and at most 1,600
  bytes and 400 estimated tokens with the footer; run the tests and expect FAIL on the old
  contract. Then rewrite `assets/working-principles/contract.md`, remove the goal-policy prompt
  variables and their registration in `src/host/index.ts`, and rerun `pnpm exec vitest run
  packages/plugin-working-principles/test` until PASS.
- [x] 1.2 Remove the extra skills and assets. Test first: update `skill-provider.test.ts` and the
  manifest assertions to expect only `verify-change`, with the rationale, `instruction-budget` and
  `interface-design` assets absent and not loadable; run the tests and expect FAIL with the old
  package. Then delete those assets, manifest entries and provider entries, keep and update
  `verify-change`, update the adapter note, locale description and package description, and rerun
  `pnpm exec vitest run packages/plugin-working-principles/test` until PASS.
- [x] 1.3 Lane review: fresh read-only reviewer covers 1.1–1.2; record `reviews/lane-1.md`; PASS
  is required before merging this lane.

## 2. OpenSpec plugin guidance and panel cleanup

**Owns:** `packages/plugin-openspec/**`

- [x] 2.1 Add the single delivery guidance. Test first: add content assertions in
  `packages/plugin-openspec/test/skill-provider.test.ts` requiring
  `assets/guidance/delivery-guidance.md`, scope and consent, independent review before human
  handoff, lane review tasks, review records, conformance, integration review, shared-contract
  freeze and worker dispatch, TDD/task shape, worktree, GIF and PR, with no Workflows identifier
  and at most 8,192 bytes; run the test and expect FAIL because the asset is missing. Then add the
  asset and its budget/content checks and rerun the focused test until PASS.
- [x] 2.2 Wire delivery guidance and remove task-lanes. Test first: update provider and manifest
  tests to expect delivery guidance on propose, update and apply, no guidance on Explore/sync/
  archive, no `task-lanes.md`, and the new asset listed in the manifest; run the tests and expect
  FAIL on the old wiring. Then replace the task-lanes asset and wiring, update the package manifest
  and guidance tests, and rerun `pnpm exec vitest run
  packages/plugin-openspec/test/skill-provider.test.ts packages/plugin-openspec/test/budget.test.ts`
  until PASS.
- [x] 2.3 Rewrite the always-on change-delegation pointer. Test first: update
  `change-delegation.test.ts` and `budget.test.ts` to require lead authorship, a fresh non-author
  reviewer, secret redaction, suspension, no Workflows, and at most 800 bytes and 200 estimated
  tokens; run the tests and expect FAIL on the old section. Then rewrite
  `assets/guidance/change-delegation.md` and the relevant tests, and rerun the focused tests until
  PASS.
- [x] 2.4 Remove Workflows review integration from the panel. Test first: update
  `archive-route.test.ts`, `change-list.test.ts`, `change-detail.test.ts` and `panel.test.ts` to
  expect no `workflowsReviewStatus`/`workflowsArchiveGate`, no review fields/click prompts/live
  states/readiness percentage, and archive authorized by completed tasks only; run the tests and
  expect FAIL on the old code. Then remove the host service reads, gate and rollback journal, the
  client review UI and computations, and update tests until `pnpm exec vitest run
  packages/plugin-openspec/test` passes.
- [x] 2.5 Lane review: fresh read-only reviewer covers 2.1–2.4; record `reviews/lane-2.md`; PASS
  is required before merging this lane.

## 3. Runtime consumers of Workflows

**Owns:** `packages/plugin-session-retro/**`, `packages/plugin-issue-triage/**`,
`packages/plugin-weekly-git-cleanup/**`

- [x] 3.1 Remove Workflows review evidence from session-retro. Test first: update
  `packages/plugin-session-retro/test/evidence.test.ts` and `publisher.test.ts` to remove the
  `.dsh/workflows/records` and portable-approval fixtures and to expect a bounded digest from
  sessions, checkpoints and change artifacts without reading Workflows paths; run the tests and
  expect FAIL on the old code. Then remove the Workflows review parser, directory scans and
  portable-approval gate logic, update the skill text if it relies on them, and rerun
  `pnpm exec vitest run packages/plugin-session-retro/test` until PASS.
- [x] 3.2 Move issue-triage drafts off the Workflows path. Test first: update
  `packages/plugin-issue-triage/test/skill-content.test.ts` to require draft files under
  `.dsh/issue-triage/drafts/<name>/` and promotion through the packaged OpenSpec propose workflow,
  with no `.dsh/workflows/drafts` or intake-gate instruction; run the test and expect FAIL on the
  old text. Then update the skill and its tests and rerun `pnpm exec vitest run
  packages/plugin-issue-triage/test` until PASS.
- [x] 3.3 Remove the Workflows snapshot path from weekly cleanup. Test first: add a skill-content
  assertion that the cleanup rules exclude `.dsh/workflows/snapshots/` no longer mention a
  Workflows path while still protecting `.agents/worktrees/`; run it and expect FAIL on the old
  text. Then update `assets/weekly-cleanup.md` and rerun `pnpm exec vitest run
  packages/plugin-weekly-git-cleanup/test` until PASS.
- [x] 3.4 Lane review: fresh read-only reviewer covers 3.1–3.3; record `reviews/lane-3.md`; PASS
  is required before merging this lane.

## 4. Serial shared cleanup

**Owns:** shared docs, setup, scripts, generated output and repository config. This group runs after
lanes 1–3 are merged.

- [x] 4.1 Move the release helpers used outside Backlog out of `plugin-backlog` into
  `scripts/lib` (release notes validation/rendering, release markdown helper and version
  transforms), update `scripts/lib/release-commit.ts`, `scripts/lib/release-window.ts`,
  `scripts/release-prepare.ts` and their tests, and verify the existing release test files stay
  green before and after the move.
- [x] 4.2 Delete `packages/plugin-backlog`, its vendored copy, setup dependency/bundle selection/
  owner default, dedicated docs, release/acceptance scripts, `tsconfig.json` reference,
  plugin-dependency inventory entries, README/docs references and Backlog fixtures. Keep the
  general release scripts from 4.1. Run `pnpm gen` and verify `pnpm gen:check` passes and
  `git grep -n -i -E 'plugin-backlog|backlog-automation'` finds no live reference outside
  historical archives, release notes, change history and dated acceptance records.
- [x] 4.3 Remove review-activity deferral from the dev host. Test first: update
  `scripts/test/dev-loop.test.ts` to expect Host rebuilds to apply in place while stale
  `.dsh/workflows/runs` files exist; run it and expect FAIL on the old deferral. Then remove the
  review-run reader and deferral from `scripts/dev.ts`, delete
  `scripts/manual/accept-dev-deferred-host.mjs`, update the design-mockup fixture away from the
  Workflows draft path, and rerun `pnpm exec vitest run scripts/test/dev-loop.test.ts
  scripts/test/design-mockups.test.ts` until PASS. Remove or adapt
  `scripts/manual/accept-session-retro.mjs` so it creates no Workflows review fixture.
- [x] 4.4 Update shared documentation and config: rewrite README, `docs/principles.md`,
  `docs/openspec.md`, `docs/plugins.md`, `docs/install.md`, `docs/contributing.md`,
  `docs/releasing.md` and remaining active skill references for the new flow, the minimal fallback
  and the deleted Backlog; remove `docs/backlog-automation.md`; delete the
  `dsh-studio:openspec-explore` block and generic `operations.apply.guidance` from
  `openspec/config.yaml` while preserving its language, artifact rules and project facts. Verify
  `pnpm exec biome check` on edited Markdown and that the config still resolves the OpenSpec root.
- [x] 4.5 Add repository guards. Test first: add cases to `scripts/test/openspec.test.ts` that
  expect `validate:repo` to reject active Workflows dependencies/instructions, a Backlog package
  or setup row and plugin-owned Explore/delivery policy markers in `openspec/config.yaml`; accept
  bounded negative fixtures/assertions that prove absence; and accept historical change archives,
  release notes, change-history and dated acceptance records. Run the tests and expect FAIL
  because the guard is missing. Then add the check to `scripts/validate-repo.ts` and its
  fixtures, and rerun `pnpm exec vitest run scripts/test/openspec.test.ts` and
  `pnpm validate:repo` until PASS.
- [x] 4.6 Lane review: fresh read-only reviewer covers 4.1–4.5; record `reviews/lane-4.md`; PASS is
  required before starting integration and delivery.

## 5. Integration and delivery

No implementation changes follow this point. This group runs after lanes 1–4 have passed review
and merged.

- [x] 5.1 Conformance check: map every delta requirement and scenario of this change, every
  proposal goal and every design decision to concrete code and test/check evidence; fix every gap
  before the full gate. Verify the completed mapping and evidence are recorded in the final
  conformance notes.
- [x] 5.2 Full integrated gate on the current revision: `pnpm gen:check`, `pnpm build`,
  `pnpm verify:changed`, `pnpm validate:composition` and `pnpm validate:installer` all pass. Fix
  any failure, commit generated output, and rerun affected checks until green.
- [x] 5.3 Integration review: a fresh read-only reviewer checks every requirement and scenario of
  this change, proposal goals and design decisions on the integrated tree; fix every blocking gap
  and re-review until PASS; record the conformance matrix and verdict in
  `reviews/integration-review.md`. No PR before PASS.
- [x] 5.4 If the panel's visible behavior changed, record and inspect a sanitized GIF showing a
  change card with plain task counts and no review state; otherwise record why GIF is not
  applicable. If recording exposes a defect, fix it and repeat 5.1–5.3 before PR.
- [x] 5.5 Open the PR with the change link, review records, gate results, GIF when applicable and
  deferred non-blocking findings; keep the worktree available for review.
- [x] 5.6 Refresh the working branch from the current `origin/main`, resolve every conflict while
  preserving both the managed runtime/Explore-context architecture and this change's skill delivery,
  guidance and removals, rerun the full gate, push, and verify the PR has no merge conflicts.

## Workflow follow-up

- Sync the accepted deltas and archive this change after the PR is merged and accepted.
