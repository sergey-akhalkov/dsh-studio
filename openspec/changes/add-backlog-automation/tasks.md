# Tasks

## 1. Package, registry, GitHub App, and host foundation — `packages/plugin-backlog/`, `packages/setup/`

- [ ] 1.1 Scaffold `packages/plugin-backlog` (manifest, Host entry, patch fragment, tsconfig reference, README
      row) and verify `pnpm gen` regenerates the fragment and `pnpm build` emits `lib/`.
- [ ] 1.2 Implement the `.dsh/backlog.json` registry reader with the four job kinds, the proposed defaults, the
      label map, the monitor entry, the app settings, and validation that names a bad key; verify tests cover
      defaults, precedence, an unknown kind, a disabled monitor, and an invalid value.
- [ ] 1.3 Add the bundle dependency, the `disabled: true` row, and the skill registration to `packages/setup`,
      then verify `pnpm gen`, `pnpm gen:check`, and `pnpm validate:repo` pass.
- [ ] 1.4 Implement the GitHub App token helper (app id, installation id, private key from a profile secret,
      per-run installation token) and make every automation write use the app's token; verify no private key
      or token is tracked and a review by the app cannot count as the owner's approval.
- [ ] 1.5 Implement the git-ignored `.dsh/backlog/` state (lease, batch journal, presentation comment and
      head, the owner's approval review id and commit, the app's and monitor's identities, fingerprint, run
      report) and the checkout lock; verify tests cover claim, expiry, recovery, and a waiting branch switch.
- [ ] 1.6 Implement the change claim through the GitHub Create Reference API with the full ref
      `refs/heads/automation/claim/<change>`, the run id and lease recorded before the create, the actual 201
      response read back, and the ref deleted after the lease; verify a second Create Reference fails and a
      restart can read the claim record.
- [ ] 1.7 Implement the bootstrap and sync that create one task per enabled job plus exactly one enabled
      monitor task from the registry, and remove or disable a disabled job's task; verify a schedule stub
      records one create per enabled job, one monitor create, and a removal after the monitor is disabled.
- [ ] 1.8 Provision and reuse the dedicated clean automation checkout; the first install from the main
      checkout creates it and switches the creating session to it only for the task creation; verify the tasks
      capture it and the main checkout's working tree and index stay unchanged.
- [ ] 1.9 Extend the checkout lock to the proposal, implementation, and monitor HEAD and index operations;
      verify the implementation waits while the proposal holds the lock and the branch and index survive.
- [ ] 1.10 Implement the missing-prerequisite preflight (`gh auth status`, the GitHub App installation and
      token, OpenSpec root, labels, the retro row for an enabled retro job) and verify it stops with one remedy
      line and writes nothing.
- [ ] 1.11 Implement the read-only owner board that lists for each change the proposal pull request, the
      implementation pull request, the current state, and the next owner action; verify one change shows both
      pull requests and the board reads without an agent session.

## 2. Issue publisher — `packages/plugin-backlog/src/host/publisher.ts`

- [ ] 2.1 Implement create/update with the configured labels, the hidden marker, and the stable fingerprint,
      authored by the app; verify a `gh` stub records one create for a new finding and one comment for a repeat.
- [ ] 2.2 Implement the closed-recurrence reopen, the per-job cap, and the read-back; verify the stub sees a
      reopened issue, no duplicate create, and no second comment on a replay.
- [ ] 2.3 Implement the public-content sanitizer (secrets, machine paths, session quotes and identifiers) and
      verify a rejected draft sends no create or comment and names the failed rule privately.

## 3. Proposal job and change pull request — `packages/plugin-backlog/src/host/proposal.ts`, `assets/backlog/`

- [ ] 3.1 Implement approved-label selection with the live-proposal exclusion, the active-change `Fixes #<n>`
      exclusion, the archived-unreleased exclusion, and the per-run cap; verify fixture tests skip an
      unapproved issue, a live proposal, an active change, an archived unreleased change, and an issue beyond
      the cap.
- [ ] 3.2 Implement change artifact creation on `automation/change/<name>` in the automation checkout, with
      one `Fixes #<n>` line per issue, `.openspec.yaml` with its created date, `openspec validate <name>
      --strict`, and the whole-spec review `PASS` gate; verify a failing review opens no pull request.
- [ ] 3.3 Open the app-authored proposal pull request with the `automation` label, the `Refs #<n>` body, and
      the plan-only content; verify the argument shape against a stubbed `gh` and that no `Fixes` keyword
      reaches the body.
