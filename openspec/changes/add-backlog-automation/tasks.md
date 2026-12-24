# Tasks

The change has 84 numbered tasks: 81 checked and 3 unchecked (10.1, 10.3, and 17.1). Of the
81 checked tasks, 38 currently have a portable task-review `PASS` and 43 are missing one (all checked
tasks in sections 5, 8, 11–13, 15, and 16 plus the newly checked acceptance tasks 10.2, 10.5, and
10.6). The two orphan approval records that matched no current task were removed. The wording
corrections to tasks 4.4 and 8.5 changed only continuation lines, so their taskIds are unchanged;
task 4.4 retains its current PASS and task 8.5 remains missing.

The 40 checked tasks in sections 5, 8, 11–13, 15, and 16 were re-audited after the 2026-12-18 audit.
The audit repaired the single-approval monitor merge, the `backlog_issue` exploration completion
action, multi-issue proposal coordinator assignment, the label-driven apply binding, and the shipped
skill contracts, with focused regressions. The remaining production wiring gaps are now closed: the
monitor reads the issue description for marker verification and invokes the optional Host-generated
`sessionId` marker writer after a confirmed delivery (11.3); `deliverSharedDecision` has production
callers for confirmed shared outcomes and published results, and approved shared proposals establish
persistent issue tasks and a coordinator (11.5); and nightly proposal and implementation publication
results are delivered into the original persistent issue sessions (16.2). These tasks have focused
regression coverage; their current task-review PASS remains to be recorded by the review workflow.

The 2026-12-24 acceptance round recorded in `acceptance.md` and the requirement/scenario matrix in
`verification.md` closed the following section 10/17 work:

- 10.2: `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`,
  `pnpm validate:installer`, `pnpm typecheck`, `pnpm workflows:parity --check`, and
  `git diff --exit-code` passed on integrated revision `d2354bea0` (and after the docs-only evidence
  commit); the final SHA is recorded in `acceptance.md`.
- 10.5 and 10.6: the concurrent monitor/nightly fixture and the integrated #55/migration regression
  suites passed in throwaway fixtures with fake GitHub App/command/session boundaries (see
  `acceptance.md`).
- 17.1: `verification.md` records confirmations for every proposal goal, What Changes bullet, design
  decision D1–D31, and all 165 requirements/423 scenarios of the three delta specs; no
  `add-backlog-automation` requirement or scenario discrepancy was found.

Tasks 10.1, 10.3, and 17.1 remain open because of two pre-existing, out-of-scope blockers recorded in
`acceptance.md`: (1) `pnpm check` exits 1 at `biome check .` on formatting drift in four files outside
this change's acceptance scope (`packages/plugin-backlog/test/change-worktree-evidence.test.ts`,
`packages/plugin-workflows/src/host/retired-roots.ts`,
`packages/plugin-workflows/test/acceptance.test.ts`, and
`packages/plugin-workflows/test/review-host.test.ts`), while `pnpm gen`, `pnpm build`, typecheck, and
the package suites pass; and (2) `packages/plugin-workflows/test/acceptance.test.ts:556` fails
consistently (expected 4 reviewer activations, received 5), outside the allowed backlog-acceptance
paths. Both are left unmodified for the lead to resolve or waive.

Section 8's checked tasks remain checked and follow the revised single-approval acceptance in
sections 13 and 15; no separate H2 approval is required. Their current task-review PASS evidence is
still missing, as it is for sections 5, 11–13, 15, and 16, and for the newly checked tasks 10.2, 10.5,
and 10.6. The `workflows` review/gate ownership and the section 10 serial integration tail are
unchanged. Do not rely on a missing or stale PASS.

## 1. Package, registry, GitHub App, and host foundation — `packages/plugin-backlog/`, `packages/setup/`

- [x] 1.1 Scaffold `packages/plugin-backlog` (manifest, Host entry, patch fragment, tsconfig reference, README
      row) and verify `pnpm gen` regenerates the fragment and `pnpm build` emits `lib/`.
- [x] 1.2 Implement the `.dsh/backlog.json` registry reader with the four job kinds, the proposed defaults, the
      label map, the monitor entry, the app settings, and validation that names a bad key; verify tests cover
      defaults, precedence, an unknown kind, a disabled monitor, and an invalid value.
- [x] 1.3 Add the bundle dependency, the `disabled: true` row, and the skill registration to `packages/setup`,
      then verify `pnpm gen`, `pnpm gen:check`, and `pnpm validate:repo` pass.
- [x] 1.4 Implement the GitHub App token helper (app id, installation id, private key from a profile secret,
      per-run installation token) and make every automation write use the app's token; verify no private key
      or token is tracked and a review by the app cannot count as the owner's approval.
- [x] 1.5 Implement the git-ignored `.dsh/backlog/` state (lease, batch journal, presentation comment and
      head, the owner's approval review id and commit, the app's and monitor's identities, fingerprint, run
      report) and the checkout lock; verify tests cover claim, expiry, recovery, and a waiting branch switch.
- [x] 1.6 Implement the change claim through the GitHub Create Reference API with the full ref
      `refs/heads/automation/claim/<change>`, the run id and lease recorded before the create, the actual 201
      response read back, and the ref deleted after the lease; verify a second Create Reference fails and a
      restart can read the claim record.
- [x] 1.7 Implement the bootstrap and sync that create one task per enabled job plus exactly one enabled
      monitor task from the registry, and remove or disable a disabled job's task; verify a schedule stub
      records one create per enabled job, one monitor create, and a removal after the monitor is disabled.
