# Tasks

## 1. Package, configuration, and installation — `packages/plugin-autobatch/`, `packages/setup/`

- [ ] 1.1 Scaffold `packages/plugin-autobatch` (manifest, Host entry, patch fragment, tsconfig
      reference, README row) and verify `pnpm gen` regenerates the fragment and `pnpm build` emits
      `lib/`.
- [ ] 1.2 Implement the repository configuration reader (change and lane caps, approval command,
      quiet interval, release settings) with machine-local overrides; verify tests cover precedence,
      defaults, and an invalid value naming its key.
- [ ] 1.3 Add the bundle dependency, the `disabled: true` row, and the skill registration to
      `packages/setup`, then verify `pnpm gen`, `pnpm gen:check`, and `pnpm validate:repo` pass.

## 2. Batch board and claims — `packages/plugin-autobatch/src/host/board.ts`, `packages/plugin-autobatch/src/host/claims.ts`

- [ ] 2.1 Implement the durable board under `.dsh/autobatch/` (leases, comment watermarks, batch
      journal) with atomic writes; verify tests cover claim, heartbeat, expiry, and recovery from a
      partial file.
- [ ] 2.2 Implement the git claim ref `automation/claim/<change>` as a non-forced push, released on
      success and on a caught failure; verify a second claim fails, a finished claim deletes its ref,
      and an expired claim with no open pull request is reclaimed, all against a temporary
      repository.
- [ ] 2.3 Implement the selection step over `openspec list --json` (artifact completeness, strict
      validation, intake or adoption receipt, claim and lease checks, priority order); verify
      fixture-based tests skip an incomplete plan, a plan without an intake receipt, a claimed change,
      and a change with no unchecked task.

## 3. Implementation tick — `packages/plugin-autobatch/src/host/tick.ts`, `packages/plugin-autobatch/src/host/lanes.ts`

- [ ] 3.1 Implement batch composition (caps, shared-package and shared-capability exclusion) and
      verify two overlapping candidates land in different batches.
- [ ] 3.2 Implement lane dispatch with one tagged worker and one worktree per lane, then integration
      into `automation/<change>`; verify a fixture run produces one branch per change and no worker
      writes outside its lane.
- [ ] 3.3 Record the review orchestration in the skill: the session calls the `workflows` model tool
      `start` per due unit and waits for `PASS`, and the Host module exposes only board, selection,
      parsing, and polling helpers with no start route; verify the skill text names the exact call and
      the Host exports contain no review start.
- [ ] 3.4 Open the pull request with `gh pr create` (automation label, body with tasks and review
      records) and verify the argument shape against a stubbed `gh`.

## 4. Approval, archive, and merge — `packages/plugin-autobatch/src/host/approval.ts`, `packages/plugin-autobatch/src/host/review-gate.ts`, `packages/plugin-autobatch/src/host/archive.ts`

- [ ] 4.1 Implement `/approve` parsing across issue comments, review bodies, and inline comments with
      the owner check and the comment watermark; verify tests cover the exact line, case variants, a
      foreign author, and a replay.
- [ ] 4.2 Implement the review-gate helper that reports the current integration-review state on the
      branch and refuses the archive without a fresh `PASS`; verify a remark-then-approve fixture
      re-runs the review and a stale `PASS` blocks the archive commit.
- [ ] 4.3 Implement the archive step (`openspec archive`, one commit, push) and verify the branch
      gains exactly one commit and the change directory moves under `changes/archive/`.
- [ ] 4.4 Implement the check wait and the merge (`gh pr checks`, `gh pr merge --merge`) and verify a
      red check refuses the merge while a green one merges.
- [ ] 4.5 Implement the unarchive path for a remark that arrives after the archive commit; verify the
      change directory is restored and the affected task reviews plus the integration review are
      marked due again.

## 5. Monitor and escalation — `packages/plugin-autobatch/src/host/monitor.ts`, `packages/plugin-autobatch/src/host/escalation.ts`

- [ ] 5.1 Poll open automation pull requests (new comments, mergeability, checks, last activity) and
      verify fixture states classify as remark, conflict, failure, or stall.
- [ ] 5.2 Implement the rebase and regenerate step for a conflicted pull request; verify a temporary
      repository conflict resolves, the branch is force-pushed with a lease, and the affected task
      reviews plus the integration review are marked due again after the update.
- [ ] 5.3 Emit one escalation report per stalled or twice-failed pull request and post it to the
      configured channel; verify a repeated poll sends no second report.

## 6. Release pull request — `packages/plugin-autobatch/src/host/release.ts`

- [ ] 6.1 Implement the quiet-interval release step (`pnpm release:prepare`, one bump commit, one
      pull request) and verify a temporary repository changes the version and the regenerated setup
      tree in one commit.
- [ ] 6.2 Verify the release pull request never merges itself and that a change pull request never
      contains a version change; document the boundary in `packages/plugin-autobatch/README.md`.

## 7. Skill, bootstrap command, and documentation — `packages/plugin-autobatch/assets/`, `docs/autobatch.md`, `docs/plugins.md`

- [ ] 7.1 Write the `autobatch` skill (tick protocol, one PR per change, `/approve`, monitor,
      escalation, release boundary) and verify the skill loads and names the exact commands.
- [ ] 7.2 Add the bootstrap command that prints the `schedule_create` call; verify the printed call
      names the checkout directory, the preset, and the tick prompt.
- [ ] 7.3 Document activation, configuration, and rollback in `docs/autobatch.md`, add the
      `docs/plugins.md` row, and verify `pnpm exec biome check --write` on the touched files.

## 8. Integration verification — repository

- [ ] 8.1 Run `pnpm check` on the integrated revision and verify the full gate passes at the
      configured worker pool.
- [ ] 8.2 Run `pnpm build`, `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`, and
      `pnpm validate:installer`, and verify no generated file drifts.
- [ ] 8.3 Run one acceptance tick against a throwaway OpenSpec repository with two fake changes and
      verify two pull requests, an `/approve` merge, and one release pull request.

## Workflow follow-up

- Run `pnpm reviews:check --change add-autobatch` before archiving.
- Archive the change after every checked task holds a task-review `PASS` and the integration review
  passes.
- After the release, install it from an external PowerShell with the Desktop app closed and create
  the owner's Harness task; the setup creates neither.