- [ ] 3.4 Write the proposal skill and the registry entry; verify the skill names the approved-only selection,
      the one-PR-per-change rule, and that the owner approves with a standard GitHub review.

## 4. Approval receipt and monitor — `packages/plugin-workflows/src/host/`, `packages/plugin-backlog/src/host/monitor.ts`

- [ ] 4.1 Implement the Host automation receipt action: require the owner's APPROVED review whose commit id
      equals the presented head, the plan digest computed from that approved commit tree, `openspec validate
      <name> --strict`, a current whole-spec `PASS`, and green checks, then sign the receipt for that digest
      (no prior receipt is required); verify the app's own and foreign reviews write nothing and the local-PASS
      case with a different approved tree signs nothing.
- [ ] 4.2 Add the read-only receipt verification to `plugin-workflows`: check the signature, workspace, change
      name, and digest without writing; verify a bad signature with a matching digest authorizes nothing and
      writes nothing.
- [ ] 4.3 Implement the archive-gate digest comparison in `plugin-workflows`: a receipt whose signed digest
      differs from the current `PASS` digest is refused; verify the pair A/A allows the archive and A/B refuses
      it with the same task and integration evidence.
- [ ] 4.4 Implement the monitor's proposal path (the owner's review, the receipt, the merge) and
      implementation path (the owner's H1 review as the archive permission, the integration review, the archive
      through the standard shell command, the H2 archive-commit approval, the check wait, the merge, the
      unarchive on a late remark); verify the archive commit waits for its own approval and an unknown branch
      prefix merges nothing.
- [ ] 4.5 Implement the re-presentation path for an active change whose receipt is stale: present plan B's
      implementation head, take the owner's APPROVED review, sign the B receipt, and resume the archive; verify
      the transition from the A/B refusal through the B approval to the archive.
- [ ] 4.6 Implement the review filter (the app's own and foreign reviews, the changes-requested review as a
      remark, an approval before the presentation), the remark update under the checkout lock, the conflict
      resolution by a base merge with a normal push, and one escalation per stall or repeated failure; verify
      every ignored case and the conflict path.
- [ ] 4.7 Verify the archive gate refusal path: with a green integration `PASS` but an open required step, the
      branch and change directory stay unchanged and the run reports the refusal.

## 5. Retrospective publisher and migration — `packages/plugin-session-retro/`, `scripts/session-retro.ts`, `packages/plugin-backlog/assets/`

- [ ] 5.1 Move the checked publisher into `packages/plugin-session-retro` (a Host tool or bundled script),
      invoke it from the bundle, remove the dependency on the repository-local `scripts/session-retro.ts`, and
      verify a fresh checkout runs the preflight without a copied script.
- [ ] 5.2 Implement the retro job with the main-checkout evidence root and the main checkout's
      `.dsh/session-retro` publisher progress; verify a completed owner session is in the digest and the saved
      cutoff, positions, and pending window survive.
- [ ] 5.3 Implement the migration: the old weekly task is disabled, a completed window and a pending retry
      both resume without reopening the history; verify both cases and no second publisher state.
- [ ] 5.4 Update `docs/plugins.md` for the configured cadence, the bundled publisher, the progress location,
      and the activation row; verify `pnpm exec biome check` on the edited page.

## 6. Exploratory discovery — `packages/plugin-backlog/src/host/exploratory.ts`, `assets/backlog/`

- [ ] 6.1 Implement the read-only exploratory run (bounded focus, evidence, P0-P3 severity, timebox) and
      verify it writes no working-tree file and no change.
- [ ] 6.2 File the findings through the publisher with `exploratory testing` and `priority:` labels; verify a
      fixture run creates one issue per finding within the cap and none beyond it.

## 7. Refactoring discovery — `packages/plugin-backlog/src/host/refactoring.ts`, `assets/backlog/`

- [ ] 7.1 Implement the read-only audit (ranked register, evidence, risk, proposed class) and verify it makes
      no production edit and opens no change.
- [ ] 7.2 File the ranked candidates through the publisher with the `refactoring` label; verify the fixture
      run creates the capped issues and reports the rest privately.

## 8. Implementation job — `packages/plugin-backlog/src/host/implementation.ts`, `assets/backlog/`