- [x] 1.8 Provision and reuse the dedicated clean automation checkout; the first install from the main
      checkout creates it and switches the creating session to it only for the task creation; verify the tasks
      capture it and the main checkout's working tree and index stay unchanged.
- [x] 1.9 Extend the checkout lock to the proposal, implementation, and monitor HEAD and index operations;
      verify the implementation waits while the proposal holds the lock and the branch and index survive.
- [x] 1.10 Implement the missing-prerequisite preflight (`gh auth status`, the GitHub App installation and
      token, OpenSpec root, labels, the retro row for an enabled retro job) and verify it stops with one remedy
      line and writes nothing.
- [x] 1.11 Implement the read-only owner board that lists for each change the proposal pull request, the
      implementation pull request, the current state, and the next owner action; verify one change shows both
      pull requests and the board reads without an agent session.

## 2. Issue publisher — `packages/plugin-backlog/src/host/publisher.ts`

- [x] 2.1 Implement create/update with the configured labels, the hidden marker, and the stable fingerprint,
      authored by the app; verify a `gh` stub records one create for a new finding and one comment for a repeat.
- [x] 2.2 Implement the closed-recurrence reopen, the per-job cap, and the read-back; verify the stub sees a
      reopened issue, no duplicate create, and no second comment on a replay.
- [x] 2.3 Implement the public-content sanitizer (secrets, machine paths, session quotes and identifiers) and
      verify a rejected draft sends no create or comment and names the failed rule privately.

## 3. Proposal job and change pull request — `packages/plugin-backlog/src/host/proposal.ts`, `packages/plugin-backlog/assets/backlog-proposal/`

- [x] 3.1 Implement approved-label selection with the live-proposal exclusion, the active-change `Fixes #<n>`
      exclusion, the archived-unreleased exclusion, and the per-run cap; verify fixture tests skip an
      unapproved issue, a live proposal, an active change, an archived unreleased change, and an issue beyond
      the cap.
- [x] 3.2 Implement change artifact creation on `automation/change/<name>` in the automation checkout, with
      one `Fixes #<n>` line per issue, `.openspec.yaml` with its created date, `openspec validate <name>
      --strict`, and the whole-spec review `PASS` gate; verify a failing review opens no pull request.
- [x] 3.3 Open the app-authored proposal pull request with the `automation` label, the `Refs #<n>` body, and
      the plan-only content; verify the argument shape against a stubbed `gh` and that no `Fixes` keyword
      reaches the body.
- [x] 3.4 Write the proposal skill and the registry entry; verify the skill names the approved-only selection,
      the one-PR-per-change rule, and that the owner approves with a standard GitHub review.

## 4. Approval receipt and monitor — `packages/plugin-workflows/src/host/`, `packages/plugin-backlog/src/host/monitor.ts`

- [x] 4.1 Implement the Host automation receipt action: require the owner's APPROVED review whose commit id
      equals the presented head, the plan digest computed from that approved commit tree, `openspec validate
      <name> --strict`, a current whole-spec `PASS`, and green checks, then sign the receipt for that digest
      (no prior receipt is required); verify the app's own and foreign reviews write nothing and the local-PASS
      case with a different approved tree signs nothing.
- [x] 4.2 Add the read-only receipt verification to `plugin-workflows`: check the signature, workspace, change
      name, and digest without writing; verify a bad signature with a matching digest authorizes nothing and
      writes nothing.
- [x] 4.3 Implement the archive-gate digest comparison in `plugin-workflows`: a receipt whose signed digest
      differs from the current `PASS` digest is refused; verify the pair A/A allows the archive and A/B refuses
      it with the same task and integration evidence.
- [x] 4.4 Implement the monitor's proposal path (the owner's review, the receipt, the merge) and
      implementation path (the owner's H1 review as the archive permission, the integration review, the archive
      through the standard shell command, the archive commit's check wait, the merge without a second
      approval, the unarchive on a late remark); verify the archive commit requires no second owner approval
      and an unknown branch prefix merges nothing.
- [x] 4.5 Implement the re-presentation path for an active change whose receipt is stale: present plan B's
      implementation head, take the owner's APPROVED review, sign the B receipt, and resume the archive; verify
      the transition from the A/B refusal through the B approval to the archive.
- [x] 4.6 Implement the review filter (the app's own and foreign reviews, the changes-requested review as a
      remark, an approval before the presentation), the remark update under the checkout lock, the conflict
      resolution by a base merge with a normal push, and one escalation per stall or repeated failure; verify
      every ignored case and the conflict path.
- [x] 4.7 Verify the archive gate refusal path: with a green integration `PASS` but an open required step, the
      branch and change directory stay unchanged and the run reports the refusal.

## 5. Retrospective publisher and migration — `packages/plugin-session-retro/`, `packages/plugin-backlog/assets/backlog-retro/`

- [x] 5.1 Move the checked publisher into `packages/plugin-session-retro` (a Host tool or bundled script),
      invoke it from the bundle, remove the dependency on the repository-local `scripts/session-retro.ts`, and
      verify a fresh checkout runs the preflight without a copied script.
- [x] 5.2 Implement the retro job with the main-checkout evidence root and the main checkout's
      `.dsh/session-retro` publisher progress; verify a completed owner session is in the digest and the saved
      cutoff, positions, and pending window survive. Exclude open issues awaiting backlog release closeout from
      automatic quiet close using the configured completion label or a recorded confirmed implementation merge,
      and end the exclusion once release closeout completes; verify the configured-label, interrupted-label,
      ordinary-close, and released-reopen regressions.
