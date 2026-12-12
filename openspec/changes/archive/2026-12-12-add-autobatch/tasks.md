# Tasks

## 1. Package, configuration, and installation — `packages/plugin-autobatch/`, `packages/setup/`

- [ ] 1.1 Scaffold `packages/plugin-autobatch` (manifest, Host entry, patch fragment, tsconfig
      reference, README row) and verify `pnpm gen` regenerates the fragment and `pnpm build` emits
      `lib/`.
- [ ] 1.2 Implement the repository configuration reader (change and lane caps, approval command,
      quiet interval, release settings, dedicated worktree path) with machine-local overrides; verify
      tests cover precedence, defaults, and an invalid value naming its key.
- [ ] 1.3 Add the bundle dependency, the `disabled: true` row, and the skill registration to
      `packages/setup`, then verify `pnpm gen`, `pnpm gen:check`, and `pnpm validate:repo` pass.

## 2. Board, claims, and selection — `packages/plugin-autobatch/src/host/board.ts`, `packages/plugin-autobatch/src/host/claims.ts`, `packages/plugin-autobatch/src/host/select.ts`

- [ ] 2.1 Implement the durable board under `.dsh/autobatch/` (leases, comment watermarks, batch
      journal, last released version and merges since it) with atomic writes; verify tests cover
      claim, heartbeat, expiry, recovery from a partial file, and the released-set fields.
- [ ] 2.2 Implement the claim through the GitHub refs API (`POST /repos/{owner}/{repo}/git/refs`),
      kept until the pull request merges or closes and deleted on failure; the claim commit carries
      its deadline so any machine can decide, and it is reclaimed only after that deadline passed and
      no open automation PR covers the change; verify a same-SHA second claim is refused, a merge
      deletes the ref, a failure deletes the ref and makes the change selectable, an open PR blocks
      reclaim, and a second machine's board decides from the record.
- [ ] 2.3 Implement selection over `openspec list --json`: artifacts, strict validation, open
      automation PR, claim and lease; derive packages from the backticked paths in tasks level-2
      headings, capabilities from the delta spec directory, and priority from the `.openspec.yaml`
      creation date; verify fixtures skip a plan with an open PR, a claimed change, and a change with
      no unchecked task, and order two changes by date.
- [ ] 2.4 Keep authorization out of the plugin: the pre-execute archive gate owns receipts and the
      whole-spec record, and the plugin exports no HMAC check or authorization decision; verify the
      module surface and a test that a change without a receipt parks at the gate with adoption named.

## 3. Implementation tick — `packages/plugin-autobatch/src/host/tick.ts`, `packages/plugin-autobatch/src/host/lanes.ts`, `packages/plugin-autobatch/assets/`

- [ ] 3.1 Implement batch composition with the configured caps and the shared-package and
      shared-capability exclusion; verify two realistic fixture changes that both touch one package
      land in different batches.
- [ ] 3.2 Prepare lane roots and validate owned paths in the Host; the tick session dispatches one
      tagged worker per lane and integrates into `automation/<change>`; verify the skill names the
      dispatch, the Host exports no worker start, and a fixture run produces one branch per change.
- [ ] 3.3 Record the whole orchestration in the `autobatch` skill (model tools, shell commands,
      worker dispatch, no Host start routes); verify the skill text names the exact calls and the
      module exports contain no review, archive, or worker start.
- [ ] 3.4 Implement the clean-checkout precondition in the owner's checkout, with worktrees only for
      lane work; verify a dirty checkout stops before any branch switch with the named remedy and the
      tick never runs inside a lane worktree.
- [ ] 3.5 Open the pull request with `gh pr create` (automation label, body with tasks and review
      records) and verify the argument shape against a stubbed `gh`.

## 4. Approval, archive, and merge — `packages/plugin-autobatch/src/host/approval.ts`, `packages/plugin-autobatch/src/host/review-gate.ts`, `packages/plugin-autobatch/src/host/archive.ts`

- [ ] 4.1 Implement `/approve` parsing across issue comments, review bodies, and inline comments with
      the owner check, the comment watermark, and the recorded ids of the dispatcher's own comments;
      verify the exact line, case variants, a foreign author refused as a remark too, a replay, and
      the dispatcher's own comment ignored.
