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
- `pnpm gen:check` — generated files match across 29 plugins (the earlier count of 964 was stale;
  the pinned rerun below records the current count and revision); `pnpm validate:repo` — no
  problems; `pnpm validate:composition` — setup composes on DSH 0.2.2-rc.2;
  `pnpm validate:installer` — install.ps1 enables setup on DSH 0.2.2-rc.2.
- `openspec validate add-backlog-automation --strict` — exit 0 with no errors or warnings after the R3
  backlog-spec repair (45 long-requirement warnings before, 0 after); reconfirmed on 2026-12-24 against
  the artifact repair base `316f47db7aa3264f5e2609dca1704af0cb51c9e6`.

## Pinned integrated-revision verification (earlier docs-lane revision f480152 — historical only)

Revision: `f4801522e602d241b84812caeb5764828b7949e4` (branch `lead/fix-docs`, based on `main`
`71df21b53`; clean tracked tree). This is historical evidence only; it does not bind the final
integrated revision after the repair lanes, and final acceptance on the current integrated SHA has not
been performed. All commands below were run on this historical revision:

- `pnpm gen:check` — exit 0: `gen:check: 1066 generated files match (29 plugin(s))`.
- `pnpm validate:repo` — exit 0: 2560 files scanned, 29 plugin packages, AGENTS.md 16000 bytes
  (budget 16000), no problems.
- `pnpm validate:composition` — exit 0: setup bundle composes on DSH 0.2.2-rc.2 (all checks ok).
- `pnpm validate:installer` — exit 0: install.ps1 enables the setup on DSH 0.2.2-rc.2 (all
  installer checks ok).
- `git diff --exit-code` — exit 0: no tracked working-tree changes after the checks.
- Supporting checks on the same revision: `pnpm typecheck` — exit 0, no errors;
  `pnpm exec vitest run packages/plugin-backlog/test/skills.test.ts` — 9/9 passed;
  `pnpm exec vitest run packages/plugin-backlog/test/release-docs.test.ts
  packages/plugin-backlog/test/tokenomics-skill.test.ts` — 9/9 passed; `biome check` on touched
  files — exit 0.

If final integration adds commits on top of `f480152` (for example merging sibling fix lanes),
repeat the four validators and `git diff --exit-code` on that single integrated HEAD and record
its SHA here before lifting the activation hold.

## Isolated acceptance matrix round (2026-12-15, credential-free)

Command: `node scripts/manual/accept-backlog-round.mjs` (with `DSH_ACCEPT_KEEP=1` only to
print the throwaway root; the throwaway root was removed afterwards).

The harness created a throwaway fixture OpenSpec Git repository (origin + main clone +
dedicated automation clone) and a throwaway `DSH_HOME`, redirected `TEMP`/`TMP`/`TMPDIR`
there, hashed the owner main worktree before and after, and ran the component suites with
the fake GitHub command/API/session boundaries. Observed exit codes:

- idle setup row disabled (`packages/setup/defaults.yml` and generated `cordis.patch.yml`):
  PASS, exit 0.
- `packages/plugin-backlog/test`, `packages/plugin-session-retro/test`,
  `scripts/test/accept-retro-tool.test.ts`: PASS, exit 0, 884 tests passed.
- `packages/plugin-workflows/test/{acceptance,automation-receipt,archive-authorization,review-status,tasks}.test.ts`:
  PASS, exit 0, 106 tests passed.
- `pnpm gen:check`: PASS, exit 0; `scripts/validate-repo.ts`: PASS, exit 0;
  `scripts/validate-composition.ts`: PASS, exit 0.
- owner main worktree hash before/after:
  `02dd701f0eecc2ada9fb1900af2ca85384fa109da2773193ef6dfee732a4afbb` unchanged, exit 0.

Manual shipped retro harness first attempt with the installed CLI failed: exit 1. Root
cause was environment-only: `dsh --version` reports `0.3.0-rc.1`, outside `dsh.json`
`enginesDsh` (`>=0.2.2-rc.2 <0.3.0`); its fixture provider crashes in the 0.3
`createStoredSession` API before the skill checks, and the dependent "another window
positions file" check then saw only `progress.json`. No product defect was found in the
retro publisher or positions store. The harness now has an explicit
`DSH_ACCEPT_SKIP_LIVE_HOST=1` option that records the seven live-Host checks as skipped
(never silently passed) and uses a sentinel sibling positions file to verify the untouched
window behavior independently.