- [x] 5.3 Implement the migration: the old weekly task is disabled, a completed window and a pending retry
      both resume without reopening the history; verify both cases and no second publisher state.
## 6. Exploratory discovery — `packages/plugin-backlog/assets/backlog-exploratory/`, `packages/plugin-backlog/test/discovery.test.ts`

- [x] 6.1 Implement the read-only exploratory run (bounded focus, evidence, P0-P3 severity, timebox) and
      verify it writes no working-tree file and no change.
- [x] 6.2 File the findings through the publisher with the `exploratory testing` and `priority:` labels; verify a
      fixture run creates one issue per finding within the cap and none beyond it.

## 7. Refactoring discovery — `packages/plugin-backlog/assets/backlog-refactoring/`, `packages/plugin-backlog/test/discovery.test.ts`

- [x] 7.1 Implement the read-only audit (ranked register, evidence, risk, proposed class) and verify it makes
      no production edit and opens no change.
- [x] 7.2 File the ranked candidates through the publisher with the `refactoring` label; verify the fixture
      run creates the capped issues and reports the rest privately.

## 8. Implementation job — `packages/plugin-backlog/src/host/implementation.ts`, `packages/plugin-backlog/assets/backlog-implementation/`

- [x] 8.1 Implement eligible-change selection from the fetched remote target branch SHA and its exact tree, with
      the approved digest on it, the receipt verified through the Host's read-only check, the unchecked-task
      rule, `openspec validate <name> --strict`, the open-implementation-PR exclusion, the live-claim
      exclusion, and the claim expiry; verify fixture tests skip a mismatched receipt, an unmerged proposal, an
      open implementation PR, a local branch behind the remote, and a claimed change.
- [x] 8.2 Implement the batch composition (change and lane caps, shared-package and shared-capability
      exclusion, the oldest `.openspec.yaml` created date wins a capped slot) and verify two overlapping
      candidates land in different batches and the older plan wins one free slot.
- [x] 8.3 Implement lane dispatch (one tagged worker and one worktree per lane), the explicit `workflows
      start` per due unit, and the wait for `PASS`; verify a fake reviewer test starts one run per unit and
      stops on a `FINDINGS` record.
- [x] 8.4 Open one app-authored implementation pull request per change on `automation/impl/<name>` with the
      code, refreshed generated files, checked tasks, review records, the `Refs #<n>` body, no archive, and no
      version change; verify the argument shape against a stubbed `gh`.
- [x] 8.5 Implement the owner's H1 approval as the archive permission, the integration review, the archive-time
      digest check, the standard shell `openspec archive` path, the archive commit's check wait, the merge
      without a second approval, and the unarchive on a late remark; verify a re-planned branch is not archived,
      the archive commit requires no second owner approval, a red check refuses the merge, and a late remark
      restores the change.
- [x] 8.6 Implement the release pull request only when a new implementation merge exists after the last
      release and no release PR is open, authored by the app and owner-merged, with patch for
      fixes/documentation, minor for a new capability, and a major stop; verify a repeated quiet interval opens
      nothing, an open patch PR becomes minor when a capability merges, and a major change waits for the owner.
- [x] 8.7 Write the implementation skill and the registry entry; verify the skill names the batch, lane,
      owner-review, archive, release, and unarchive boundaries and the monitor ownership.

## 9. Documentation, setup, and worktree reuse — `docs/`, `packages/setup/`

- [x] 9.4 Update `docs/plugins.md` with the configured retrospective cadence, disabled default, bundled
      publisher, checkout-derived repository, main-checkout progress, required row and tools, and retirement
      of the weekly task before enabling the new cadence; verify the guidance against
      `packages/plugin-session-retro/` and run `pnpm exec biome check --write docs/plugins.md`.
- [x] 9.1 Update `docs/backlog-automation.md` and the backlog entry in `docs/plugins.md` for the GitHub App
      permissions and secret, single scheduling machine, registry and explicit bootstrap, nine labels,
      owner-only requests, configurable polling, persistent issue sessions and public marker, grouped changes,
      nightly coexistence, direct application, review replies, single-approval archive, board, release stops,
      migration, recovery, and rollback. Include the #55 activation hold, required regression and acceptance
      evidence, compatible branch protection, retrospective migration, existing worktree cleanup, and retired
      `add-autobatch` protocol; verify the walkthrough against both entry paths and run
      `pnpm exec biome check --write docs/backlog-automation.md docs/plugins.md`.
- [x] 9.2 Retire `add-autobatch` without syncing its deltas: move the change out of the active set in a way
      that does not install its `/approve` requirement into the main specs; verify no second approval protocol
      appears in `openspec/specs/`.
- [x] 9.3 Record the supersede in `docs/openspec-status.md` and document the worktree reuse and the
      `autoRemove` default; verify no code in `packages/plugin-worktrees` changed and the documented config
      matches the plugin defaults.

## 11. Issue requests, persistent sessions, and proposals — `packages/plugin-backlog/src/host/config.ts`, `packages/plugin-backlog/src/host/preflight.ts`, `packages/plugin-backlog/src/host/schedule.ts`, `packages/plugin-backlog/src/host/publisher.ts`, `packages/plugin-backlog/src/host/proposal.ts`