- [ ] 4.2 Read the integration-review state through the `workflows` tool and require a fresh `PASS`
      on the final branch state; verify a stale `PASS` blocks the archive and a remark-then-approve
      fixture re-runs the review.
- [ ] 4.3 Run `openspec archive` from the tick session's shell so the pre-execute gate applies, then
      push exactly one commit; verify a refused gate pushes nothing, a missing receipt names adoption,
      and a green gate moves the change under `changes/archive/` in one commit.
- [ ] 4.4 Implement the check wait and the merge (`gh pr checks`, `gh pr merge --merge`) and verify a
      red check refuses the merge while a green one merges.
- [ ] 4.5 Implement the unarchive path for a remark that arrives after the archive commit; verify the
      change directory is restored and the affected task reviews plus the integration review are
      marked due again.

## 5. Monitor and escalation — `packages/plugin-autobatch/src/host/monitor.ts`, `packages/plugin-autobatch/src/host/escalation.ts`

- [ ] 5.1 Poll open automation pull requests (new comments, mergeability, checks, last activity) and
      extend the claim deadline while a pull request is open; verify fixture states classify as
      remark, conflict, failure, or stall, and an open PR is never re-selected.
- [ ] 5.2 Implement the rebase and regenerate step for a conflicted pull request; verify a temporary
      repository conflict resolves, the branch is force-pushed with a lease, and the affected task
      reviews plus the integration review are marked due again after the update.
- [ ] 5.3 Emit one escalation report per stalled or twice-failed pull request and post it to the
      configured channel; verify a repeated poll sends no second report.
- [ ] 5.4 Apply an owner remark end to end: edit a file on the branch, push, and report the fix in the
      pull request; verify the branch moves, the pull request comment names the change, and the
      integration review is due again.

## 6. Release pull request — `packages/plugin-autobatch/src/host/release.ts`

- [ ] 6.1 Implement the released-set state and the open-release guard: open a release pull request
      only when at least one change pull request merged since the last released version and none is
      open; verify a second quiet interval and a quiet repository both open nothing.
- [ ] 6.2 Implement the bump rule (patch for fixes and documentation, minor for a new capability, no
      automatic major) and run `pnpm release:prepare --version <computed>`; verify the version and the
      regenerated setup tree change in one commit, and a major batch opens no pull request.
- [ ] 6.3 Verify the release pull request never merges itself and that a change pull request never
      contains a version change; document the boundary in `packages/plugin-autobatch/README.md`.

## 7. Skill, bootstrap command, and documentation — `packages/plugin-autobatch/assets/`, `docs/autobatch.md`, `docs/plugins.md`

- [ ] 7.1 Write the `autobatch` skill (tick protocol, one PR per change, `/approve`, monitor,
      escalation, clean checkout, shell archive, release boundary) and verify the skill loads and
      names the exact commands and tool calls.
- [ ] 7.2 Add the bootstrap command that prints one Harness task whose prompt names the checkout and
      the tick prompt, and states that the preset is inherited from the creating session; verify the
      printed prompt.
- [ ] 7.3 Document activation, configuration, and rollback in `docs/autobatch.md`, add the
      `docs/plugins.md` row, and verify `pnpm exec biome check --write` on the touched files.

## 8. Integration verification — repository

- [ ] 8.1 Run `pnpm check` on the integrated revision and verify the full gate passes at the
      configured worker pool.
- [ ] 8.2 Run `pnpm build`, `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`, and
      `pnpm validate:installer`, and verify no generated file drifts.
- [ ] 8.3 Run one acceptance tick against a throwaway OpenSpec repository with two changes created
      through the intake gate, their task reviews approved, and a committed clean checkout; verify two
      pull requests, an `/approve` merge, and one release pull request.

## Workflow follow-up

- Run `pnpm reviews:check --change add-autobatch` before archiving.
- Archive the change after every checked task holds a task-review `PASS` and the integration review
  passes.
- After the release, install it from an external PowerShell with the Desktop app closed and create
  the owner's Harness task; the setup creates neither.