The skip re-run (`DSH_ACCEPT_SKIP_LIVE_HOST=1`) also passed, exit 0 with the seven live
Host checks marked skipped.

Then the live Host was retried with the supported pinned CLI through a throwaway wrapper
on `DSH_CLI` (`pnpm dlx @deepseek-ai/dsh@0.2.2-rc.2 --version` → `0.2.2-rc.2`):
`node scripts/manual/accept-session-retro.mjs` — **exit 0**, `"result": "PASS"`,
`"dshVersion": "0.2.2-rc.2"`, no skipped or failed checks. The real throwaway Host booted
the profile, exposed the installed skill/evidence tool, read the persisted owner turn
through `sessionQuery`, stored positions privately, made no GitHub call during boot, and
then all nine weekly windows, contaminated-plan refusal, bundled-tool-only publisher,
interrupted replays, quiet close/reopen and public capture checks passed. This completes
the retro/publisher exercise for 10.4; discovery jobs remain covered by the isolated
matrix suites below.

Honest boundary: this matrix runs the shipped suites under a throwaway repository and
`DSH_HOME`; it does not yet drive one single-process scenario through every combined step
of 10.3 (especially two proposal PRs plus full monitor/H1/H2/release closure in one
fixture), 10.5 concurrent monitor+nightly on one shared fixture, or 10.6's
integrated #55/migration round in that one fixture. Those tasks remain unchecked for the
lead.

## Final integrated-revision acceptance (2026-12-24)

### Revision and working-tree record

- Integrated base revision: `d2354bea059eb15a5c8c6d1240d16c4929c84c65` (branch
  `fix/backlog-acceptance`). The acceptance evidence commit is a docs-only child of this revision
  (`tasks.md`, `acceptance.md`, `verification.md`); no production source, test, or generated file
  differs from `d2354bea0` (`git diff d2354bea0 -- packages scripts install.ps1` is empty).
- The four pre-existing formatting changes that were temporarily applied while diagnosing the lint
  blocker were reverted before this record was written; see the scope note in 10.1 below.

### Change validation and review-approval audit

- `openspec validate add-backlog-automation --strict` — exit 0: `Change 'add-backlog-automation' is valid`.
- `pnpm -s reviews:check --change add-backlog-automation` — exit 1 with the expected missing task approvals: `task-review PASS 38/81, ERROR 0, missing 43; archive-ready: no`. The 43 missing approvals are the pre-existing missing sections plus the newly checked 10.2, 10.5, and 10.6; no approval record was fabricated here.

### 10.1 Integration build, generation, and full gate — open (pre-existing lint blocker outside scope)

- `pnpm gen` — exit 0: `gen: wrote 1180 files for 30 plugin(s), 18 default(s), 1147 vendored file(s)`.
- `pnpm build` — exit 0: `build: 30 workspace package(s), DSH 0.2.2-rc.2`, `10 client bundle(s) written`.
- After both commands, `git status --short` showed no tracked generated drift under
  `packages/plugin-backlog/lib/`, `packages/plugin-workflows/lib/`, or `packages/setup/`; the generated
  outputs are current on `d2354bea0` so there was no generated output to commit.
- `openspec validate add-backlog-automation --strict` — exit 0:
  `Change 'add-backlog-automation' is valid`.
- `pnpm check` — **exit 1** at `biome check .`: `Found 4 errors. Found 119 warnings.` All four errors are
  pre-existing formatting drift in files outside `add-backlog-automation` acceptance scope:
  `packages/plugin-backlog/test/change-worktree-evidence.test.ts`,
  `packages/plugin-workflows/src/host/retired-roots.ts`,
  `packages/plugin-workflows/test/acceptance.test.ts`, and
  `packages/plugin-workflows/test/review-host.test.ts`.
  `pnpm typecheck` passes (`TypeScript: No errors found`), build/gen pass, and the package acceptance
  suites are recorded below, but the full `pnpm check` gate does not pass on this revision. Per the
  lead's scope direction, the out-of-scope files were left unmodified and task 10.1 remains unchecked.