- [x] 11.1 Implement the nine configurable labels in `config.ts` and `preflight.ts`, and the request and
      transition rules in `proposal.ts` and `publisher.ts`. Recognize `openspec-explore`,
      `openspec-propose`, and `openspec-apply` only from authenticated owner label events. Maintain
      `openspec-explore-done`, `openspec-propose-done`, `openspec-apply-ready`, `openspec-apply-done`,
      `openspec-change-proposal`, and `openspec-change-applying` on their designated resources. Persist
      participation and event identity, prefer the most advanced applicable request, and confirm destination
      labels before removing consumed labels; verify `config.test.ts`, `preflight.test.ts`,
      `proposal.test.ts`, and `publisher.test.ts` cover foreign events, status-only labels, simultaneous
      requests, replay versus reapplication, preserved unrelated labels, missing prerequisites, and recovery
      after each interrupted replacement.
- [x] 11.2 Implement the unique repository, issue, task, and session binding in `schedule.ts`. Reserve the
      issue before creating its dedicated `new_once` task in the automation checkout, record the first
      delivery's session before accepting further work, and queue subsequent deliveries by stable stage and
      event or revision identity. Keep registry tasks on `new` under separate ownership; verify
      `schedule.test.ts` covers concurrent selectors, interruption after session creation but before binding
      persistence, retries, serialized deliveries per issue, parallel independent issues, registry sync,
      reopening, and suspension of missing, archived, conflicting, or inconsistent sessions without creating
      replacements or per-issue polling schedules.
- [x] 11.3 Implement the optional Host-generated `sessionId` marker in `publisher.ts` and its binding check
      in `schedule.ts`. Preserve the latest issue text and unrelated markers, verify the published body, and
      reconcile uncertain writes against locally owned task, repository, issue, session, and checkout
      evidence; verify `publisher.test.ts` and `schedule.test.ts` reject copied, malformed, conflicting, and
      unverifiable markers without redirecting delivery, retain the original binding, and reject identifiers,
      transcripts, private paths, and credentials from every other public publication.
- [x] 11.4 Implement issue exploration in `schedule.ts` and `publisher.ts`. Deliver `openspec-explore` with
      the issue URL to its persistent session, read the issue, discussion, and repository context, and publish
      a sanitized app-authored comment mentioning the owner with findings, evidence, possible approaches, and
      outstanding questions. Record the intent and verify the issue, author, and report marker before
      completing the label transition; verify `schedule.test.ts` and `publisher.test.ts` cover an uncertain
      write, recovery without a duplicate report, no change or implementation, no discovery-budget charge,
      and no implicit proposal.
- [x] 11.5 Implement shared-change coordination in `proposal.ts` and `schedule.ts`. Persist the complete
      compatible issue set, stable change name, coordinating original issue session, separate bindings and
      stage histories, and delivery of shared decisions and results to affected sessions; verify
      `proposal.test.ts` and `schedule.test.ts` cover restart with the same coordinator, one branch and pull
      request per applicable stage, issue-specific context and links, one responsible session per remark,
      and deferred or incompatible issues remaining outside unauthorized implementation.
- [x] 11.6 Implement explicit and nightly proposal selection and publication in `proposal.ts`. Remove the
      proposal selection and publication cap while retaining nightly `approved for work`, the existing
      triage and ownership exclusions, and durable explicit-stage precedence. Deliver `openspec-propose`
      with each issue URL, read all comments including exploration reports, and prepare the complete dated
      plan with matching standalone `Fixes #<n>` lines. Require strict validation and a current whole-spec
      `PASS`, publish one plan-only `openspec-change-proposal` pull request with exact `Refs #<n>` lines
      and genuine owner questions, and confirm or repair every backlink before recording completion;
      verify `proposal.test.ts` covers direct proposal entry, all result pages, concurrent selection,
      rechecked eligibility, pending publication recovery, stale plans, multiple proposals beyond a legacy
      cap, and no issue-closing keyword in the pull-request body.

## 12. GitHub identity, polling, owner discussion, and approval — `packages/plugin-backlog/src/host/github.ts`, `packages/plugin-backlog/src/host/approval.ts`, `packages/plugin-backlog/src/host/monitor.ts`

- [x] 12.1 Implement one authenticated installed-app identity and pull-request ownership comparison in
      `github.ts` and `approval.ts`. Prefer stable account identifiers, recognize `<slug>[bot]` and
      `app/<slug>`, require independent bot evidence for a bare slug, and validate repository, source
      repository, branch pair, and change association. Renew installation credentials at operation
      boundaries without an owner-credential fallback; verify `github-app.test.ts` and `monitor.test.ts`
      reproduce the #55 author-filter regression and reject unrelated apps, similarly named users, forks,
      mismatched identifiers, unexpected branches, and labels without ownership evidence.
- [x] 12.2 Implement complete polling and reconciliation in `monitor.ts` through the Host GitHub operations
      in `github.ts`. Use the single registry monitor with its configurable 30-minute default and reconcile
      issue events, discussion, changes, linked pull requests, pending writes, reviews, threads, checks,
      conflicts, and tracked merges or closures before acting. Enumerate every relevant page and stop the
      affected decision on incomplete evidence; verify `monitor.test.ts` covers later pages, interrupted
      reads, previously tracked closed or merged pull requests, restart, and reconciliation shared with
      nightly selection without additional polling services.
- [x] 12.3 Replace the newest-remark timestamp in `monitor.ts` with per-event GitHub identity and revision
      tracking for owner conversation comments, inline comments and replies, submitted review bodies, and
      review states. Route each outstanding remark once to the responsible original issue session, confirm
      the app's reply in the corresponding thread or identifiable pull-request discussion before recording
      completion, and reconcile edited remarks as new revisions; verify `monitor.test.ts` covers equal
      timestamps, multiple pages, edits, interrupted replies, grouped issues, ignored app and foreign
      messages, and outstanding feedback taking precedence over approval.