- [ ] 8.1 Implement eligible-change selection from the fetched remote target branch SHA and its exact tree, with
      the approved digest on it, the receipt verified through the Host's read-only check, the unchecked-task
      rule, `openspec validate <name> --strict`, the open-implementation-PR exclusion, the live-claim
      exclusion, and the claim expiry; verify fixture tests skip a mismatched receipt, an unmerged proposal, an
      open implementation PR, a local branch behind the remote, and a claimed change.
- [ ] 8.2 Implement the batch composition (change and lane caps, shared-package and shared-capability
      exclusion, the oldest `.openspec.yaml` created date wins a capped slot) and verify two overlapping
      candidates land in different batches and the older plan wins one free slot.
- [ ] 8.3 Implement lane dispatch (one tagged worker and one worktree per lane), the explicit `workflows
      start` per due unit, and the wait for `PASS`; verify a fake reviewer test starts one run per unit and
      stops on a `FINDINGS` record.
- [ ] 8.4 Open one app-authored implementation pull request per change on `automation/impl/<name>` with the
      code, refreshed generated files, checked tasks, review records, the `Refs #<n>` body, no archive, and no
      version change; verify the argument shape against a stubbed `gh`.
- [ ] 8.5 Implement the owner's H1 approval as the archive permission, the integration review, the archive-time
      digest check, the standard shell `openspec archive` path, the H2 archive-commit approval, the check wait,
      the merge, and the unarchive on a late remark; verify a re-planned branch is not archived, the archive
      commit waits for its own approval, a red check refuses the merge, and a late remark restores the change.
- [ ] 8.6 Implement the release pull request only when a new implementation merge exists after the last
      release and no release PR is open, authored by the app and owner-merged, with patch for
      fixes/documentation, minor for a new capability, and a major stop; verify a repeated quiet interval opens
      nothing, an open patch PR becomes minor when a capability merges, and a major change waits for the owner.
- [ ] 8.7 Write the implementation skill and the registry entry; verify the skill names the batch, lane,
      owner-review, archive, release, and unarchive boundaries and the monitor ownership.

## 9. Documentation, setup, and worktree reuse — `docs/`, `packages/setup/`

- [ ] 9.1 Write `docs/backlog-automation.md` (the GitHub App setup and secret, the automation checkout,
      registry, bootstrap, the owner review, proposal/implementation approval, the board, the retro row and
      migration, rollback, superseded `add-autobatch`) and the `docs/plugins.md` row; verify `pnpm exec biome
      check --write` on both files.
- [ ] 9.2 Retire `add-autobatch` without syncing its deltas: move the change out of the active set in a way
      that does not install its `/approve` requirement into the main specs; verify no second approval protocol
      appears in `openspec/specs/`.
- [ ] 9.3 Record the supersede in `docs/openspec-status.md` and document the worktree reuse and the
      `autoRemove` default; verify no code in `packages/plugin-worktrees` changed and the documented config
      matches the plugin defaults.

## 10. Integration verification — repository

- [ ] 10.1 Run `pnpm check` on the integrated revision and verify the full gate passes at the configured
      worker pool.
- [ ] 10.2 Run `pnpm build`, `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`, and
      `pnpm validate:installer`; verify no generated file drifts.
- [ ] 10.3 Run one acceptance round against a throwaway OpenSpec repository and a `gh` stub in the dedicated
      automation checkout with the app token: verify the first install from the main checkout, the four
      discovery/proposal jobs, two proposal pull requests, one owner review and merge, exactly one
      implementation pull request, the H1 and H2 approvals with the archive waiting for H2, then the second
      owner review and merge and the second implementation pull request, the archive gate A/A and A/B cases,
      the board showing both pull requests and the next action, the bundled retro preflight with no
      repository-local script, and no schedule at install.
- [ ] 10.4 Verify the retro migration: a completed window and a pending window both resume from the main
      checkout's `.dsh/session-retro`, and the old weekly task is disabled.
- [ ] 10.5 Verify the two consecutive implementation ticks: the second tick reports the open implementation
      pull request and starts no worker while the first PR waits for the owner.

## Workflow follow-up

- Run `pnpm reviews:check --change add-backlog-automation` before archiving.
- Archive the change after every checked task holds a task-review `PASS` and the integration review passes.
- Activate the bundle after installation: create and install the GitHub App, store its private key in the
  profile secret, enable the row and the `session-retro` row, create the labels, disable the old weekly task,
  run the bootstrap from the main checkout, and verify the tasks name the automation checkout and the job
  prompts. The setup creates none.
- Retire `openspec/changes/add-autobatch` as history only: archive or remove it without syncing its deltas, so
  its `/approve` requirement never becomes a second active protocol.