- Additional out-of-scope blocker found while running the isolated matrix:
  `packages/plugin-workflows/test/acceptance.test.ts` fails consistently at line 556
  (`runs two lanes, a whole-spec review, and a required integration review until PASS`:
  expected 4 reviewer activations, received 5 after turn 3, so the integration round starts while the
  retried lane review's liveness was expected to withhold it). It failed both in the isolated matrix
  and when rerun alone. It is outside the allowed `add-backlog-automation` paths (no
  `packages/plugin-workflows/**` changes were made) and is recorded here for the lead rather than
  papered over.

### 10.2 Final-revision validators and generated-output checks — met

All commands below were run from the clean tree at integrated base `d2354bea059eb15a5c8c6d1240d16c4929c84c65`
and rerun on the evidence HEAD after commit; only `verification.md`/documentation changed in between:

- `pnpm gen:check` — exit 0: `gen:check: 1180 generated files match (30 plugin(s))`.
- `pnpm validate:repo` — exit 0: `validate-repo: 2939 file(s) scanned, 30 plugin package(s), AGENTS.md 15998 bytes (budget 16000), no problems`.
- `pnpm validate:composition` — exit 0: `validate-composition: setup bundle composes on DSH 0.2.2-rc.2`.
- `pnpm validate:installer` — exit 0: `validate-installer: install.ps1 enables the setup on DSH 0.2.2-rc.2`.
- `pnpm typecheck` — exit 0: `TypeScript: No errors found`.
- `pnpm workflows:parity --check` — exit 0: `workflows-parity: the tracked parity report matches the recomputed table`.
- `git diff --exit-code` — exit 0 (no tracked generated or source drift after build/gen/validators).
- Setup output inspection: `packages/setup/defaults.yml` and generated `packages/setup/cordis.patch.yml`
  keep the `dsh-studio-backlog` row `disabled: true`; packaged skills and Host tools are present
  (`plugin.test.ts` passes 9/9 in the isolated run below). No unrelated generated file drifted.

### 10.3 Isolated end-to-end acceptance round — open (outside-scope workflows acceptance failure)

Command (throwaway OpenSpec repository, dedicated automation clone, throwaway `DSH_HOME`, fake
`gh`/GitHub API/session/GitHub App boundaries):

`node scripts/manual/accept-backlog-round.mjs` — **exit 1** overall because one workflows acceptance test
failed:

- `idle setup row disabled` — PASS (setup defaults and generated patch keep the backlog row disabled).
- `packages/plugin-backlog/test` + `packages/plugin-session-retro/test` +
  `scripts/test/accept-retro-tool.test.ts` — **PASS, 1704 tests passed** (exit 0).
- `packages/plugin-workflows/test/{acceptance,automation-receipt,archive-authorization,review-status,tasks}.test.ts`
  — **1 failed | 144 passed (145)**; the sole failure is the pre-existing out-of-scope
  `acceptance.test.ts:556` case described under 10.1 (rerun alone also fails).
- `pnpm gen:check` — PASS; `node scripts/validate-repo.ts` — PASS;
  `node scripts/validate-composition.ts` — PASS.
- Owner main worktree hash before/after:
  `02dd701f0eecc2ada9fb1900af2ca85384fa109da2773193ef6dfee732a4afbb` — **unchanged** (PASS).

Targeted acceptance regressions rerun in a throwaway temp/`DSH_HOME` environment with fake boundaries:

`pnpm exec vitest run packages/plugin-backlog/test/acceptance-concurrent.test.ts packages/plugin-backlog/test/archive-chain-acceptance.test.ts packages/plugin-backlog/test/release-acceptance.test.ts packages/plugin-backlog/test/release-e2e.test.ts packages/plugin-backlog/test/implementation-review.test.ts packages/plugin-backlog/test/issue-delivery.test.ts packages/plugin-backlog/test/github-app.test.ts packages/plugin-backlog/test/board.test.ts`
— **8 files, 72 tests passed** (exit 0).

Verification items in that round (all confirmed by the passing plugin-backlog/session-retro suites;
the overall harness result remains failed only for the out-of-scope workflows case):

- Idle installation and explicit bootstrap/registry schedules: `plugin.test.ts` (registration creates
  no tasks/spawns nothing), `schedule.test.ts` (`bootstrap and sync`, installation creates no
  schedules), `release-acceptance.test.ts` (explicit bootstrap creates tasks, sync updates/removes).
- Parallel issue sessions and delivery reuse: `schedule.test.ts` (`serializes deliveries per issue and
  runs independent issues in parallel`), `issue-delivery.test.ts` (`serializes two overlapping first
  deliveries into one established session`), targeted run 3/3 passed.
- Exploration reports: `publisher.test.ts` (`publishes one sanitized exploration report mentioning the
  owner with a report marker`, `does not duplicate an exploration report after an uncertain write`),
  `schedule.test.ts`/`publisher.test.ts` (`publishes exploration only through the bound issue session tool action`).
- Proposal entry with and without exploration and two independent proposal PRs: `proposal.test.ts`
  (`selects an owner openspec-propose request without exploration or approval`, `publishes multiple
  independent changes of one run despite a legacy cap`, `prepares and opens a second independent change
  of the same run`, `opens nothing when the whole-spec review is missing, stale, or not a PASS`).
- Owner discussion and confirmed replies: `monitor.test.ts` (`routes owner remarks to the original issue
  session and records the confirmed thread reply binding`, `processes an edited owner remark as a new
  revision and confirms its reply before completion`, `identifies every inline review comment by its own id
  and confirms only its own thread`).
- Proposal approval/merge and explicit apply waits: `monitor.test.ts` (`signs once, then merges a
  proposal only with the approved head and green checks`, `merges a proposal only after the presented
  head approval and green checks`, `signs and merges nothing before the check set arrives, then does once
  it is green`), `implementation.test.ts` (`defers label-driven issues awaiting apply while keeping a
  nightly-only plan eligible`, `selects a label-driven issue once its bound owner apply request names the change`).
- Implementation publication, one owner approval of H1, integration review, separate archive-only H2,
  green H2 checks, automatic merge without another approval: targeted `archive-chain-acceptance.test.ts`
  passed 1/1; `implementation.test.ts` (`keeps the archive commit as one push under the standing H1
  approval`, `publishes H2 only through a confirmed preparation and a current integration PASS`),
  `monitor.test.ts` (`merges the verified archive head from the standing H1 approval without requesting
  H2 approval`, `never presents or separately approves the archive-only head`), and workflows targeted
  suites below passed 478/478.
- Confirmed issue labels and release-only issue closure: `monitor.test.ts` completion label cases,
  `release-e2e.test.ts` (5/5 targeted passed, including completed closeout/repeated monitoring),
  `plugin-session-retro/test/publisher.test.ts` (release-closeout exclusion and quiet close/reopen cases).
- Board throughout: `board.test.ts` 16/16 targeted passed (`shows every participating issue stage,
  linked pull requests, H1 approval, archive progress and next owner action without starting a session
  or writing GitHub`, `shows approved H1 and verified archive H2 as pending checks without asking for
  H2 approval`, blocked recovery rows).
- Owner main working tree and index unchanged: harness PASS (hash unchanged above) and
  `acceptance-concurrent.test.ts` main-tree hash assertion passed.

Because the isolated acceptance harness exits 1 on the out-of-scope workflows acceptance failure, task
10.3 remains unchecked for the lead until that suite is green.

### 10.5 Concurrent monitor and nightly ticks — met

- `pnpm exec vitest run packages/plugin-backlog/test/acceptance-concurrent.test.ts` — **1 test passed**
  (also passed inside the isolated matrix's 1704-test plugin-backlog/session-retro run).
- The fixture exercises concurrent `monitor.execute({action:'scan'})` and
  `implementation.execute({action:'plan'})` on one throwaway automation checkout, then concurrent
  presentation and a second nightly `select`. It covers grouped issues (change `gamma` covers #12/#13),
  direct apply (`direct-apply` for change `direct-one`, asserting no `gh pr create`), eligible
  nightly-only plans, explicit deferral (`deferred` change skipped as `label-driven wait`), seven
  eligible changes beyond legacy caps, the existing open implementation PR `alpha` skipped by the
  second tick, no worker branch/worktree add after the second tick, monitor decisions `[5,6]` both
  `present`, journal reservation for the direct entry, and an unchanged owner main tree hash.
- Additional verifications for the same task (all green in the isolated 1704-test run and targeted
  72-test run): one persistent session per issue and serialization (`schedule.test.ts`
  `reserves the issue before creating one persistent new_once task`, `records the first delivery session
  before accepting further work`, `serializes deliveries per issue and runs independent issues in
  parallel`, `suspends a missing or inconsistent bound session without replacement`); stable shared
  coordination (`schedule.test.ts` `groups compatible issues into one change with one coordinator
  session and separate bindings`, `delivers shared decisions to every affected issue session and keeps
  the coordinator across restart`); owner authorizations (`implementation-review.test.ts`
  `resolves the last apply-label change across all actors and rejects cancelled or foreign requests`,
  `carries a direct authorization through claim, dispatch, and pull-request publication`);
  at most four concurrent lanes (`implementation.test.ts` `holds a candidate whose lanes exceed the lane
  cap`, `starts a wide change and groups its lanes by the lane cap`, `implementation-review.test.ts`
  `queues a fifth lane, merges later groups, and blocks opening when an earlier lane reports FINDINGS`);
  recovery of interrupted deliveries/worktrees/publications/label replacements (`issue-delivery.test.ts`
  expiry reconciliation and overlapping first deliveries, `implementation.test.ts` `resumes a partial
  multi-lane dispatch without duplicating worktrees or assignments`, publication-intent recovery
  cases, `publisher.test.ts` interrupted label replacement, `schedule.test.ts` interrupted session
  creation); and second implementation tick reporting the existing PR without starting a worker
  (`acceptance-concurrent.test.ts`).

### 10.6 Integrated #55 and migration regressions — met

Commands run against the isolated throwaway environment with fake GitHub/App boundaries:

- `node scripts/manual/accept-backlog-round.mjs` — plugin-backlog + session-retro suites **1704 tests
  passed**, generated/repository/composition checks passed, owner main hash unchanged; only the
  out-of-scope workflows `acceptance.test.ts` case failed (see 10.1/10.3).
- `pnpm exec vitest run packages/plugin-backlog/test/acceptance-concurrent.test.ts packages/plugin-backlog/test/archive-chain-acceptance.test.ts packages/plugin-backlog/test/release-acceptance.test.ts packages/plugin-backlog/test/release-e2e.test.ts packages/plugin-backlog/test/implementation-review.test.ts packages/plugin-backlog/test/issue-delivery.test.ts packages/plugin-backlog/test/github-app.test.ts packages/plugin-backlog/test/board.test.ts`
  — **8 files, 72 tests passed** (exit 0).
- `pnpm exec vitest run packages/plugin-workflows/test/automation-receipt.test.ts packages/plugin-workflows/test/archive-authorization.test.ts packages/plugin-workflows/test/review-status.test.ts packages/plugin-workflows/test/tasks.test.ts packages/plugin-workflows/test/merge-authorization.test.ts packages/plugin-workflows/test/command-parse.test.ts packages/plugin-workflows/test/gates.test.ts packages/plugin-workflows/test/owned-gates.test.ts packages/plugin-workflows/test/adoption.test.ts packages/plugin-workflows/test/review-snapshot.test.ts`
  — **10 files, 478 tests passed** (exit 0).

Regression confirmations matching the task 10.6 list:

- Revoked H1 approval before archive publication and merge: `implementation.test.ts` (`refuses both
  archive stages through the public tool after the H1 review is dismissed`, `refuses to push the archive
  commit when the H1 review is dismissed during local commit creation`, `refuses the archive push when
  a substantive APPROVED review arrives after the local archive commit`), `monitor.test.ts` (`refuses a
  merge under a later owner remark or a dismissed approval`, `refuses a merge when the standing H1
  approval is dismissed while the base is fetched`).
- Late feedback and restoration: `monitor.test.ts` (`cancels the H2 merge for a substantive COMMENTED
  owner review or an inline comment`, `unarchives a late remark and updates a conflicting branch`,
  `keeps the archive merge cancelled after confirm-reply until restoration and fresh approval`,
  `unarchives a late remark over a later approval and requires a new cycle`), `implementation.test.ts`
  (`restores the change on a late remark and records the new head`, `restores only the archive spec
  transition while preserving independent base edits`, `refuses restoration with conflicting archive
  differences and resumes after restart`).
- Exact H2 ancestry and contents: `implementation.test.ts` (`rejects an archive commit with unrelated
  staged edits or an unexpected second parent`, `rejects a main-spec Purpose edit outside the approved
  delta synchronization`, `keeps the archive commit as one push under the standing H1 approval`),
  `monitor.test.ts` (`refuses to merge an archive head whose git ancestry is not exactly H1 to H2`),
  `merge-authorization.test.ts` (`accepts the standard archive and exact spec sync`, `rejects an unrelated
  implementation edit in the archive commit`, `rejects a plan edit in the archived copy`) and
  `archive-chain-acceptance.test.ts`.
- Receipt A/A acceptance and A/B refusal: `automation-receipt.test.ts` (`allows the A/A pair and refuses
  the A/B pair with the same green evidence`); `archive-authorization.test.ts` (13 tests) and targeted
  workflows run 478/478 passed.
- Actual dispatched section coverage: `review-status.test.ts`, `tasks.test.ts`,
  `review-snapshot.test.ts` (targeted workflows run passed), `implementation.test.ts` (`completes only
  when every started lane has a current PASS`, `never completes a section with the PASS of its earlier
  checked work`, `reads status from the worktree the dispatch assigned, never the list index`),
  `implementation-review.test.ts` (`binds lane waits to the starting revision and rejects a previous
  PASS run`, `keeps a new assignment PENDING for an old PASS before and after pruneRuns`).
- App identity across selection and recovery: `github-app.test.ts` 19/19 targeted passed;
  `publisher.test.ts`/`proposal.test.ts`/`implementation.test.ts` foreign-app author refusal cases;
  `monitor.test.ts` (`recognises the app in the GitHub CLI format and still refuses foreign authors and
  forks`, `renews the installation token at operation boundaries without owner fallback`).
- Distinct CI attempts and incident escalation: `monitor.test.ts` (`counts distinct failed CI attempts
  not repeated polls or multiple check jobs`, `counts reruns of one workflow independently, resets on
  recovery, and escalates a later incident once`, `escalates a stall or a repeated failure once`,
  `escalates once and posts no second comment`).
- Existing release PR patch-to-minor and archived removed-requirement stop: `implementation.test.ts`
  (`updates an open release pull request whose branch carries the previous version label`, `merges the
  target into an existing release branch for a second fix with an unchanged version`, `stops a removed
  requirement or missing declared delta before preparing any version`, `stops the release when a merged
  implementation pull request has no archived artifacts`), `release.test.ts` (`raises an explicit
  conventional feature to a minor release`, `blocks a removed requirement that follows an inline-code
  comment opener literal`, `defers publication for an open competing release pull request only`) and
  `release.test.ts`/`release-gate.test.ts`/`release-e2e.test.ts`.
- Legacy H2 waits resume only with valid evidence: `monitor.test.ts` (`converts a legacy H2 approval
  wait only after verifying the original live H1 approval and exact archive-only successor`, `resumes
  an old H2 approval wait from proven H1 evidence without a second approval`, `refuses an arbitrary
  child commit as a legacy archive successor`).
- Incompatible branch protection blocks merge: `monitor.test.ts` (`refuses a merge when repository
  protection invalidates H1 and reports it without bypass`, `refuses a merge when the standing H1
  approval is dismissed while the base is fetched`), `board.test.ts` (`explains a revoked approval or
  incompatible branch protection as a blocked merge on every row`).

Remaining deployment prerequisites before lifting the activation hold (also recorded in
[verification.md](verification.md)):

1. Close issue #55; the four #55 regressions (approval freshness, dispatched section coverage,
   removed-requirement release classification, installed-app identity) are green in these suites, but
   the issue closure and owner acceptance remain external steps.
2. Install the GitHub App with contents/issues/pull-request write and metadata/checks read permissions;
   store the private key in the profile secret (`dsh-studio-backlog/github-app` by default) and configure
   the machine-local registry app/installation ids, nine labels, and tracker.
3. Confirm repository protection permits the standing H1 approval to remain effective for the verified
   archive-only H2 (or report incompatible protection to the owner without bypassing it).
4. Verify the single designated scheduling machine, explicitly enable the required rows, and run the
   explicit bootstrap from a normal main-checkout session; do not enable `dsh-studio-backlog` before
   these prerequisites are met.

### 17.1 Final conformance verification — matrix complete, task open pending out-of-scope blockers

[verification.md](verification.md) records the full matrix: proposal goals and all 21 What Changes
bullets, design decisions D1–D31, and every requirement and scenario of all three delta specs
(**165 requirements and 423 scenarios**), with code/test/check citations. No `add-backlog-automation`
requirement or scenario discrepancy remained after inspection and the recorded test runs. The
integration-state extension of the job registry kinds/defaults by concurrently active changes is
documented there as authorized delta supersession rather than a defect.

Task 17.1 remains unchecked only because the final integrated gate is not fully green for the two
pre-existing out-of-scope blockers recorded above (`pnpm check` lint formatting drift in four files;
the failing `packages/plugin-workflows/test/acceptance.test.ts` lane-loop case); the lead should resolve
or waive those and rerun the full gate before closing 10.1, 10.3, and 17.1.