- [x] 12.4 Implement live approval and proposal merge decisions in `approval.ts` and `monitor.ts`. Record
      the app's presentation comment, time, and head separately from the owner's review identity, account,
      commit, and submission time. Require the exact live post-presentation `APPROVED` review, complete
      discussion, strict validation, current whole-spec evidence, green checks, and an issued and verified
      receipt. Recheck authorization immediately before merging with the expected head and confirm the
      adopted plan on the fetched target before adding `openspec-apply-ready` to each issue; verify
      `monitor.test.ts` covers dismissed, missing, superseded, stale, and pre-presentation reviews, failed
      merge, interrupted readiness updates, no fallback to older approval, and explicit apply waits alongside
      eligible nightly-only proposals.
- [x] 12.5 Implement the implementation monitor's single-approval decision in `monitor.ts` and `approval.ts`.
      Preserve the H1 presentation and accepted review throughout the archive cycle, reconcile a recorded
      H2 before ordinary new-head presentation, and wait for green required checks on the verified
      archive-only successor. Immediately before merging, verify the open app-owned pull request, live H1
      approval, discussion, H1 adoption evidence, exact H1-to-H2 relationship, checks, and actual head.
      Merge against expected H2 and confirm the merge before completing every issue's apply transition;
      verify `monitor.test.ts` covers revoked approval, unexpected successors, pending or failed checks,
      incompatible protection, uncertain merge results, partial label updates, and no H2 approval request
      or premature issue closure.
- [x] 12.6 Implement conflict handling and incident escalation in `monitor.ts` and `github.ts`. Merge the
      base with a normal merge commit and push, repeat affected validation and reviews, and require fresh
      presentation after changed work. Identify distinct CI attempts by the applicable head, workflow run
      identity, and run attempt, counting consecutive completed failures independently of polling frequency
      or the number of check jobs. Escalate once per repeated-failure or inactivity incident with the pull
      request, reason, and required action; verify `monitor.test.ts` covers repeated polls of one failure,
      multiple checks in one attempt, reruns of the same workflow run, two successive failed attempts,
      recovery, a later independent incident, inactivity, and no force-push.

## 13. Implementation selection, execution, and publication — `packages/plugin-backlog/src/host/implementation.ts`, `packages/plugin-backlog/src/host/claim.ts`

- [x] 13.1 Remove implementation selection and batch change-count limits in `implementation.ts`. Retain
      every eligible candidate in a resumable queue ordered by `.openspec.yaml` creation date and change
      name, exclude shared packages and capabilities from the same batch, and dispatch successive groups
      of at most four concurrent lanes. Preserve discovery publication caps; verify `implementation.test.ts`
      covers legacy caps, inventories beyond existing read limits, equal dates, overlapping changes, a
      change with more than four lanes, and queued work advancing as capacity becomes available.
- [x] 13.2 Implement shared merged-plan eligibility and renewable claims in `implementation.ts` and
      `claim.ts`. Select the exact fetched target tree, require complete artifacts, unchecked tasks, strict
      validation, current read-only receipt verification, and authorization for every participating
      label-driven issue. Reconcile open pull requests, pending publications, claims, and skipped reasons,
      reselect on target movement, and release ownership only after confirmed handoff; verify
      `implementation.test.ts` and `claim.test.ts` cover explicit versus nightly selection, deferred issues,
      unmerged plans, mismatched receipts, competing creates at the same SHA, lease renewal, expired or
      ambiguous claims, and interrupted handoff.
- [x] 13.3 Implement direct `openspec-apply` entry in `implementation.ts` for an authenticated owner request
      without an adopted proposal. Bind authorization to the event, covered issues, change, and fetched
      target revision, reconcile existing work, read the complete issue discussion, and prepare the dated
      OpenSpec plan with matching `Fixes #<n>` lines on `automation/impl/<name>`. Require strict validation
      and a current whole-spec `PASS` before implementation; verify `implementation.test.ts` covers direct
      entry without a prior receipt or proposal pull request, existing-work recovery, no fabricated earlier
      stages, refusal to convert a failed merged-plan receipt into direct entry, and no archive authority
      before H1 approval.
- [x] 13.4 Implement recoverable lane dispatch in `implementation.ts`. Commit the plan and shared contracts
      before dispatch, record the change, resolved section key, heading ordinal, assigned task ids, selected
      revision, branch, worktree, and worker identity, and reconcile the actual Git worktree and branch
      before retrying creation or starting a worker; verify `implementation.test.ts` covers interruption
      immediately after worktree creation, partial multi-lane dispatch, existing matching worktrees,
      mismatched ownership or revision, preserved local work, and exactly one tagged worker per assignment.
- [x] 13.5 Bind lane review waits in `implementation.ts` to the recorded dispatch and `workflows` run.
      Start all due independent units together after their assigned work and focused checks, retain
      individual units outside sections, and require authoritative coverage of the complete current checked
      section including every assigned task. Integrate reviewed branches and repeat affected reviews after
      input changes; verify `implementation.test.ts` reproduces #55 with a filtered lane list, an earlier
      assignment's `PASS`, unchecked or moved tasks, missing coverage or worktree, changed inputs, a pending
      newer run, and current `FINDINGS` or `ERROR` preventing advancement.
- [x] 13.6 Implement the common implementation publication path in `implementation.ts` for merged plans and
      direct entry. Publish one `openspec-change-applying` pull request with the active plan, implementation,
      refreshed generated files, checked tasks, committed review evidence, exact `Refs #<n>` lines, and
      outstanding owner questions when applicable. Confirm the app, repository, branch pair, head, label,
      every issue association, and absence of another implementation pull request before handing off;
      verify `implementation.test.ts` covers grouped issues, a direct plan included in the same pull request,
      uncertain publication recovery, a second tick starting no worker, and refusal of an archive, version
      bump, or issue-closing keyword at presentation.

## 14. Authoritative review evidence and adoption — `packages/plugin-workflows/src/host/`, `packages/plugin-workflows/test/`

- [x] 14.1 Implement authoritative section evidence in `review.ts`, `review-snapshot.ts`, `tasks.ts`, and
      the existing run records. Retain the run, workspace and reviewed worktree, change, resolved section key
      and heading ordinal, reviewed revision and digest, complete frozen checked task set, settlement state,
      and verdict. Bind task ids and texts, artifacts, and reviewed snapshot content; verify
      `review.test.ts`, `review-snapshot.test.ts`, and `tasks.test.ts` cover previously approved checked
      tasks, excluded unchecked tasks, changed task text, and individual tasks outside a resolvable section
      without changing queue, retry, settlement, or portable approval behavior.
- [x] 14.2 Implement assignment-aware read-only status in `review-status.ts` and `index.ts` for whole-spec,
      section, individual-task, and integration reviews. Match the actual dispatch worktree, starting
      revision, section identity, assigned ids, recorded review run, reviewed inputs, and complete current
      checked set. Report missing or stale evidence and the current pending, `FINDINGS`, or `ERROR` result;
      verify `review-status.test.ts` and `host-wiring.test.ts` reproduce the #55 stale-PASS defect, reject
      missing historical coverage, another assignment or worktree, changed inputs, and newer unsettled or
      failed reviews, and leave all evidence, gates, and autostart settings unchanged on repeated reads.
- [x] 14.3 Extend Host-only issuance and read-only verification in `automation-receipt.ts`, `receipts.ts`,
      and `index.ts` to approved proposal heads and directly introduced or revised implementation plans.
      Compute the digest from the approved commit tree, require the live owner review, strict validation,
      current matching whole-spec `PASS`, and green checks, and verify signature, workspace, change, tree,
      and digest without renewing evidence; verify `automation-receipt.test.ts` covers first issuance at
      H1 without a merged proposal, revised plan B, revoked approval, unreadable commits, mismatched
      working copies, missing evidence, and refusal of model-originated writes.
- [x] 14.4 Preserve the authenticated archive gate in `archive-authorization.ts`, `engine-gates.ts`, and
      `gates.ts` while applying the current receipt and review evidence contract. Require the applicable
      intake or authenticated receipt, matching plan digest, current whole-spec and integration evidence,
      and completed required steps; verify `archive-authorization.test.ts`, `gates.test.ts`, and
      `owned-gates.test.ts` cover matching and mismatched digests, stale integration evidence, refused
      archive commands and moves, existing command-parser exemptions, and no authorization from journal
      entries, worker reports, or text claims.

## 15. Shared publication, archive, and release (serial) — `packages/plugin-backlog/src/host/`, `packages/plugin-backlog/test/`

- [x] 15.1 Apply the shared app ownership comparison from `github.ts` across `publisher.ts`, `proposal.ts`,
      `implementation.ts`, `monitor.ts`, `preflight.ts`, and `board.ts`, including candidate selection,
      publication confirmation, pending-write recovery, open and merged pull-request discovery, and release
      selection. Route every automation write through renewed installation credentials and verify the
      expected resource after publication; verify `github-app.test.ts`, `publisher.test.ts`,
      `proposal.test.ts`, `implementation.test.ts`, and `monitor.test.ts` recognize both supported bot
      representations throughout the lifecycle and leave foreign resources untouched.
- [x] 15.2 Implement the H1 archive prerequisites in `implementation.ts` and `monitor.ts`. After the
      qualifying owner approval, obtain or verify adoption for the H1 tree, start integration review on the
      final implementation revision, require its current `PASS`, committed task evidence, and the issue
      closeout plan. Recheck live approval, head, discussion, and receipt immediately before the standard
      session-shell `openspec archive <name> --yes` invocation; verify `implementation.test.ts` and
      `monitor.test.ts` cover revocation before the command, direct and revised plan adoption, missing
      closeout evidence, digest mismatch, and a gate refusal leaving the active change unchanged.
- [x] 15.3 Implement verified archive publication and recovery in `implementation.ts`, `monitor.ts`, and
      `state.ts`. Under the checkout lock, verify the exact change movement and corresponding main-spec
      synchronization, create one separate H2 commit with H1 as its sole parent, and record the publication
      intent. Immediately before pushing, re-read the live pull request, actual H1 head, accepted owner
      review, subsequent remarks, and H1 receipt. Confirm remote H2 and retain the complete authorized
      relationship; verify `implementation.test.ts` and `monitor.test.ts` reproduce #55 with revocation
      during archive or local commit creation, reject unrelated edits, unexpected staged files or parents,
      changed heads, late feedback, and missing evidence, and recover an uncertain push without creating
      another archive commit.
- [x] 15.4 Implement interruption and restoration in `implementation.ts`, `monitor.ts`, and `state.ts`.
      Cancel the pending merge when H1 approval is revoked or late owner feedback arrives. For required
      revisions, restore the active change and reverse only the recorded H1-to-H2 specification differences
      through an ordinary commit in the original issue session. Address the feedback, confirm replies,
      rerun affected reviews, and obtain fresh approval; verify `implementation.test.ts` and
      `monitor.test.ts` cover later unrelated edits, conflicting or unverifiable restoration, base merges,
      restart during restoration, and preservation of branch history.
- [x] 15.5 Correct release classification in `implementation.ts` using the complete authenticated
      unreleased implementation set and the corresponding proposals and delta specs in the fetched target
      tree, including archived changes. Classify fixes and documentation as patch, qualifying additions as
      minor, and any removed capability or requirement as an owner decision. Stop on missing or unreadable
      evidence; verify `implementation.test.ts` reproduces #55 with an archived `REMOVED Requirements`
      section absent from the proposal and covers mixed changes, removal precedence, incomplete artifacts,
      and a quiet interval without new merges.
- [x] 15.6 Implement creation and actual in-place updating of the owner-merged release pull request in
      `implementation.ts` using the existing `scripts/release-prepare.ts`, generation, and validation
      paths. Recompute and recheck the complete merged set before publication, update the existing release
      branch, shared version, generated setup, and pull-request content, and confirm the published result.
      Record an owner decision when a removal blocks an existing release; verify `implementation.test.ts`
      covers an additional fix, patch-to-minor promotion on the same pull request, a newly discovered
      removal, target movement during preparation, interrupted publication, and no second pull request,
      stale update, or app merge.

## 16. Host integration, recovery, and operator guidance (serial) — `packages/plugin-backlog/src/host/`, `packages/plugin-backlog/assets/`, `packages/plugin-backlog/test/`

- [x] 16.1 Implement the shared durable journal and checkout coordination in `state.ts`, `checkout.ts`,
      `tools.ts`, and `index.ts`. Persist issue reservations, deliveries, participation, publication intents
      and confirmations, claims, batches, assignments, consumed review identities, archive relationships,
      merges, release membership, and incidents in the automation checkout's private state. Enforce one live
      lease per job and one active dispatch per issue, reconcile expiration, and verify the expected branch,
      revision, and lock ownership before dependent operations; verify `state.test.ts`, `checkout.test.ts`,
      and `tools.test.ts` cover competing runs, restart, lock loss, resumed sessions, independent parallel
      work, and release of the checkout lock while waiting for the owner.
- [x] 16.2 Wire the registry jobs, issue-task scheduling, existing-session delivery, stage methods, GitHub
      operations, and `workflows` services through `index.ts` and `tools.ts`. Keep installation and row
      activation idle, retain one configurable monitor and separately owned issue tasks, and stop affected
      operations with one remedy when prerequisites or the configured tracker adapter are unavailable;
      verify `plugin.test.ts`, `tools.test.ts`, `schedule.test.ts`, and `preflight.test.ts` cover first
      bootstrap, sync and disable, unchanged unrelated schedules, the supported tracker boundary, and
      delivery to the original issue session from both monitor and nightly jobs.
- [x] 16.3 Implement the per-issue read-only board in `board.ts` using the reconciled journal and verified
      GitHub resources. Show every participating issue's stage, linked change, applicable pull requests,
      review and check status, H1 approval, archive progress, blocked reason, and next owner action; verify
      `board.test.ts` covers exploration-only issues, explicit apply waits, direct entry, every issue in a
      shared change, missing sessions, recovery, incompatible protection, pending H2 checks without an H2
      approval prompt, and refresh without starting a session or writing to GitHub.
- [x] 16.4 Implement migration and rollback reconciliation in `config.ts`, `schedule.ts`, `state.ts`,
      `monitor.ts`, and `implementation.ts`. Preserve supported registry values, job ids, owned schedules,
      checkout, discovery caps, completed tasks, valid review evidence, and receipts. Reconcile existing
      app-owned pull requests, active and archived-unreleased changes, issue associations, claims, and
      pending writes before resuming. Convert a legacy H2 approval wait only after verifying the original
      live H1 approval and exact archive-only successor; verify `config.test.ts`, `state.test.ts`,
      `schedule.test.ts`, and `monitor.test.ts` cover proven recovery, ambiguous ownership, invalid legacy
      archives, and disabling owned registry and issue tasks without losing recoverable state.
- [x] 16.5 Update `assets/backlog/SKILL.md`, `assets/backlog-proposal/SKILL.md`,
      `assets/backlog-implementation/SKILL.md`, `assets/backlog-monitor/SKILL.md`, the discovery and
      retrospective guidance under `assets/`, and their catalog descriptions in `src/host/index.ts`
      within `packages/plugin-backlog`. Cover the nine labels, owner decisions, persistent delivery,
      grouped changes, direct entry, complete selection, bounded lane concurrency, confirmed replies,
      single-approval archiving, release updates, and recovery; verify `skills.test.ts` and
      `discovery.test.ts` reject obsolete change quotas and H2 approval instructions while retaining
      discovery limits, read-only discovery, and the existing retrospective boundaries.
- [x] 16.6 Complete the operator documentation in 9.1 and 9.4 and verify the activation and rollback
      instructions against `packages/setup/defaults.yml`, `packages/plugin-backlog/`,
      `packages/plugin-session-retro/`, and `packages/plugin-worktrees/`. Confirm the backlog row remains
      disabled, installation creates no schedules, the nine workflow labels are checked before use, the
      old weekly retrospective is retired before enabling its replacement, and activation requires #55
      closure, regression evidence, isolated acceptance, compatible branch protection, and explicit owner
      action.

## 10. Integration verification (serial, `resource: integrated checkout`) — `packages/plugin-backlog/`, `packages/plugin-workflows/`, `packages/plugin-session-retro/`, `packages/setup/`, `openspec/changes/add-backlog-automation/`

- [ ] 10.1 After live reviews settle, run `pnpm build` and `pnpm gen` for the integrated sources and commit
      the resulting generated output under `packages/plugin-backlog/lib/`, `packages/plugin-workflows/lib/`,
      and `packages/setup/`. Run `openspec validate add-backlog-automation --strict` and one `pnpm check`
      on the pinned integrated revision; verify the change validates, the full gate passes at the configured
      worker pool, and the tested revision is recorded.
- [x] 10.2 After 10.1 records the final integrated revision SHA, run `pnpm gen:check`,
      `pnpm validate:repo`, `pnpm validate:composition`, and `pnpm validate:installer` on that exact SHA
      and inspect `git diff --exit-code`; verify the committed build and setup output matches its sources,
      the packaged skills and Host services are current, the backlog row remains disabled, and no unrelated
      generated file drifts. Record that final SHA in `acceptance.md`.
- [ ] 10.3 Run an isolated end-to-end acceptance round using `packages/plugin-backlog/`,
      `packages/plugin-workflows/`, a throwaway OpenSpec repository, dedicated automation checkout,
      throwaway `DSH_HOME`, and a GitHub App test boundary. Verify idle installation, explicit bootstrap,
      registry schedules, parallel issue sessions, exploration reports, proposal entry with and without
      exploration, two independent proposal pull requests, owner discussions and confirmed replies,
      proposal approval and merge, explicit apply waits, implementation publication, one owner approval
      of H1, integration review, a separate archive-only H2, green H2 checks, automatic merge without
      another approval, confirmed issue labels, and release-only issue closure. Verify the board throughout
      and confirm that the owner's main working tree and index remain unchanged.
- [x] 10.4 Exercise `packages/plugin-session-retro/` and the discovery jobs in `packages/plugin-backlog/`
      against the isolated checkout. Verify the bundled publisher works without a repository-local script,
      the checkout determines the target repository, the old weekly task is disabled, completed and pending
      windows resume from the main checkout's `.dsh/session-retro`, and discovery still enforces its
      publication limits, deduplication, sanitization, and read-only working-tree boundaries.
- [x] 10.5 Exercise concurrent monitor and nightly ticks through `packages/plugin-backlog/` with grouped
      issues, direct apply entry, an eligible nightly-only plan, explicit deferrals, and more eligible changes
      than the legacy caps. Verify one persistent session per issue, stable shared coordination, all required
      owner authorizations, no preliminary proposal pull request for direct entry, at most four concurrent
      lanes, recovery of interrupted deliveries, worktrees, publications, and label replacements, and a
      second implementation tick reporting the existing pull request without starting another worker.
- [x] 10.6 Run the integrated #55 and migration regressions through `packages/plugin-backlog/test/` and
      `packages/plugin-workflows/test/` against the isolated acceptance environment. Verify revoked H1
      approval before archive publication and merge, late feedback and restoration, exact H2 ancestry and
      contents, receipt A/A acceptance and A/B refusal, actual dispatched section coverage, app identity
      across selection and recovery, distinct CI attempts and incident escalation, and an existing release
      pull request updated from patch to minor or stopped by an archived removed requirement. Verify legacy
      H2 waits resume only with valid evidence and incompatible branch protection blocks the merge.
      Record the acceptance results and remaining deployment prerequisites before lifting the activation hold.

## 17. Final conformance verification (serial) — `openspec/changes/add-backlog-automation/acceptance.md`

- [ ] 17.1 Verify the final implementation against every proposal goal, design decision, requirement, and
      scenario in all three delta specs (`backlog-automation`, `session-retro`, and `workflows`). Record the
      code, test, and check confirmations in `openspec/changes/add-backlog-automation/acceptance.md` and fix
      every discrepancy before closing this task.

### Workflow follow-up

- Preserve the original completed tasks and their review history. Obtain a current whole-spec `PASS` for
  the revised plan. Start each due task-review unit in its owning worktree, collect the authoritative
  verdicts, and commit current portable approvals for every checked task.
- Run `pnpm issues:close --change add-backlog-automation` before archiving and record the closeout plan
  for #55. Leave actual issue closure to release closeout.
- Run `pnpm reviews:check --change add-backlog-automation` and obtain a current integration-review `PASS`
  on the combined revision. Sync the `backlog-automation`, `workflows`, and `session-retro` deltas and
  archive through the standard gated OpenSpec workflow.
- Keep `openspec/changes/archive/2026-12-12-add-autobatch/` as history without synchronizing its deltas.
  The retired `/approve` comment protocol grants no authority.
- Keep `dsh-studio-backlog` disabled until #55 is closed, all four defect regressions pass, the integrated
  acceptance results are recorded, and repository protection permits the approved H1 to remain effective
  for its verified archive-only H2. Report incompatible protection to the owner without bypassing it.
- After those conditions are met, require explicit owner activation. Install the GitHub App with the
  documented permissions, store its private key in the profile secret, configure the machine-local registry,
  verify the existing workflow and discovery labels, and enable the required rows. Bootstrap from a normal
  session in the main checkout. Confirm that the registry tasks capture the automation checkout, exactly one
  enabled monitor uses the configured interval, and the first issue request establishes exactly one
  persistent issue task.
- Before resuming existing work, reconcile owned schedules, issue bindings, app-authored pull requests,
  claims, pending publications, and archive transitions. Resume the retrospective independently after
  disabling the previous weekly task and confirming the existing main-checkout progress.
- For rollback, disable the backlog row and its owned registry and issue tasks. Preserve the automation
  checkout, GitHub resources, session bindings, review evidence, and private progress. Reconcile every
  in-progress archive against its recorded approval protocol before resuming an older package version.
