# Backlog automation — final conformance verification

Date: 2026-12-24. Target change: `add-backlog-automation` in branch `fix/backlog-acceptance`,
based on integrated revision `d2354bea059eb15a5c8c6d1240d16c4929c84c65` (the outer merge commit was
`db0d3b042` on `main`; this branch's integration base is `d2354bea0`). Commands, pass counts, revision
records, and honest boundaries are in [acceptance.md](acceptance.md).

Method: direct inspection of the production Host code, the `workflows` review/receipt/archive code, and
the `session-retro` publisher, cross-checked against every requirement and scenario in the three delta
specs below and against the complete test suites and isolated acceptance runs recorded in
[acceptance.md](acceptance.md). External-services boundary: the acceptance runs use throwaway fixtures,
temporary `DSH_HOME`, a throwaway OpenSpec Git repository/automation clone, and the existing fake
`gh` command / GitHub API / session / App boundaries; no live GitHub App credentials, network writes,
desktop profile, or `~/.dsh` were used. Deployment checks that require the real repository settings
(GitHub App installation, branch protection compatible with the H1-to-H2 single approval, issue #55
closure, and explicit owner activation) remain prerequisites before lifting the activation hold.

Coverage counts: **165 requirements** and **423 scenarios** across the three delta specs:
`backlog-automation` (141 requirements, 349 scenarios), `session-retro` (3 requirements, 8 scenarios),
and `workflows` (21 requirements, 66 scenarios). Every requirement entry below lists every one of its
scenario names verbatim and the code/test evidence confirming it.

## Proposal goals

| Proposal goal | Confirmation |
| --- | --- |
| Owner controls OpenSpec stages through GitHub issue labels and may enter at any stage. | BA-16–BA-24, BA-39, BA-43, BA-85–BA-89; `config.test.ts`, `proposal.test.ts`, `implementation.test.ts`, `implementation-review.test.ts`, `monitor.test.ts`. |
| One persistent DSH conversation per participating issue across all stages and PR discussion. | BA-25–BA-33, BA-63–BA-66; `schedule.test.ts`, `issue-delivery.test.ts`, `monitor.test.ts`, `state.test.ts`. |
| Independent issues run in parallel; related issues may share a change; per-run change limits are removed. | BA-24, BA-40–BA-42, BA-92–BA-93; `proposal.test.ts`, `implementation.test.ts`, `implementation-review.test.ts`, `acceptance-concurrent.test.ts`. |
| Existing nightly proposal, discovery, retrospective, and implementation jobs stay operational alongside labels. | BA-01–BA-07, BA-21–BA-22, BA-75–BA-79; `config.test.ts`, `schedule.test.ts`, `proposal.test.ts`, `implementation.test.ts`, `plugin-session-retro` suites. |
| One review-ready proposal PR and one implementation PR per change when both stages are requested. | BA-49–BA-52, BA-101–BA-104; `proposal.test.ts`, `implementation.test.ts`, `proposal.test.ts`/`implementation.test.ts` grouped-change cases. |
| One owner approval of the implementation authorizes archiving and merging the exact authorized result. | BA-105–BA-119; `monitor.test.ts`, `implementation.test.ts`, `archive-chain-acceptance.test.ts`, `workflows/automation-receipt.test.ts`. |
| Interrupted runs recover without duplicate sessions, publications, changes, or pull requests. | BA-26–BA-28, BA-35–BA-36, BA-60–BA-61, BA-72, BA-90–BA-91, BA-113, BA-129–BA-130, BA-137; `state.test.ts`, `checkout.test.ts`, `claim.test.ts`, `publisher.test.ts`, `proposal.test.ts`, `implementation.test.ts`, `monitor.test.ts`. |
| #55 defects are resolved and checkout isolation, release, discovery, and retrospective safety are retained. | BA-10–BA-11, BA-13–BA-15, BA-54–BA-56, BA-68–BA-69, BA-73–BA-74, BA-80–BA-81, BA-97–BA-100, BA-108, BA-115–BA-116, BA-120–BA-126; `github-app.test.ts`, `review-status.test.ts`, `implementation-review.test.ts`, `release.test.ts`, `release-e2e.test.ts`, `plugin-session-retro` publisher tests. |

## Proposal What Changes

| Proposal change bullet | Confirmation |
| --- | --- |
| Deliver `@dsh-studio/plugin-backlog` shipped disabled with registry, Host state, board, publisher, skills, bootstrap, and one monitor. | BA-01–BA-07, BA-127–BA-135; `packages/plugin-backlog/src/host/{config,schedule,tools,board,publisher,preflight,index}.ts`; `plugin.test.ts`, `config.test.ts`, `schedule.test.ts`, `preflight.test.ts`, `tools.test.ts`, `board.test.ts`, setup disabled-row check. |
| Run label-driven flow beside nightly jobs with explicit precedence and deferrals. | BA-21–BA-24, BA-37–BA-39, BA-62, BA-82–BA-83; `proposal.test.ts`, `implementation.test.ts`, `acceptance-concurrent.test.ts`. |
| Poll at a configurable interval without webhooks; reconcile before action and resume interrupted work. | BA-34–BA-36; `config.ts`, `schedule.ts`, `monitor.ts`; `monitor.test.ts`, `schedule.test.ts`, `acceptance-concurrent.test.ts`. |
| One persistent session per issue; parallel independent issues; deliver all stages/discussion; dedicated `new_once` task; bounded public `sessionId` marker; private content preserved. | BA-25–BA-33, BA-63–BA-66; `schedule.test.ts`, `issue-delivery.test.ts`, `publisher.test.ts`, `monitor.test.ts`. |
| Owner enters at any stage; related issues share change/PRs with separate sessions; remove per-run change limits; retain lane bound, conflict exclusions, discovery caps. | BA-16–BA-24, BA-39–BA-42, BA-73–BA-74, BA-92–BA-93; `proposal.test.ts`, `implementation.test.ts`, `implementation-review.test.ts`, `discovery.test.ts`. |
| `openspec-explore`: URL delivery, preliminary analysis, sanitized issue comment mentioning owner, confirmed label replacement. | BA-43–BA-45; `publisher.test.ts`, `schedule.test.ts`, `skills.test.ts`. |
| `openspec-propose`: URL delivery, all comments including exploration, one plan-only PR/change with stage label, verified issue links, label replacement. | BA-46–BA-52; `proposal.test.ts`, `publisher.test.ts`, `skills.test.ts`. |
| Proposal protocol: complete plan artifacts/dates, standalone `Fixes` lines, `Refs`-only PR body, strict validation and current whole-spec PASS before publication. | BA-47–BA-52; `proposal.test.ts`, workflows whole-spec evidence tests. |
| Direct owner questions to owner on PRs; monitor conversation, inline threads, and reviews; reply in context and update in original issue session. | BA-63–BA-69; `monitor.test.ts`, `publisher.test.ts`, `skills.test.ts`. |
| Standard owner APPROVED review bound to presented head; ignore app/foreign; obtain receipt, merge proposal, mark readiness, and wait for explicit apply for label-driven plans. | BA-53–BA-62; `monitor.test.ts`, `github-app.test.ts`, `implementation.test.ts`, `automation-receipt.test.ts`, `board.test.ts`. |
| `openspec-apply` with direct-entry exception; plan+implementation together with required reviews in implementation PR. | BA-82–BA-89, BA-101–BA-104; `implementation.test.ts`, `implementation-review.test.ts`, `acceptance-concurrent.test.ts`. |
| Retain nightly implementation selection from fetched target with verified receipt; share claims/conflicts/lanes/reviews; one linked implementation PR with applying label, evidence, no archive/version bump. | BA-82–BA-84, BA-90–BA-104; `implementation.test.ts`, `implementation-review.test.ts`, `claim.test.ts`, `acceptance-concurrent.test.ts`. |
| One owner approval of implementation; integration review, separate archive-only H2, green H2 checks, automatic merge without second approval; confirmed completion labels; closure only in release closeout. | BA-105–BA-116; `monitor.test.ts`, `implementation.test.ts`, `archive-chain-acceptance.test.ts`, `release.test.ts`/`release-e2e.test.ts`. |
| Bind approval to reviewed implementation and archive-only successor; recheck before archive publication and merge; revoked/changed blocks; restore on late remark and require fresh approval. | BA-54–BA-56, BA-108, BA-110–BA-112, BA-115, BA-117–BA-119; `monitor.test.ts`, `implementation.test.ts`, `archive-chain-acceptance.test.ts`. |
| `workflows` owns verdicts, authenticated receipts, read-only verification, archive-gate digest comparison, direct/revised-plan adoption, and stale section review rejection. | WF-01–WF-21; `automation-receipt.test.ts`, `gates.test.ts`, `owned-gates.test.ts`, `archive-authorization.test.ts`, `review-status.test.ts`, `tasks.test.ts`, `review-snapshot.test.ts`, `review.test.ts`. |
| Use GitHub App for every write, private key in profile secret, short-lived renewed credentials, reliable app-PR recognition, foreign excluded, owner sole reviewer. | BA-08–BA-11; `github.ts`, `github-app.test.ts`, `monitor.test.ts`, `publisher.test.ts`, `proposal.test.ts`, `implementation.test.ts`. |
| Dedicated clean automation checkout + checkout lock; base-merge conflict resolution never force-push; escalate once per incident; board shows stage/PRs/next owner action. | BA-12–BA-15, BA-67–BA-69, BA-132–BA-133; `tools.test.ts`, `checkout.test.ts`, `monitor.test.ts`, `board.test.ts`. |
| Owner-merged batched release PR only for new merges, recomputed as changes merge; patch/minor classification; stop for removed requirement/major; never app-merge. | BA-120–BA-126; `release.test.ts`, `release-gate.test.ts`, `release-e2e.test.ts`, `implementation.test.ts`, `skills.test.ts`. |
| Deterministic issue publication (dedup, confirmed writes, sanitization, active/archived-unreleased exclusions); discovery remains read-only through publisher. | BA-70–BA-74; `publisher.test.ts`, `discovery.test.ts`, `skills.test.ts`. |
| `session-retro`: configured cadence, checkout repository, bundled publisher, preserve main progress/migration, quiet-close exclusion for pending release incl. configured label or confirmed interrupted merge, end exclusion after closeout. | SR-01–SR-03, BA-75–BA-79; `plugin-session-retro/test/publisher.test.ts`, `evidence.test.ts`, `plugin-backlog/test/schedule.test.ts`, `preflight.test.ts`, `skills.test.ts`. |
| Reuse `plugin-worktrees` cleanup unchanged; keep `add-autobatch` retired as history without syncing deltas. | BA-80–BA-81, BA-140–BA-141; `docs/backlog-automation.md`, `config.test.ts`, `schedule.test.ts`, archived change presence, main-spec search. |

## Design decisions

| Decision | Confirmation |
| --- | --- |
| D1 One Harness task per enabled registry job | BA-01–BA-06; `config.ts`, `schedule.ts`, `schedule.test.ts`, `config.test.ts`, `tools.test.ts`. |
| D2 One persistent `new_once` task per issue | BA-25–BA-30; `state.ts`, `schedule.ts`, `schedule.test.ts`, `issue-delivery.test.ts`, `state.test.ts`. |
| D3 Bounded public `sessionId` routing marker | BA-31–BA-33; `publisher.ts`, `publisher.test.ts`, `monitor.test.ts`, `schedule.test.ts`. |
| D4 One plugin owns both entry paths | BA-01–BA-11, BA-132–BA-137; `packages/plugin-backlog/src/host/index.ts`, `plugin.test.ts`, all plugin-backlog suites. |
| D5 Dedicated automation checkout and shared Git lock | BA-12–BA-15; `tools.ts`, `checkout.ts`, `tools.test.ts`, `checkout.test.ts`, `acceptance-concurrent.test.ts`, harness hash check. |
| D6 Registry and single monitor polling entry | BA-01–BA-07, BA-34; `config.ts`, `schedule.ts`, `monitor.ts`, `config.test.ts`, `schedule.test.ts`, `monitor.test.ts`. |
| D7 Explicit stage labels as durable owner requests | BA-16–BA-24, BA-39; `proposal.ts`, `monitor.ts`, `config.test.ts`, `proposal.test.ts`, `monitor.test.ts`, `publisher.test.ts`. |
| D8 Preserve nightly approved-only proposal selection | BA-37–BA-39; `proposal.ts`, `proposal.test.ts`, `skills.test.ts`. |
| D9 Shared change with separate sessions | BA-40–BA-42; `schedule.ts`, `proposal.ts`, `implementation.ts`, `schedule.test.ts`, `proposal.test.ts`, `implementation.test.ts`, `board.test.ts`. |
| D10 Exploration reports on the issue | BA-43–BA-45; `publisher.ts`, `schedule.ts`, `publisher.test.ts`, `skills.test.ts`. |
| D11 Plan directly on proposal branch | BA-46–BA-48; `proposal.ts`, `proposal.test.ts`, `skills.test.ts`, workflows whole-spec tests. |
| D12 One linked plan-only proposal PR per change | BA-49–BA-52; `proposal.ts`, `proposal.test.ts`, `publisher.test.ts`. |
| D13 GitHub App for every automation write | BA-08–BA-11; `github.ts`, `github-app.test.ts`, `publisher.test.ts`, `proposal.test.ts`, `implementation.test.ts`, `monitor.test.ts`, `tests` token renewal. |
| D14 Owner approval bound to presented commit and live review | BA-53–BA-56; `monitor.ts`, `approval.ts`, `monitor.test.ts`, `github-app.test.ts`, `archive-chain-acceptance.test.ts`. |
| D15 `workflows` authenticates adoption from approved commit tree | BA-57–BA-61, WF-01–WF-08; `automation-receipt.ts`, `automation-receipt.test.ts`, `implementation.test.ts`, `archive-authorization.test.ts`. |
| D16 Reconcile all owner discussion through one monitor | BA-63–BA-69; `monitor.ts`, `monitor.test.ts`, `publisher.test.ts`, `issue-delivery.test.ts`. |
| D17 Deterministic issue publication under Host control | BA-70–BA-72; `publisher.ts`, `publisher.test.ts`, `proposal.test.ts`, `implementation.test.ts`, `monitor.test.ts`. |
| D18 Discovery jobs read-only | BA-73–BA-74; `discovery.test.ts`, `skills.test.ts`, `publisher.ts`. |
| D19 Preserve retrospective window and bundled publisher | BA-75–BA-79, SR-01–SR-03; `plugin-session-retro/src/host`, `plugin-session-retro/test`, `preflight.test.ts`, `schedule.test.ts`, `config.test.ts`. |
| D20 Select merged implementations from fetched target branch | BA-82–BA-84, BA-120–BA-126; `implementation.ts`, `implementation.test.ts`, `implementation-review.test.ts`, `release.test.ts`. |
| D21 Direct application without preliminary proposal PR | BA-85–BA-89; `implementation.ts`, `implementation.test.ts`, `implementation-review.test.ts`, `acceptance-concurrent.test.ts`. |
| D22 Shared claims and bounded lane concurrency | BA-90–BA-93; `claim.ts`, `claim.test.ts`, `implementation.ts`, `implementation.test.ts`, `implementation-review.test.ts`, `acceptance-concurrent.test.ts`. |
| D23 Lane review evidence bound to actual dispatch | BA-94–BA-100, WF-09–WF-20; `implementation.ts`, `implementation.test.ts`, `implementation-review.test.ts`, `review-status.test.ts`, `tasks.test.ts`, `review-snapshot.test.ts`, `review.test.ts`. |
| D24 One active implementation PR per change | BA-101–BA-104; `implementation.ts`, `implementation.test.ts`, `monitor.test.ts`, `acceptance-concurrent.test.ts`. |
| D25 Single archive-only successor under H1 approval | BA-105–BA-116; `monitor.ts`, `implementation.ts`, `monitor.test.ts`, `implementation.test.ts`, `archive-chain-acceptance.test.ts`, `automation-receipt.test.ts`. |
| D26 Restore active change on late feedback | BA-117–BA-119; `monitor.ts`, `implementation.ts`, `monitor.test.ts`, `implementation.test.ts`, `archive-chain-acceptance.test.ts`, `merge-authorization.test.ts`. |
| D27 Recompute batched release from merged artifacts | BA-120–BA-126; `implementation.ts`, `release.ts`, `implementation.test.ts`, `release.test.ts`, `release-gate.test.ts`, `release-e2e.test.ts`. |
| D28 One durable Host journal and read-only board | BA-127–BA-133; `state.ts`, `board.ts`, `state.test.ts`, `checkout.test.ts`, `claim.test.ts`, `board.test.ts`, `acceptance-concurrent.test.ts`. |
| D29 Reuse existing worktree cleanup policy | BA-80–BA-81; `plugin-worktrees` unchanged, `docs/backlog-automation.md`, `schedule.test.ts`, `config.ts` strict keys. |
| D30 GitHub first behind tracker boundary | BA-134–BA-135; `config.ts`, `preflight.test.ts`, `publisher.test.ts`, `proposal.test.ts`, `monitor.test.ts`, `board.test.ts`, `tools.test.ts`. |
| D31 Keep `add-autobatch` retired as history | BA-140–BA-141; archived directory and main-spec search, `skills.test.ts`, `docs/openspec-status.md`. |

## Delta spec conformance

The entries below enumerate every requirement and every scenario of the three delta specs. Status
`met` means the production path exists and the cited tests/checks confirm the requirement and its
scenario outcomes. Integration-state notes (for example, registry kinds added by other concurrent
active changes) are recorded in the evidence of the affected requirement and in "Discrepancies,
resolutions, and limits" at the end.


## Delta spec: `backlog-automation` (141 requirements, 349 scenarios)

### BA-01 Job registry — met

**Scenarios:**
- A new discovery job is a configuration entry
- An unknown kind is refused
- The registry requires one monitor entry

**Evidence:** `packages/plugin-backlog/src/host/config.ts` (`JOB_KINDS`, `DEFAULT_JOBS`, strict registry validation); `config.test.ts` (defaults, unknown kind, one-monitor rule); `schedule.test.ts` (`bootstrap and sync`, new job entry). Integration note: six kinds are accepted because active changes `add-dependency-update-automation` / `add-tokenomics-automation` modify this requirement; the four add-backlog-automation kinds remain supported and unknown kinds are refused.

### BA-02 Job registry configuration overrides — met

**Scenarios:**
- A partial configuration overrides the defaults
- A disabled job creates no task and removes its old task

**Evidence:** `config.ts` field-merge and default merge; `config.test.ts` (partial overrides preserve omitted defaults, unknown key refused); `schedule.test.ts` (disabled job removes task, cadence update in place); `release-acceptance.test.ts` (bootstrap/sync/disable).

### BA-03 Job registry default schedules — met

**Scenarios:**
- Omitted jobs use their default schedules

**Evidence:** `config.ts` `DEFAULT_JOBS` (proposal 03:30, exploratory 02:00, refactoring 02:30, retro 01:00 disabled, implementation 05:00 UTC, monitor every 30 minutes, discovery cap 3); `config.test.ts` defaults and monitor tests; active changes add further disabled defaults (release, dependency-update, tokenomics, performance-tuning) without altering the original ones.

### BA-04 Legacy job registry compatibility — met

**Scenarios:**
- Legacy change caps do not limit selection
- Issue participation does not expand the registry

**Evidence:** `config.ts` accepts legacy `cap`; `proposal.ts` and `implementation.ts` ignore change caps; `proposal.test.ts` (ignores legacy cap, proposes every eligible change); `implementation.test.ts` (splits shared packages/capabilities while ignoring legacy cap); `schedule.test.ts` (persistent issue tasks have separate ownership and add no registry entries).

### BA-05 Scheduled task creation — met

**Scenarios:**
- Installation schedules nothing
- Activation schedules nothing

**Evidence:** `index.ts` registers only; `tools.ts` `backlog_admin` bootstrap is explicit; `plugin.test.ts` (registration spawns nothing and creates/edits/lists no tasks); `schedule.test.ts` (installation creates no schedules; registry sync preserves issue tasks); `packages/setup/defaults.yml` + generated `cordis.patch.yml` keep `dsh-studio-backlog` disabled.

### BA-06 Registry task bootstrap and sync — met

**Scenarios:**
- Bootstrap creates the registry tasks
- A repeated bootstrap creates no duplicate
- A cadence edit takes effect after sync
- Disabling the monitor removes its task
- Registry sync preserves issue tasks

**Evidence:** `schedule.ts` `applyBacklogTasks` and marker ownership; `schedule.test.ts` (`bootstrap and sync`: one task per enabled job + one monitor, repeated bootstrap, cadence edit in place, removed job, monitor removal, checkout move, preserves issue tasks); `tools.test.ts` (bootstrap/sync from main checkout refuse before write, move tasks without writing main).

### BA-07 Automation prerequisite preflight — met

**Scenarios:**
- A missing prerequisite stops the run

**Evidence:** `preflight.ts` `runPreflight`; `preflight.test.ts` (accepts complete install, stops with one remedy for gh auth/secret/installation/labels/OpenSpec root/retro row/skills/tools/tracker); `tools.test.ts` (preflight leaves registry and schedules untouched on failure); `publisher.test.ts`/`proposal.test.ts` (unsupported tracker stops before token/GitHub).

### BA-08 GitHub App identity — met

**Scenarios:**
- The app authors the public records
- The owner approves with a standard review

**Evidence:** `github.ts` app JWT/installation token and API auth; `github-app.test.ts` (mints token, rejects owner fallback, app authorship, owner review distinct); `monitor.test.ts` (renews token at operation boundaries, app/foreign review ignored); `publisher.test.ts`/`proposal.test.ts`/`implementation.test.ts` author checks.

### BA-09 GitHub App credentials and permissions — met

**Scenarios:**
- The private key is outside the repository
- The token is minted per run
- A long-running operation renews its credentials

**Evidence:** `github.ts` `mintInstallationToken`, `readPrivateKey`, `fetchGithubApi`; `config.ts` app id/installation/secret key defaults; `github-app.test.ts` (secret read from profile, short-lived RS256 token, no token stored); `monitor.test.ts` (renews installation token at operation boundaries and immediately before mutating API writes); `publisher.test.ts` (no private data tracked/publication sanitizer).

### BA-10 Installed GitHub App identity resolution — met

**Scenarios:**
- GitHub reports the same app through different interfaces
- A bare slug lacks bot evidence
- A stable account identifier disagrees

**Evidence:** `github.ts` shared app identity comparison using stable account id, `<slug>[bot]`, and `app/<slug>`; `github-app.test.ts` (API/CLI formats, bare slug needs bot evidence, mismatched id refused); `monitor.test.ts` (recognises app in GitHub CLI format, refuses foreign authors); `publisher.test.ts` (CLI bot login with viewerDidAuthor); `release.test.ts` (resolves stored installed app identity).

### BA-11 Automation pull request ownership — met

**Scenarios:**
- A foreign pull request resembles an automation pull request

**Evidence:** `github.ts` + `monitor.ts` authorization check of app, repository, source repo, branch pair, target branch, change association; `monitor.test.ts` (`never automates a pull request by another author or from another repository`, `refuses automation ownership on id, repository, or target-branch mismatch`); `github-app.test.ts` (foreign/similarly named user/forks refused); `proposal.test.ts`/`implementation.test.ts` (foreign PR read-back refused).

### BA-12 Automation workspace — met

**Scenarios:**
- Bootstrap runs from the main checkout
- An existing automation checkout is reused
- Issue sessions share the automation checkout

**Evidence:** `tools.ts` `backlog_admin checkout`; `config.ts` checkout path default `<main>-automation`; `tools.test.ts` (bootstrap refuses main checkout/non-clone, moves tasks without writing main); `schedule.test.ts` (checkout move preserves tasks, issue sessions use automation checkout); `monitor.test.ts`/`implementation.test.ts` (bound checkout verified before mutation).

### BA-13 Automation workspace state boundaries — met

**Scenarios:**
- The implementation job sees the proposal's PASS and receipt
- The retrospective keeps the owner's state
- The main checkout stays clean

**Evidence:** `tools.ts`/`config.ts` bind Host tools to automation checkout; `state.ts` private `.dsh/backlog`; `release-e2e.test.ts` (`leaves owner checkout untouched`); `acceptance-concurrent.test.ts` and `scripts/manual/accept-backlog-round.mjs` hash the owner main tree before/after; `plugin-session-retro` tests read main checkout evidence and keep `.dsh/session-retro` progress while backlog state stays in automation checkout.

### BA-14 Automation checkout lock — met

**Scenarios:**
- The implementation waits for the shared checkout
- A branch switch waits for the lock
- A resumed issue session finds a different branch
- A lost lock stops publication

**Evidence:** `state.ts` `acquireCheckoutLock`/lease and `checkout.ts`; `checkout.test.ts` (claim, expiry, recovery, waiting branch switch); `tools.test.ts` (`backlog_lock` serializes proposal/implementation/monitor, refuses wrong revision, releases while owner waits); `proposal.test.ts`/`implementation.test.ts`/`monitor.test.ts` (refuse publication/action after lock loss or wrong checkout/head).

### BA-15 Checkout concurrency boundaries — met

**Scenarios:**
- Lane workers are independent
- Owner review does not block unrelated work

**Evidence:** `tools.test.ts` (`releases the checkout lock while the owner waits, so another run proceeds`); `implementation.test.ts` (each lane has independent worktree; `waits on two independent changes with separate review results while the checkout lock stays free`); `checkout.test.ts`; `state.test.ts`.

### BA-16 OpenSpec stage labels — met

**Scenarios:**
- The owner requests a stage

**Evidence:** `config.ts` `DEFAULT_LABELS` nine OpenSpec labels; `config.test.ts` (`defaults include the nine OpenSpec stage labels`); `proposal.ts`/`monitor.ts` owner label-event reconciliation; `proposal.test.ts` (`prefers the most advanced applicable request and ignores foreign label events`); `monitor.test.ts` (`reconciles owner stage requests against full label history and current labels`).

### BA-17 OpenSpec proposal readiness labels — met

**Scenarios:**
- A pull-request label describes its purpose

**Evidence:** `config.ts` label map; `proposal.ts`/`monitor.ts` pull-request stage label verification; `monitor.test.ts` (proposal/implementation protocol, readiness labels); `board.test.ts` (proposal review/next owner action); `skills.test.ts` (proposal/implementation skill contracts).

### BA-18 OpenSpec implementation stage labels — met

**Scenarios:**
- Another account applies a request label

**Evidence:** `config.ts` labels (`openspec-apply`, `openspec-change-applying`, `openspec-apply-done`); `monitor.ts`/`implementation.ts`; `monitor.test.ts` (owner apply request recorded, completion labels); `implementation.test.ts` (implementation PR label and Refs body); `github-app.test.ts` (foreign/other-account label events grant no authority).

### BA-19 OpenSpec stage request authority — met

**Scenarios:**
- A status label grants no authority

**Evidence:** `proposal.ts`/`monitor.ts` verify initiating label event actor against configured owner; `proposal.test.ts` (`prefers the most advanced applicable request and ignores foreign label events`, `lets an explicit authenticated propose request proceed...`); `implementation-review.test.ts` (`resolves the last apply-label change across all actors and rejects cancelled or foreign requests`); `monitor.test.ts` (status/comment labels grant no authority).

### BA-20 OpenSpec label transitions — met

**Scenarios:**
- A label replacement preserves unrelated labels
- A label replacement is interrupted
- The destination label cannot be confirmed

**Evidence:** `publisher.ts` stage report/label helpers (add/confirm destination before removing consumed, preserve unrelated labels); `publisher.test.ts` (`requires the destination label confirmed before removing the consumed label and resumes each interrupted replacement`, exploration report label replacement); `monitor.test.ts` (`resumes only the failed label transition on the next scan after a confirmed proposal merge`).

### BA-21 Stage entry and nightly coexistence — met

**Scenarios:**
- Exploration is the first requested stage
- Proposal starts without exploration
- Implementation starts without earlier stages

**Evidence:** `proposal.ts` selection for explicit `openspec-propose` and nightly approval; `implementation.ts` direct apply/merged plan eligibility; `schedule.ts` persistent issue dispatch; `proposal.test.ts` (`selects an owner openspec-propose request without exploration or approval`); `implementation.test.ts` (`starts direct openspec-apply without a merged proposal or prior receipt`); `skills.test.ts` (skill contracts).

### BA-22 Explicit request precedence and persisted state — met

**Scenarios:**
- An explicit request takes precedence over nightly selection
- Completed exploration preserves the owner's pause
- A merged label-driven proposal waits for application

**Evidence:** `proposal.ts` issue wait/participation checks; `implementation.ts` deferred label-driven check; `state.ts` issue binding stage history/participation; `proposal.test.ts` (`keeps a label-driven issue waiting after completed exploration out of the nightly selection and prepare`, `lets an explicit authenticated propose request proceed...`); `implementation.test.ts` (`defers label-driven issues awaiting apply while keeping a nightly-only plan eligible`).

### BA-23 Multiple requests and replay reconciliation — met

**Scenarios:**
- Multiple requests exist on one issue
- A new request differs from a replay

**Evidence:** `proposal.ts` stage precedence and event identity; `schedule.ts` durable delivery/stage records; `proposal.test.ts` (`prefers the most advanced applicable request and ignores foreign label events`); `schedule.test.ts` (replay versus new request, serialization); `monitor.test.ts` (label history reconciliation, edited remarks).

### BA-24 Shared ownership across selectors — met

**Scenarios:**
- Nightly work continues independently

**Evidence:** `proposal.ts`/`implementation.ts` shared selection and journal ownership; `claim.ts`; `state.ts`; `proposal.test.ts` (`publishes multiple independent changes of one run despite a legacy cap`); `implementation.test.ts` (`waits on two independent changes with separate review results while the checkout lock stays free`); `acceptance-concurrent.test.ts` (concurrent monitor and nightly ticks on one fixture); `claim.test.ts`.

### BA-25 Persistent issue sessions — met

**Scenarios:**
- A session cannot belong to two issues

**Evidence:** `state.ts` `reserveIssueBinding`/`bindIssueTask`/`recordIssueSession` uniqueness; `schedule.ts` persistent `new_once` task creation; `schedule.test.ts` (`reserves the issue before creating one persistent new_once task`, `serializes deliveries per issue and runs independent issues in parallel`); `issue-delivery.test.ts`; `state.test.ts`.

### BA-26 Issue session reservation and first delivery — met

**Scenarios:**
- The first request creates one persistent session
- An issue enters at a later stage
- Concurrent selectors encounter the same issue

**Evidence:** `state.ts` reservation/binding/session; `issue-delivery.ts` first-delivery session establishment; `schedule.test.ts` (`reserves the issue before creating one persistent new_once task`, `records the first delivery session before accepting further work`, `serializes concurrent selectors and reconciles an interrupted session creation before binding persistence`); `issue-delivery.test.ts` (`serializes two overlapping first deliveries into one established session`).

### BA-27 Issue session delivery routing — met

**Scenarios:**
- All stages reuse the original session

**Evidence:** `issue-delivery.ts` `deliverIssueWork` stable request identity and stage/event; `schedule.ts` prompt delivery to bound session; `schedule.test.ts` (all stage tasks target the bound issue session); `monitor.test.ts` (`routes owner remarks to the original issue session...`); `issue-delivery.test.ts`.

### BA-28 Issue delivery serialization and retry — met

**Scenarios:**
- Independent issues run in parallel
- One issue has several pending deliveries
- The first delivery is interrupted

**Evidence:** `issue-delivery.ts` per-issue dispatch lock/queue and retry reconciliation; `schedule.ts`; `issue-delivery.test.ts` (expired delivery reconciliation, overlapping first deliveries, active dispatch lease); `schedule.test.ts` (`serializes deliveries per issue and runs independent issues in parallel`, interrupted creation recovery); `state.test.ts`.

### BA-29 Registry and worker execution contexts — met

**Scenarios:**
- A registry task starts a fresh session

**Evidence:** `schedule.ts` registry task prompts (`target: new`) and issue task prompts (`target: new_once`); `implementation.ts` lane worker prompts/tags; `schedule.test.ts` (`names the main checkout only on the retro job prompt`, `reserves the issue before creating one persistent new_once task`); `implementation.test.ts` (`creates one worktree per lane with one tagged worker...`); `monitor.test.ts` routes discussion only to issue sessions.

### BA-30 Unavailable issue sessions and retained bindings — met

**Scenarios:**
- A bound session is unavailable
- A completed issue is reopened

**Evidence:** `schedule.ts`/`issue-delivery.ts` bound-session verification and refusal; `board.ts` recovery rows; `schedule.test.ts` (`suspends a missing or inconsistent bound session without replacement`, `suspends the issue when its bound task reports a different session id`, `reopening a completed issue reuses its original session`); `board.test.ts` (missing session/board recovery); `issue-delivery.test.ts`.

### BA-31 Public issue session marker — met

**Scenarios:**
- The Host publishes a routing marker
- The owner edits the description before publication

**Evidence:** `publisher.ts` `writeIssueSessionMarker`; `monitor.ts` calls it after confirmed delivery; `publisher.test.ts` (`writes the bounded Host sessionId marker preserving owner text and unrelated markers`); `monitor.test.ts` (`writes the Host-generated sessionId marker on the issue after confirming a stage delivery`); `schedule.test.ts` marker validation.

### BA-32 Session identifier publication boundary — met

**Scenarios:**
- An ordinary publication contains a session identifier
- A discovery job attempts an issue-body edit

**Evidence:** `publisher.ts` sanitizer and reserved routing-marker exception; `publisher.test.ts` (`still refuses session identifiers, transcripts, private paths and credentials in ordinary publications`, `rejects private content by rule before any GitHub call`); `proposal.test.ts` body checks; `implementation.test.ts` body checks; `plugin-session-retro` sanitizer tests.

### BA-33 Local binding authority over public markers — met

**Scenarios:**
- A valid marker agrees with local state
- A marker is copied from another issue
- A marker lacks local ownership evidence
- A marker update is interrupted

**Evidence:** `state.ts` + `schedule.ts` bindings authoritative and marker consistency check; `schedule.test.ts` (`rejects a copied, malformed or unverifiable sessionId marker`); `monitor.test.ts` (`rejects a copied sessionId marker without prompting or replacing the original binding`); `publisher.test.ts` (`prefers the confirmed stored issue and never a copied marker`, `ignores a copied marker from another author without a stored record`, `clears the pending note only after...`).

### BA-34 Polling and state reconciliation — met

**Scenarios:**
- The monitor discovers owner requests
- The polling interval changes

**Evidence:** `config.ts` default monitor every 30 minutes; `schedule.ts` one monitor registry task; `monitor.ts` single polling entry point; `config.test.ts` monitor defaults and cadence; `schedule.test.ts` monitor task sync; `monitor.test.ts` (`scans every open automation pull request and reports the decision`, owner label discovery on later pages); `scripts/manual/accept-backlog-round.mjs` (no external service).

### BA-35 Run reconciliation before action — met

**Scenarios:**
- A merge occurred between polls
- A pull request closed without merging
- A nightly job encounters pending work

**Evidence:** `monitor.ts` scan/reconcile open PRs, pending transitions, checks, reviews, comments; `implementation.ts`/`proposal.ts` reconcile pending publications/tracked work; `monitor.test.ts` (`reconciles tracked merged and closed pull requests, resuming partial label transitions`, `leaves readiness labels pending after a failed merge or unconfirmed merged plan on the target`, `reconciles owner stage requests...`); `proposal.test.ts` (publication intent recovery); `implementation.test.ts` (uncertain push/publication recovery).

### BA-36 Complete GitHub result inventory — met

**Scenarios:**
- A later page contains eligible work
- An inventory is incomplete

**Evidence:** `monitor.ts`/`github.ts` paginated list helpers and fail-closed on incomplete reads; `monitor.test.ts` (`requests open pull requests beyond the first hundred from GitHub`, `discovers an owner stage request from issue events on a later page and stops on incomplete evidence`, `reads every check page and refuses the merge for a failure on page two`, `reads every review page...`); `implementation-review.test.ts` (`excludes an open implementation PR found beyond the legacy 100-entry page`, `fails closed when the open pull-request inventory is incomplete`, `selects more than a hundred active changes without a file or change cap`); `proposal.test.ts` (pull-request list bound).

### BA-37 Approved-only change selection — met

**Scenarios:**
- An approved issue becomes a candidate
- An unapproved issue waits
- An active change owns the issue
- A live proposal is skipped
- An implementation already owns the issue
- An archived unreleased change owns the issue

**Evidence:** `proposal.ts` selection (approval label, active/archived changes, live PRs, pending publications, explicit waits); `proposal.test.ts` (`selects approved issues and reports every exclusion with its reason`, `ignores open proposals authored by a foreign account and keeps app-authored ones as live owners`, `selects a reopened issue whose archived change was already released`, `ignores the legacy registry cap and reads the target from the remote`); `schedule.test.ts`/`skills.test.ts`; `config.ts` default labels.

### BA-38 Nightly triage and eligibility recheck — met

**Scenarios:**
- A duplicate or already-fixed issue is identified
- Eligibility changes before publication
- Every eligible cluster is considered
- The automation never approves an issue

**Evidence:** `proposal.ts` selection recheck and triage guidance in `assets/backlog-proposal/SKILL.md`; `proposal.test.ts` (`rechecks a saved label-driven wait before pushing or opening the pull request`, `refuses to prepare when an active change appeared on the target branch after select`, `refuses to publish when another branch already has an open proposal for the issue`, `keeps proposing every eligible change beyond the legacy cap`); `publisher.test.ts` (`refuses a comma-joined label and never sends the approval label`, `restores a required label on update without editing the body`); `skills.test.ts`.

### BA-39 Explicit proposal selection authority — met

**Scenarios:**
- An explicit proposal request needs no nightly approval label

**Evidence:** `proposal.ts` explicit `openspec-propose` selection; `proposal.test.ts` (`selects an owner openspec-propose request without exploration or approval`, `lets an explicit authenticated propose request proceed even for a label-driven issue`); `skills.test.ts`.

### BA-40 Shared changes and separate issue conversations — met

**Scenarios:**
- Related issues share one change
- Independent issues retain independent changes
- A shared change preserves the session bijection
- Shared status is recorded per issue

**Evidence:** `schedule.ts` grouping/coordinator and separate bindings; `proposal.ts` shared plan creation and PR; `implementation.ts` shared implementation; `state.ts`; `schedule.test.ts` (`groups compatible issues into one change with one coordinator session and separate bindings`); `proposal.test.ts` (`records the shared change and one coordinating issue session for a multi-issue proposal`); `implementation.test.ts` (`publishes one pull request for grouped issues with exact Refs and the change-applying label`); `board.test.ts` (shared row visibility).

### BA-41 Shared change coordinator and remark routing — met

**Scenarios:**
- A shared change resumes after interruption
- A shared pull request receives a remark

**Evidence:** `schedule.ts` `assignSharedChange`/`deliverSharedDecision`; `monitor.ts` remark routing to coordinator and outcome delivery; `schedule.test.ts` (`groups compatible issues...`, `delivers shared decisions to every affected issue session and keeps the coordinator across restart`, `delivers a shared outcome only to the other sessions...`); `monitor.test.ts` (`routes a shared-change remark to one responsible coordinator session while keeping separate bindings`, `delivers a confirmed shared-change reply outcome to the other participating session`).

### BA-42 Shared scope and owner authorization — met

**Scenarios:**
- A covered issue remains deferred

**Evidence:** `implementation.ts` selection requires the complete covered issue set and defers when any covered label-driven issue lacks apply authorization; `proposal.ts` scope capture; `schedule.ts` bindings; `proposal.test.ts` (`records the shared change...`); `implementation.test.ts` (`defers label-driven issues awaiting apply...`, `publishes one pull request for grouped issues...`); `implementation-review.test.ts` (`defers a label-driven issue whose completed apply belongs to another change`); `board.test.ts` shared rows.

### BA-43 Issue exploration — met

**Scenarios:**
- An exploration request starts preliminary analysis

**Evidence:** `schedule.ts`/`issue-delivery.ts` exploration delivery with issue URL and bind; `assets/backlog/SKILL.md` exploration contract; `publisher.test.ts` (`publishes exploration only through the bound issue session tool action`); `schedule.test.ts` (exploration request delivery); `skills.test.ts`.

### BA-44 Exploration report publication — met

**Scenarios:**
- Exploration publishes its report on the issue

**Evidence:** `publisher.ts` exploration report comment with owner mention, markers, sanitizer; `publisher.test.ts` (`publishes one sanitized exploration report mentioning the owner with a report marker`); `monitor.ts` completion; `skills.test.ts`.

### BA-45 Exploration publication confirmation and recovery — met

**Scenarios:**
- Confirmed publication completes exploration
- An uncertain report publication is retried safely
- A failed report leaves exploration pending
- Exploration creates no implementation

**Evidence:** `publisher.ts` report marker/intent/read-back; `monitor.ts`/`schedule.ts` completion transition; `publisher.test.ts` (`does not duplicate an exploration report after an uncertain write`, `publishes an exploration report and then replaces its request label without a proposal or discovery charge`); `monitor.test.ts` (confirmed reply/marker handling); `schedule.test.ts` (exploration pending/recovery).

### BA-46 Proposal preparation — met

**Scenarios:**
- Proposal reads the exploration report
- Proposal reads every discussion page
- A shared proposal reads every covered issue

**Evidence:** `proposal.ts` issue URL delivery, complete discussion paging including exploration report, shared issue context; `proposal.test.ts` (`reads every discussion page including the exploration report`, `records the shared change...`); `skills.test.ts`; `plugin-backlog/test/publisher.test.ts` discussion paging.

### BA-47 Unattended proposal artifacts — met

**Scenarios:**
- The unattended proposal creates complete artifacts
- The proposal identifies every resolved issue
- A mismatched issue set blocks publication

**Evidence:** `proposal.ts` direct artifact creation on `automation/change/<name>` with dated `.openspec.yaml`, complete plan and `Fixes #` lines; `proposal.test.ts` (`creates the proposal branch and the plan created date under the checkout lock`, `refuses a proposal whose Fixes lines do not match the resolved issues`, `refuses duplicate Fixes lines that would hide a missing issue`, `refuses a name that already exists on the target branch before switching`); `skills.test.ts`.

### BA-48 Proposal validation and review — met

**Scenarios:**
- Strict validation fails
- A stale review cannot authorize publication

**Evidence:** `proposal.ts` runs `openspec validate --strict` and requires current whole-spec PASS; `proposal.test.ts` (`validates through the platform invocation, gates on the PASS, and pushes over the app HTTPS URL`, `opens nothing when the whole-spec review is missing, stale, or not a PASS`, `opens nothing when openspec validate fails`, `refuses to prepare a change outside a recorded selection`); `workflows` whole-spec evidence tests.

### BA-49 One change pull request per change — met

**Scenarios:**
- Two clusters produce two pull requests
- Several issues share one proposal pull request
- The proposal pull request is labeled

**Evidence:** `proposal.ts` one app-authored plan-only PR per change on `automation/change/<name>`; `proposal.test.ts` (`publishes multiple independent changes of one run despite a legacy cap`, `prepares and opens a second independent change of the same run`, `refuses an uncommitted plan, a foreign path, an archive, and a second pull request`, `replaces openspec-propose with openspec-propose-done after the proposal pull request is confirmed`); `publisher` label checks.

### BA-50 Proposal pull request content — met

**Scenarios:**
- The pull request carries only the plan
- The pull request body does not close issues
- The plan carries its creation date
- A failed review opens nothing
- An unresolved question is addressed to the owner
- No question remains

**Evidence:** `proposal.ts` plan-only diff and Refs-only body; `proposal.test.ts` (`refuses a source file inside the change directory`, `refuses every GitHub closing keyword in the extra body`, `refuses a plan-only branch whose diff hides an archive deletion in a rename`, `refuses extra body text that ties an unselected issue to the pull request`, `refuses uncommitted plan, foreign path, archive...`); `skills.test.ts` (owner questions without invented questions).

### BA-51 Proposal pull request verification and completion — met

**Scenarios:**
- A missing issue backlink is repaired
- An interrupted proposal publication resumes

**Evidence:** `proposal.ts` confirms app author, repo, branch pair, head, label, refs and associations; repairs backlinks and records PR; `proposal.test.ts` (`repairs a missing issue backlink before recording propose-done`, `repairs a wholly missing issue backlink inside the open flow before completion`, `Refs #72 does not satisfy the Refs #7 read-back`, `journals the publication intent before the read-back and recovers the pull request on retry`, `replaces openspec-propose with openspec-propose-done...`); `monitor.test.ts`.

### BA-52 Proposal completion boundary — met

**Scenarios:**
- Verified publication completes the proposal stage

**Evidence:** `proposal.ts` completion records PR URL and swaps label only; waits for owner; `proposal.test.ts` (`replaces openspec-propose with openspec-propose-done after the proposal pull request is confirmed`); `proposal.test.ts` selection/review tests show no approval/merge at publication; `skills.test.ts`; `board.test.ts` (proposal review next action).

### BA-53 Owner approval review — met

**Scenarios:**
- The owner approves
- A review is encountered again

**Evidence:** `monitor.ts` presentation comment/time/head, approval record with review id/account/commit/time; `monitor.test.ts` (`presents the head and records the comment id`, `records the owner approval and lets the Host sign the receipt`, `records the review commit, never a later head...`); `github-app.test.ts` (owner approval distinct from app).

### BA-54 Qualifying owner approval — met

**Scenarios:**
- The app's own review is ignored
- A foreign review is ignored
- An approval comment grants no authority
- A changes-requested review is a remark
- An approval before presentation is ignored
- A review of another commit is ignored

**Evidence:** `monitor.ts`/`approval.ts`/`github.ts` filter owner APPROVED review on presented head after presentation; `monitor.test.ts` (`accepts only the owner approval on the presented head after the presentation`, `treats a changes-requested review and an owner comment as a remark`, `ignores an approval before the presentation and a new head invalidates the old one`, `does not fall back to an older approval or accept equal-time or superseded approvals`); `github-app.test.ts` (`never counts the app review or a foreign review as the owner approval`); `monitor.test.ts` (`never automates a pull request by another author...`).

### BA-55 Live approval history and revocation — met

**Scenarios:**
- A later review page revokes approval
- A dismissed review cannot fall back to an earlier approval
- Approval evidence becomes unavailable

**Evidence:** `monitor.ts` full review/discussion re-read, dismissal/superseding/changes-requested/unavailable handling; `monitor.test.ts` (`reads every review page and unarchives for the owner CHANGES_REQUESTED on page two`, `does not fall back to an older approval or accept equal-time or superseded approvals`, `refuses a merge under a later owner remark or a dismissed approval`, `refuses a merge when the standing H1 approval is dismissed while the base is fetched`, `refuses completion labels...`); `implementation.test.ts` (archive stages after dismissed review).

### BA-56 Revised head requires fresh approval — met

**Scenarios:**
- A new implementation or proposal head invalidates approval

**Evidence:** `monitor.ts` new-head presentation rules and archive-only exception; `monitor.test.ts` (`ignores an approval before the presentation and a new head invalidates the old one`, `records the review commit, never a later head, and refuses the H1 approval for H2`, `never presents or separately approves the archive-only head`); `archive-chain-acceptance.test.ts` (H4 fresh approval after unarchive).

### BA-57 Approval receipts and plan identity — met

**Scenarios:**
- The first issuance needs no saved receipt
- The working copy differs from the approved commit

**Evidence:** `packages/plugin-workflows/src/host/automation-receipt.ts` computes plan digest from approved commit tree and requires live owner approval, strict validation, whole-spec PASS, green checks; `packages/plugin-workflows/test/automation-receipt.test.ts` (signs at approved tree, first issuance, revises plan B only at own tree/digest, refuses working-copy mismatch, red/running checks, revoked approval); `implementation.test.ts` (H1 receipt through Host).

### BA-58 Receipt signing scope and plan binding — met

**Scenarios:**
- A direct implementation receives adoption evidence
- A revised plan requires its own receipt

**Evidence:** `automation-receipt.ts` supports proposal and implementation heads (direct/revised plan), binds workspace/change/digest; `automation-receipt.test.ts` (`issues the first H1 adoption for a revised plan B only at its own tree and PASS digest`, `signs the standard adoption receipt for the owner review at the approved tree`); `implementation.test.ts` (`obtains and records H1 adoption through the workflows Host for a direct or revised plan`, `issues the direct-plan H1 receipt in the change worktree...`); `implementation-review.test.ts` (`carries a direct authorization...`).

### BA-59 Read-only receipt verification boundary — met

**Scenarios:**
- A bad signature cannot authorize work
- Verification is read-only

**Evidence:** `automation-receipt.ts` read-only verify; `workflows` index wiring; `automation-receipt.test.ts` (`authorizes a valid receipt at the commit tree and writes nothing`, `refuses a bad signature with a matching digest and writes nothing`, `refuses a receipt whose plan is not on the commit tree or the current PASS`, `refuses verification when no commit is supplied`); `implementation.ts` selection refuses failed verify; `proposal.test.ts`/`implementation.test.ts` selection tests.

### BA-60 Proposal approval and merge — met

**Scenarios:**
- The presented revision is approved
- A later head invalidates the approval
- A red check blocks the merge
- Approval is revoked after receipt issuance

**Evidence:** `monitor.ts` proposal merge path (presented head, plan, live approval, strict/PASS/checks, receipt, head recheck); `monitor.test.ts` (`signs once, then merges a proposal only with the approved head and green checks`, `merges a proposal only after the presented head approval and green checks`, `does not merge a proposal whose receipt was replaced after the approval`, `reads every check page...`, `refuses a merge under a later owner remark or a dismissed approval`); `proposal.test.ts`; `board.test.ts`.

### BA-61 Proposal merge confirmation and readiness — met

**Scenarios:**
- A proposal merge is confirmed
- A receipt exists after a failed merge
- A readiness update is interrupted

**Evidence:** `monitor.ts` merge expected head, confirms merge and adopted plan on fetched target, applies `openspec-apply-ready` per issue; `monitor.test.ts` (`leaves readiness labels pending after a failed merge or unconfirmed merged plan on the target`, `resumes only the failed label transition on the next scan after a confirmed proposal merge`, `keeps proposal readiness pending until the plan and receipt verify on fetched main, then resumes`, `refuses completion labels for a tracked merge...`); `proposal.test.ts`; `publisher.test.ts` label transitions.

### BA-62 Proposal implementation readiness wait — met

**Scenarios:**
- A label-driven proposal waits for the owner
- A nightly proposal remains eligible

**Evidence:** `implementation.ts` label-driven wait on `openspec-apply`; `monitor.ts` records apply request; `implementation.test.ts` (`defers label-driven issues awaiting apply while keeping a nightly-only plan eligible`, `selects a label-driven issue once its bound owner apply request names the change`); `monitor.test.ts` (`records an owner apply request with the bound change...`); `board.test.ts` (`names proposal review...`, next owner action); `skills.test.ts`.

### BA-63 Owner discussion in the original issue session — met

**Scenarios:**
- A proposal comment returns to the exploration session
- Several comments share a timestamp

**Evidence:** `monitor.ts` discussion paging and event identity routing to bound session; `issue-delivery.ts`; `monitor.test.ts` (`routes owner remarks to the original issue session and records the confirmed thread reply binding`, `routes two owner comments with equal timestamps by event identity`, `routes a shared-change remark...`); `schedule.test.ts` (same session reuse); `issue-delivery.test.ts`.

### BA-64 Contextual replies to owner remarks — met

**Scenarios:**
- Inline feedback receives a threaded reply
- A submitted review contains feedback
- A question requires no branch change
- A reply is published before a restart

**Evidence:** `monitor.ts` + `publisher.ts` reply confirmation in thread/PR discussion; `monitor.test.ts` (`routes owner remarks to the original issue session and records the confirmed thread reply binding`, `processes an edited owner remark as a new revision and confirms its reply before completion`, `identifies every inline review comment by its own id and confirms only its own thread`, `delivers a confirmed shared-change reply outcome...`); `publisher.test.ts` (`keeps a lost-reply comment pending...`); `skills.test.ts`.

### BA-65 Remark revisions, identity, and precedence — met

**Scenarios:**
- An owner edits a processed remark
- The app's own message is observed
- Feedback accompanies an approval

**Evidence:** `monitor.ts` event identity/revision and author filter; `monitor.test.ts` (`processes an edited owner remark as a new revision and confirms its reply before completion`, `routes two owner comments with equal timestamps by event identity`, `never lets approval or archive hide an unconfirmed owner remark`, `refuses a merge under a later owner remark or a dismissed approval`, `cancels the H2 merge for a substantive COMMENTED owner review or an inline comment`); `github-app.test.ts`.

### BA-66 No new conversation for pull-request feedback — met

**Scenarios:**
- An implementation remark returns to the proposal session

**Evidence:** `monitor.ts` delivers PR feedback to original bound issue session; never creates replacement; `monitor.test.ts` (`routes owner remarks to the original issue session...`, `routes a shared-change remark to one responsible coordinator session...`); `implementation.test.ts` (`delivers the published implementation pull request into a bound persistent issue session`); `schedule.test.ts` (reuse of original binding).

### BA-67 Automation monitor and escalation — met

**Scenarios:**
- A remark updates the branch

**Evidence:** `monitor.ts` scan/decide/execute for open automation PRs, conflicts, checks, remarks; `monitor.test.ts` (`scans every open automation pull request and reports the decision`, `scans the app pull request in the GitHub CLI login format and refuses a foreign author`, `updates a conflicting branch with a base merge and never a force-push`, `re-presents a green new implementation head before its first receipt exists`, `keeps the archive commit immutable through a base merge...`, `defers remarks and publishes a completed conflict resolution...`); `implementation.ts` revision path; `archive-chain-acceptance.test.ts`.

### BA-68 Conflict resolution without force-push — met

**Scenarios:**
- A conflict is resolved without force
- A base merge changes an approved implementation

**Evidence:** `monitor.ts` + `workflows` `merge-authorization.ts` managed base update; `monitor.test.ts` (`updates a conflicting branch with a base merge and never a force-push`, `persists a conflict obligation without pushing and resumes an ordinary push after resolution`, `pushes a completed local resolution after a no-op base update and keeps the obligation`, `handles a conflict before waiting for checks...`); `merge-authorization.test.ts` (managed base update, archive transition, conflict recording); `archive-chain-acceptance.test.ts` (base update then archive).

### BA-69 Stall and repeated failure escalation — met

**Scenarios:**
- A stall escalates once
- Repeated failures escalate
- A persistent incident is polled again

**Evidence:** `monitor.ts` incident identity/attempt tracking and one escalation per incident; `monitor.test.ts` (`counts distinct failed CI attempts not repeated polls or multiple check jobs`, `counts reruns of one workflow independently, resets on recovery, and escalates a later incident once`, `escalates a stall or a repeated failure once`, `escalates once and posts no second comment`, `escalates a new conflict after a check-failure notice...`); `skills.test.ts` (one escalation guidance).

### BA-70 Issue publication and deduplication — met

**Scenarios:**
- A new finding creates one issue
- A repeat updates the canonical issue
- A closed recurrence reopens
- A replay creates no second occurrence

**Evidence:** `publisher.ts` app-authored issue create/update, hidden fingerprint marker, canonical read-back, occurrence dedup, reopen; `publisher.test.ts` (`creates one app-authored issue with the configured labels and a hidden fingerprint`, `adds one comment on a repeat and never a second issue`, `reopens a closed recurrence with one comment`, `sends no second comment on a replay of the same occurrence`, `pages the labelled list to a marker beyond the first page`, `reconciles a lost create response...`); `discovery.test.ts`.

### BA-71 Publication caps and content boundaries — met

**Scenarios:**
- A canonical issue description is preserved
- Private content blocks publication

**Evidence:** `publisher.ts` deterministic per-job cap, sanitizer, no body edit/owner labels/deletion; `publisher.test.ts` (`keeps the per-job cap and sends no second create`, `never exceeds the registry cap through the public tool`, `keys the cap by the Host session run...`, `refuses a comma-joined label and never sends the approval label`, `rejects private content by rule before any GitHub call`, `restores a required label on update without editing the body`, `refuses a draft that carries the reserved publisher marker`); `discovery.test.ts` (cap); `plugin-session-retro/publisher.test.ts` (sanitizer).

### BA-72 Publication intent and confirmation — met

**Scenarios:**
- A publication result is uncertain
- A command succeeds without the expected resource

**Evidence:** `publisher.ts` intent before write, read-back confirmation, reconciliation; `publisher.test.ts` (`journals an update intent before its first write and settles it on the next event`, `does not confirm an occurrence from a foreign comment quoting its marker`, `does not confirm an occurrence from a comment without an author`, `reconciles an unfinished create and counts it once`, `clears a pending note only after a complete unlabelled marker search proves absence`); `proposal.test.ts`/`implementation.test.ts` publication intent recovery; `monitor.test.ts` reply confirmation.

### BA-73 Discovery jobs — met

**Scenarios:**
- A bug becomes an issue
- A refactoring candidate becomes an issue

**Evidence:** `discovery.test.ts` (`files exploratory findings with the configured label and priority, capped per run`, `files refactoring candidates with the refactoring label and no working-tree write`, `publishes no issue beyond the registry cap even for distinct findings`); `skills.test.ts` (exploratory/refactoring contracts); `publisher.ts` sanitizer/dedup; `config.ts` defaults.

### BA-74 Discovery safety and timeboxes — met

**Scenarios:**
- Discovery writes no code
- The issue cap applies
- Issue-specific exploration has a separate purpose

**Evidence:** `discovery.test.ts` (read-only, bounded, P0-P3, timebox, evidence, cap, no working-tree write); `packages/plugin-backlog/assets/backlog-exploratory/SKILL.md` + `backlog-refactoring/SKILL.md`; `skills.test.ts` (`rejects obsolete change quotas and two-approval archive instructions`, exploratory/refactoring contracts); `publisher.test.ts` (cap/content boundaries).

### BA-75 Retrospective job schedule — met

**Scenarios:**
- A daily window runs
- The first run covers retained history
- A failed window is retried

**Evidence:** `config.ts` default retro job (01:00 UTC, disabled, cap 3); `schedule.ts` configured cadence task; `packages/plugin-session-retro` evidence/publisher tests (`freezes the window and reuses the same pending window on a retry`, `resumes a completed window from the saved cutoff and a pending retry from its window`, evidence `covers retained history on a first run...`); `plugin-backlog/test/skills.test.ts` (retro skill); `plugin-backlog/test/config.test.ts`.

### BA-76 Retrospective state and closure boundary — met

**Scenarios:**
- The owner's sessions are included
- A recurrence updates the canonical issue
- The job creates no change

**Evidence:** `packages/plugin-session-retro/src/host/publisher.ts`/evidence reads main checkout sessions and stores `.dsh/session-retro` progress; `plugin-session-retro/test/publisher.test.ts` (`reads the owner sessions through the main checkout root`, `records a recurrence, raises priority, and reopens a closed issue once per window`, `publishes a plan through the root argument and writes no tracked file`, `runs the bundled preflight in a foreign checkout with no copied script`); `plugin-backlog/test/skills.test.ts` (retro no-change contract); `config.ts` backlog/retro state split.

### BA-77 Retrospective release-closeout exclusion — met

**Scenarios:**
- An implemented issue awaits release closeout
- A released issue returns to quiet accounting

**Evidence:** `packages/plugin-session-retro/src/host/publisher.ts` pending-release detection from configured completion label or confirmed backlog merge; `plugin-session-retro/test/publisher.test.ts` (`keeps an implemented issue awaiting release open through four quiet windows while an ordinary retro issue closes`, `honors the configured completion label and ignores the default literal alone`, `keeps an issue awaiting release after a confirmed merge whose label update was interrupted`, `closes a released issue after a recurrence reopens it and four new quiet windows pass`, `keeps an issue with a closeout marker excluded when timeline history is unavailable`, `keeps an issue excluded after its marker was posted but the completed close failed`); `plugin-backlog` release closeout tests.

### BA-78 Retrospective migration — met

**Scenarios:**
- The old weekly task is disabled
- A completed window resumes
- A pending window resumes

**Evidence:** `schedule.ts` retro task gating against old weekly task; `plugin-backlog/test/schedule.test.ts` (`withholds the daily retro task while the old weekly task is active`, `withholds retro on bootstrap and sync for explicit old weekly invocations`, `recognizes a seven-day daily interval as the old weekly task`, `creates the daily retro task after the old weekly task is disabled`, `stops an already-created daily retro task when the old weekly task returns`); `plugin-session-retro/test/publisher.test.ts` (`resumes a completed window from the saved cutoff and a pending retry from its window`); `docs/backlog-automation.md` migration guidance; `skills.test.ts`.

### BA-79 Retrospective publisher — met

**Scenarios:**
- The publisher ships with the bundle
- The target repository is the checkout
- The retrospective row is disabled
- A required retrospective tool is missing

**Evidence:** `packages/plugin-session-retro` bundled `session_retro_publish` tool/preflight; `plugin-session-retro/test/publisher.test.ts` (`runs the bundled preflight in a foreign checkout with no copied script`, `ships the bundled publisher entry the acceptance harness runs`, target repo from `gh repo view`, cap tests); `plugin-backlog/test/preflight.test.ts` (`stops when an enabled retro job lacks the session-retro row`, `stops when the enabled retro job holds only the evidence tool`, `stops when the retro skill is missing from the Host registry`, `accepts an enabled retro job with both tools and the skill`); `plugin-backlog/test/config.test.ts`; `docs/plugins.md`/`docs/backlog-automation.md`.

### BA-80 Worktree cleanup reuse — met

**Scenarios:**
- No cleanup task is created
- The existing sweep keeps running

**Evidence:** `packages/plugin-worktrees/src` unchanged (no backlog cleanup code); `docs/backlog-automation.md` worktree cleanup section documents reuse and defaults; `schedule.test.ts` (`creates one task per enabled job and exactly one monitor task` — no cleanup task); `config.ts` has no worktree-cleanup job/options; `plugin.test.ts` registered Host tools exclude cleanup; `packages/plugin-worktrees` existing Host timer tests.

### BA-81 Worktree cleanup safeguards — met

**Scenarios:**
- An active lane is protected
- The owner selects the existing all policy
- No force removal is introduced
- The automation clone survives the sweep

**Evidence:** Existing `packages/plugin-worktrees` implementation and tests (safe removal, dirty/unmerged/idle/live-agent checks, `autoRemove: managed|all`, no force-removal path); docs/backlog-automation.md; `config.ts` rejects unknown registry keys (cannot enable force removal); `plugin-backlog` creates no cleanup task or removal path (`schedule.test.ts` bootstrap task list; code inspection of `packages/plugin-backlog/src`).

### BA-82 Implementation job eligibility — met

**Scenarios:**
- A complete plan becomes a candidate
- A receipt without a merge is not selected
- A receipt for another plan is skipped
- A stale local branch does not determine eligibility
- A plan has no unchecked work

**Evidence:** `implementation.ts` selection from fetched remote target SHA tree: complete artifacts, unchecked tasks, strict validation, verified receipt, open PR/pending/claim exclusions, participation; `implementation.test.ts` (`selects from the fetched remote tree and reports every skip`, `selects from a target tree whose archive holds more files than the active bound`, `refuses a dispatch whose target moved...`, `defers label-driven issues awaiting apply...`, `selects a label-driven issue once its bound owner apply request names the change`); `implementation-review.test.ts` (`keeps the confirmed selection through select, plan, claim, and dispatch`, `blocks select and plan while an implementation publication is unsettled`, `excludes an open implementation PR found beyond the legacy 100-entry page`, `selects more than a hundred active changes without a file or change cap`); `claim.test.ts`.

### BA-83 Implementation dispatch ownership and entry — met

**Scenarios:**
- An explicit application starts without waiting for the nightly job
- A label-driven change is deferred
- An open implementation pull request blocks selection
- A second implementation tick starts no worker
- A pending publication blocks a competing dispatch
- An expired claim is reconciled

**Evidence:** `implementation.ts` dispatch/ownership gates; `acceptance-concurrent.test.ts` (second selection skips open implementation PR, no worker branch/worktree started); `implementation.test.ts` (`refuses a dispatch without this run's live confirmed claim`, `refuses a dispatch whose target moved or whose claim names another commit`, `refuses to open the pull request after another run took the checkout lock`, `reconciles a create whose read-back was lost instead of refusing the existing pull request`, `resumes a failed push under the same tuple...`); `implementation-review.test.ts` (`keeps a long-running implementation claim alive through explicit renewal before publication`, `fails closed when the open pull-request inventory is incomplete`); `claim.test.ts` (expired claim reconciliation).

### BA-84 Implementation target recheck and reporting — met

**Scenarios:**
- The target moves before dispatch

**Evidence:** `implementation.ts` reporting of skips and target recheck before dispatch; `implementation.test.ts` (`selects from the fetched remote tree and reports every skip`, `refuses a dispatch whose target moved or whose claim names another commit`, `refuses a dispatch the selection excluded or whose receipt expired after it`); `implementation-review.test.ts` (`keeps the confirmed selection through select, plan, claim, and dispatch`).

### BA-85 Direct application — met

**Scenarios:**
- The owner requests implementation immediately

**Evidence:** `implementation.ts` `direct-apply`/direct authorization; `implementation.test.ts` (`starts direct openspec-apply without a merged proposal or prior receipt`, `direct entry reads the complete issue discussion and prepares the dated plan branch and metadata`, `direct entry recovers existing work...`); `implementation-review.test.ts` (`resolves the last apply-label change across all actors and rejects cancelled or foreign requests`, `carries a direct authorization through claim, dispatch, and pull-request publication`); `acceptance-concurrent.test.ts` (direct apply opens no preliminary proposal PR); `skills.test.ts`.

### BA-86 Direct-entry plan preparation — met

**Scenarios:**
- Direct entry follows exploration

**Evidence:** `implementation.ts` direct plan preparation in dedicated worktree, full discussion, dated artifacts/Fixes, reconciling existing work; `implementation.test.ts` (`direct entry reads the complete issue discussion and prepares the dated plan branch and metadata`, `direct entry recovers existing work without overwriting the plan, metadata, or fabricating earlier stages`, `prepares direct plans in dedicated worktrees across a lock release and unbroken root selection`); `implementation-review.test.ts` (`refuses direct entry when another existing plan already covers the issue`).

### BA-87 Direct-entry validation before implementation — met

**Scenarios:**
- Direct entry retains plan review

**Evidence:** `implementation.ts` direct entry requires strict validation and current whole-spec PASS before implementation; `implementation-review.test.ts` (`carries a direct authorization through claim, dispatch, and pull-request publication`); `implementation.test.ts` (`refuses to publish a task review that is missing, partial, or not a PASS`, `starts direct openspec-apply...`); `workflows/intake.test.ts` (whole-spec PASS), `workflows/review.test.ts`.

### BA-88 Direct-entry adoption and review parity — met

**Scenarios:**
- Direct entry retains implementation review
- A direct request grants no merge authority

**Evidence:** `implementation.ts` + `automation-receipt.ts`; `implementation.test.ts` (`obtains and records H1 adoption through the workflows Host for a direct or revised plan`, `issues the direct-plan H1 receipt in the change worktree so the standard archive gate allows it`, `opens one app-authored Refs-only pull request without an archive or version change`, `refuses unchecked tasks, an archive, a closing-keyword body, and a version change`, `publishes one pull request for grouped issues...`); `automation-receipt.test.ts` (`issues the first H1 adoption for a revised plan B only at its own tree and PASS digest`); `archive-chain-acceptance.test.ts` (one approval of H1 authorizes archive-only H2).

### BA-89 Direct-entry reconciliation boundary — met

**Scenarios:**
- Existing work is reconciled first
- A failed receipt cannot be bypassed
- Skipped stages remain absent

**Evidence:** `implementation.ts` direct entry reconciles existing proposals/PRs/publications/claims and does not convert failed receipt; `implementation.test.ts` (`direct entry recovers existing work without overwriting the plan, metadata, or fabricating earlier stages`); `implementation-review.test.ts` (`refuses direct entry when another existing plan already covers the issue`); `proposal.test.ts` selection/receipt evidence; `workflows/automation-receipt.test.ts` (failed receipt authorizes nothing); `skills.test.ts` (direct-entry boundaries).

### BA-90 Implementation claims — met

**Scenarios:**
- The first claim creates the ref
- A second claim fails
- Explicit and nightly requests compete

**Evidence:** `claim.ts` Create Reference API with full `refs/heads/automation/claim/<change>`, record before create, verify 201 response; `claim.test.ts` (`records the run and lease before the create and reads the 201 response back`, `refuses a second live claim without touching the ref`, `refuses a Create Reference conflict and leaves no phantom record`, `refuses a 201 that does not read back the requested ref and commit`, `keeps a lost create response...`, `keeps the record when the first create completes during the retry POST`); `implementation.test.ts` (`refuses a dispatch without this run's live confirmed claim`).

### BA-91 Claim renewal, release, and recovery — met

**Scenarios:**
- Long-running implementation retains ownership
- Confirmed handoff releases the claim
- An expired claim is recovered
- An ambiguous claim blocks work

**Evidence:** `claim.ts` renew/handoff release/expired reconciliation; `claim.test.ts` (`renews a live claim and releases it only after confirmed handoff`, `releases an expired claim without an owner and refuses a bad identity`, `refuses to release a live claim without a confirmed handoff and keeps its ref`, `keeps both sides when the expired claim ref moved to another commit`, `refuses expired takeover while a publication of the change is unsettled`, `releases an expired claim only while the remote ref still matches the record`); `implementation-review.test.ts` (`keeps a long-running implementation claim alive through explicit renewal before publication`); `tools.test.ts` (`backlog_claim` tests).

### BA-92 Batch composition — met

**Scenarios:**
- A large eligible set is retained
- A legacy change cap is present

**Evidence:** `implementation.ts` planner/batches uncapped and resumable; `proposal.ts` uncapped selection/publication; `implementation.test.ts` (`holds a candidate whose lanes exceed the lane cap`, `starts a wide change and groups its lanes by the lane cap`, `splits shared packages and capabilities while ignoring the legacy change cap`, `waits on two independent changes...`); `implementation-review.test.ts` (`selects more than a hundred active changes without a file or change cap`); `proposal.test.ts` (`keeps proposing every eligible change beyond the legacy cap`).

### BA-93 Implementation planner ordering and lane limits — met

**Scenarios:**
- Shared paths are split
- Independent changes proceed concurrently
- The oldest plan wins an available lane slot
- Equal dates have stable ordering
- A change exceeds the available lane capacity

**Evidence:** `implementation.ts` candidate ordering by `.openspec.yaml created`/name, four-lane bound, shared package/capability split, resumable queue; `implementation.test.ts` (`splits shared packages and capabilities while ignoring the legacy change cap`, `holds a candidate whose lanes exceed the lane cap`, `starts a wide change and groups its lanes by the lane cap`, batch composition tests); `implementation-review.test.ts` (`queues a fifth lane, merges later groups, and blocks opening when an earlier lane reports FINDINGS`, `dispatches individual tasks outside sections alongside their section with unique lane ids`); `acceptance-concurrent.test.ts` (complete eligible set beyond legacy cap, waiting queue).

### BA-94 Lane implementation and reviews — met

**Scenarios:**
- Shared contracts are available to workers
- One worker and one worktree per lane

**Evidence:** `implementation.ts` prepares/commits shared contracts and plan, creates tagged worker+worktree per lane, worker skill boundaries; `implementation.test.ts` (`creates one worktree per lane with one tagged worker and one review start each`, `resumes a partial multi-lane dispatch without duplicating worktrees or assignments`, `writes dispatched lane identities into the shared workflows handoff`, `writes the lane handoff into the dedicated change worktree`); `skills.test.ts` (lane boundaries); `workflows/review-status.test.ts`/`tasks.test.ts`.

### BA-95 Persisted lane dispatch assignments — met

**Scenarios:**
- A filtered lane list changes positions

**Evidence:** `state.ts`/`implementation.ts` recorded lane assignment (change, section, heading ordinal, worktree, task ids, starting revision); `implementation.test.ts` (`reads status from the worktree the dispatch assigned, never the list index`, `binds the lane wait to the recorded dispatch tasks and assignment-aware review status`, `resolves the dedicated implementation worktree per change`); `workflows/review-status.test.ts` (assignment-aware status, filtered lane list).

### BA-96 Due lane review dispatch — met

**Scenarios:**
- All due section reviews start together
- A task outside a section receives its own review

**Evidence:** `implementation.ts` prompt/worker dispatch starts due task-review per level-2 section or individual task; `implementation.test.ts` (`creates one worktree per lane with one tagged worker and one review start each`, `refuses to publish a task review that is missing, partial, or not a PASS`, `binds the lane wait...`); `implementation-review.test.ts` (`dispatches individual tasks outside sections alongside their section with unique lane ids`); `workflows/tasks.test.ts` (`section selectors`), `workflows/review-status.test.ts`.

### BA-97 Lane completion requires current section review — met

**Scenarios:**
- A current review completes a lane
- An earlier assignment has a PASS for the same section
- A dispatched task remains unchecked
- Review coverage omits a dispatched task
- The checked task set changes after review

**Evidence:** `implementation.ts` lane completion uses `workflows` assignment status coverage/current inputs; `implementation.test.ts` (`completes only when every started lane has a current PASS`, `never completes a section with the PASS of its earlier checked work`, `refuses a current PASS that never covered a dispatched task`, `waits on partial coverage and stops on FINDINGS or ERROR`, `refuses a dispatch the selection excluded or whose receipt expired after it`); `implementation-review.test.ts` (`binds lane waits to the starting revision and rejects a previous PASS run`, `keeps a new assignment PENDING for an old PASS before and after pruneRuns`); `workflows/review-status.test.ts` (all coverage conditions).

### BA-98 Lane review invalidation boundary — met

**Scenarios:**
- A later review is unsettled

**Evidence:** `implementation.ts` + `workflows` review status invalidation by newer runs/input changes; `implementation.test.ts` (`waits on partial coverage and stops on FINDINGS or ERROR`, `refuses publication when integrated inputs no longer match the reviewed evidence`); `implementation-review.test.ts` (`binds lane waits to the starting revision and rejects a previous PASS run`); `workflows/review-status.test.ts` (current PASS conditions, later pending/FINDINGS/ERROR, changed inputs).

### BA-99 Lane review blockers — met

**Scenarios:**
- The dispatched worktree is missing
- A finding stops the lane
- A review error stops advancement

**Evidence:** `implementation.ts` blocker handling; `implementation.test.ts` (`waits on pending lanes and stops on FINDINGS or ERROR`, `stops publication after the lane status reported FINDINGS`, `refuses to publish while the dispatched lane worktree holds FINDINGS`, `refuses a current PASS that never covered a dispatched task`, `never completes a section with the PASS of its earlier checked work`); `workflows/review-status.test.ts` (missing worktree/coverage, FINDINGS, ERROR); `workflows/review.test.ts`/`review-snapshot.test.ts`.

### BA-100 Lane integration and verdict boundary — met

**Scenarios:**
- Integration changes reviewed work
- The job writes no verdict

**Evidence:** `implementation.ts` integrates reviewed branches, refreshes generated files, commits task-review evidence; `implementation.test.ts` (`refuses publication when integrated inputs no longer match the reviewed evidence`, `opens one app-authored Refs-only pull request without an archive or version change`, `refuses to publish a task review that is missing, partial, or not a PASS`); `workflows/review-status.test.ts` (read-only, no verdict writes); `workflows/gates.test.ts` (model cannot write gate/evidence); `plugin-workflows` review engine owns verdicts; `docs/backlog-automation.md`/`skills.test.ts` (no global autostart).

### BA-101 One implementation pull request per change — met

**Scenarios:**
- Two changes produce two pull requests
- A shared implementation produces one pull request
- The implementation pull request is labeled

**Evidence:** `implementation.ts` one app-authored implementation PR per change on `automation/impl/<name>` labeled `openspec-change-applying`; `implementation.test.ts` (`opens one app-authored Refs-only pull request without an archive or version change`, `publishes one pull request for grouped issues with exact Refs and the change-applying label`, `refuses a pull request read-back authored by a foreign account`, `Refs #72 does not satisfy the Refs #7 implementation read-back`); `acceptance-concurrent.test.ts` (open PR prevents duplicate dispatch).

### BA-102 Implementation pull request content — met

**Scenarios:**
- The pull request presents an active change
- The pull request carries the implementation evidence
- Direct entry includes the plan
- The pull request does not bump the version

**Evidence:** `implementation.ts` publication checks active change, implementation, generated files, checked tasks, review evidence, plan for direct entry, no archive/version bump; `implementation.test.ts` (`opens one app-authored Refs-only pull request without an archive or version change`, `refuses unchecked tasks, an archive, a closing-keyword body, and a version change`, `refuses to publish a task review that is missing, partial, or not a PASS`, `publishes one pull request for grouped issues...`, `carries the whole-spec PASS...`); `skills.test.ts`.

### BA-103 Implementation pull request description — met

**Scenarios:**
- The body does not close issues
- Implementation questions reach the owner

**Evidence:** `implementation.ts` Refs-only body and owner questions guidance; `implementation.test.ts` (`opens one app-authored Refs-only pull request without an archive or version change`, `publishes one pull request for grouped issues with exact Refs and the change-applying label`, `refuses unchecked tasks, an archive, a closing-keyword body, and a version change`, `Refs #72 does not satisfy...`); `skills.test.ts` implementation skill boundaries/questions.

### BA-104 Implementation pull request verification — met

**Scenarios:**
- An existing implementation pull request is recovered

**Evidence:** `implementation.ts` confirms author, repo, branch pair, head, label, issue associations, absence of another PR; records confirmed PR against every covered issue; `implementation.test.ts` (`publishes one pull request for grouped issues...`, `refuses a pull request read-back authored by a foreign account`, `reconciles a create whose read-back was lost instead of refusing the existing pull request`, `refuses to publish...`); `monitor.test.ts` (scans app PRs, refuses foreign); `acceptance-concurrent.test.ts` (existing open PR skipped by second tick).

### BA-105 Implementation approval — met

**Scenarios:**
- The owner approves the implementation head
- The implementation has no approval
- The archive commit needs no second approval

**Evidence:** `monitor.ts`/`approval.ts` single H1 approval authorizes archive-only H2 and merge; no H2 approval request; `monitor.test.ts` (`merges the verified archive head from the standing H1 approval without requesting H2 approval`, `never presents or separately approves the archive-only head`, `refuses a merge under a later owner remark or a dismissed approval`, `ignores an approval before the presentation and a new head invalidates the old one`); `archive-chain-acceptance.test.ts` (H1->H2->H5 chain); `board.test.ts`.

### BA-106 Archive transition reconciliation — met

**Scenarios:**
- The monitor resumes an archive transition

**Evidence:** `monitor.ts` reconciles recorded archive transition before new-head presentation; `monitor.test.ts` (`merges the verified archive head from the standing H1 approval without requesting H2 approval`, `converts a legacy H2 approval wait only after verifying the original live H1 approval and exact archive-only successor`, `resumes an old H2 approval wait from proven H1 evidence without a second approval`); `acceptance-concurrent.test.ts`; `state.ts` archive record.

### BA-107 Archive path prerequisites — met

**Scenarios:**
- Archive prerequisites are incomplete

**Evidence:** `implementation.ts`/`monitor.ts` archive prerequisites (open app PR, branch pair, presented H1, live approval, green checks, no remark, receipt/adoption); `monitor.test.ts` (`requires shared readiness for active H1 even with an earlier PASS`, `starts the integration review for a recorded H1...`, `refuses archive work when the monitor lock expires...`, `waits after H1 with each shared readiness refusal...`); `implementation.test.ts` (`refuses the archive commit without a confirmed H1 review`, `refuses archive without H1 adoption evidence and the issue closeout plan`, `refuses both archive stages when the review service is unavailable`).

### BA-108 Invalid implementation approval — met

**Scenarios:**
- A new implementation head needs a new review
- An arbitrary successor cannot inherit approval
- A repository rule invalidates the single approval

**Evidence:** `monitor.ts`/`implementation.ts` live approval and exact H1->H2 relationship checks; `monitor.test.ts` (`refuses a merge when repository protection invalidates H1 and reports it without bypass`, `refuses to merge an archive head whose git ancestry is not exactly H1 to H2`, `refuses a merge under a later owner remark or a dismissed approval`, `refuses a merge when the standing H1 approval is dismissed while the base is fetched`, `refuses an arbitrary child commit as a legacy archive successor`); `implementation.test.ts` (`refuses the archive when the GitHub head already moved past the approved H1`, `rejects an archive commit with unrelated staged edits or an unexpected second parent`, `rejects an arbitrary prepared main-spec change...`).

### BA-109 Implementation archive and digest check — met

**Scenarios:**
- The integration review follows owner approval
- A stale integration review blocks archive
- Required closeout or task evidence is missing

**Evidence:** `implementation.ts`/`monitor.ts` archive path starts integration review after H1 approval, requires current PASS, committed task-review evidence and closeout plan; `monitor.test.ts` (`starts the integration review for a recorded H1 and never waits for a start nobody does`, `requires shared readiness for active H1 even with an earlier PASS`, `waits after H1 with each shared readiness refusal and starts no integration review`); `implementation.test.ts` (`publishes H2 only through a confirmed preparation and a current integration PASS`, `refuses archive publication without current committed task-review evidence for every checked task`, `refuses archive without H1 adoption evidence and the issue closeout plan`); `workflows/review-status.test.ts`/`integration-readiness.test.ts`.

### BA-110 Archive authorization and digest check — met

**Scenarios:**
- A re-planned branch is not archived
- A revised plan receives fresh adoption
- Approval is revoked before the archive command
- The archive gate refuses

**Evidence:** `implementation.ts` archive command runs through session shell and rechecks live H1 approval + receipt/current PASS digest; `workflows` archive gate authoritative; `implementation.test.ts` (`refuses the archive when the receipt no longer matches the re-planned branch`, `refuses both archive stages through the public tool after the H1 review is dismissed`, `refuses to push the archive commit when the H1 review is dismissed during local commit creation`, `publishes H2 only through a confirmed preparation and a current integration PASS`); `workflows/automation-receipt.test.ts` (A/A vs A/B); `workflows/archive-authorization.test.ts` (archive gate refusals); `workflows/gates.test.ts`/`owned-gates.test.ts` (parser and gate refusal); `archive-chain-acceptance.test.ts`.

### BA-111 Verified archive-only commit — met

**Scenarios:**
- The archive lands as one separate commit
- The archive contains an unrelated edit
- The archive has an unexpected parent

**Evidence:** `implementation.ts` verifies exact archive movement/spec sync, single separate H2 with parent H1; `workflows/merge-authorization.ts` archive transition verifier; `implementation.test.ts` (`keeps the archive commit as one push under the standing H1 approval`, `rejects an archive commit with unrelated staged edits or an unexpected second parent`, `rejects a main-spec Purpose edit outside the approved delta synchronization`, `refuses to publish an arbitrary child archive commit without a recorded intent`, `restores only the archive spec transition...`); `workflows/merge-authorization.test.ts` (`accepts the standard archive and exact spec sync`, `rejects an unrelated implementation edit in the archive commit`, `rejects a plan edit in the archived copy`); `archive-chain-acceptance.test.ts`.

### BA-112 Pre-publication authorization recheck — met

**Scenarios:**
- Approval is revoked during archive preparation
- Owner feedback arrives before archive publication
- The remote head moves before publication
- Receipt evidence becomes unavailable before publication

**Evidence:** `implementation.ts` re-reads live PR/head/review/remarks/receipt immediately before publishing H2, including after local commit; `implementation.test.ts` (`refuses to push the archive commit when the H1 review is dismissed during local commit creation`, `refuses the archive push when a substantive APPROVED review arrives after the local archive commit`, `refuses both archive stages through the public tool after the H1 review is dismissed`, `refuses the archive when the GitHub head already moved past the approved H1`); `monitor.test.ts` (`refuses a merge when the standing H1 approval is dismissed while the base is fetched`, `never lets approval or archive hide an unconfirmed owner remark`); `workflows` read-only verify tests.

### BA-113 Archive publication confirmation and recovery — met

**Scenarios:**
- An archive push is confirmed
- An archive push has an uncertain result

**Evidence:** `implementation.ts` confirms remote H2, persists H1/H2/review/digest, recovers from saved intent/remote commit; `implementation.test.ts` (`recovers an uncertain archive push without creating a second archive commit`, `does not confirm the archive publication when the remote branch is another commit`, `resumes a committed restoration after restart without creating another commit`, `preserves the archive record when resuming a restoration without recorded intent`, `refuses to publish an arbitrary child archive commit...`); `monitor.ts` state reconciliation; `archive-chain-acceptance.test.ts` (exact chain).

### BA-114 Implementation merge and issue completion — met

**Scenarios:**
- A pending check delays the merge

**Evidence:** `monitor.ts` waits for required H2 checks and re-reads live state before merge; `monitor.test.ts` (`merges the implementation archive commit from the standing H1 approval`, `never presents or separately approves the archive-only head`, `reads every check page and refuses the merge for a failure on page two`, `signs and merges nothing before the check set arrives, then does once it is green`); `board.test.ts` (`shows approved H1 and verified archive H2 as pending checks without asking for H2 approval`).

### BA-115 Merge authorization and conditions — met

**Scenarios:**
- Green archive checks permit the merge
- A failed check blocks the merge
- Approval is revoked after archive publication
- Approval is superseded before the merge
- The archive relationship changes

**Evidence:** `monitor.ts` merge authorization: live H1 approval, adoption evidence, exact H2 child, green H2 checks, no feedback, merge expected H2, confirm merge; `monitor.test.ts` (`merges the verified archive head from the standing H1 approval without requesting H2 approval`, `reads every check page and refuses the merge for a failure on page two`, `refuses a merge under a later owner remark or a dismissed approval`, `cancels the H2 merge for a substantive COMMENTED owner review or an inline comment`, `refuses to merge an archive head whose git ancestry is not exactly H1 to H2`, `refuses a merge when repository protection invalidates H1 and reports it without bypass`); `workflows/merge-authorization.test.ts`; `archive-chain-acceptance.test.ts`.

### BA-116 Issue completion after confirmed merge — met

**Scenarios:**
- The merge result is uncertain
- A confirmed merge completes application
- A shared implementation completes several issues
- A completion transition is interrupted
- Implementation completion does not close an issue

**Evidence:** `monitor.ts` applies configured completion label to every covered issue and removes consumed apply/ready labels only after confirmed merge; `monitor.test.ts` (`reconciles tracked merged and closed pull requests, resuming partial label transitions`, `leaves readiness labels pending after a failed merge or unconfirmed merged plan on the target`, `refuses completion labels for a tracked merge with a wrong head or changed body`, `merges the implementation archive commit...`); `publisher.test.ts` label transitions; `plugin-session-retro/test/publisher.test.ts` pending-release facts.

### BA-117 Implementation unarchive on a late remark — met

**Scenarios:**
- A remark after the archive restores the change

**Evidence:** `monitor.ts`/`implementation.ts` cancels pending merge on late owner remark/revoked H1 and restores active change through original session; `monitor.test.ts` (`unarchives a late remark and updates a conflicting branch`, `cancels the H2 merge for a substantive COMMENTED owner review or an inline comment`, `keeps the archive merge cancelled after confirm-reply until restoration and fresh approval`, `unarchives a late remark over a later approval and requires a new cycle`); `implementation.test.ts` (`restores the change on a late remark and records the new head`).

### BA-118 Verified restoration of the archived change — met

**Scenarios:**
- Restoration reverses the archive synchronization
- Restoration cannot be verified

**Evidence:** `implementation.ts`/`workflows` restore active change and reverse only verified H1->H2 spec difference preserving unrelated changes, stop on conflict/unverifiable; `implementation.test.ts` (`restores the change on a late remark and records the new head`, `restores only the archive spec transition while preserving independent base edits`, `restores one requirement while keeping an independently edited sibling scenario`, `restores the archive spec transition on real Git with an edited neighboring context line and resumes after the commit`, `refuses restoration with conflicting archive differences and resumes after restart`, `rejects an unrelated prepared main-spec change under the H1 approval`); `workflows/merge-authorization.test.ts` (`rejects restoration that reverses a sibling scenario instead of the archived change`); `monitor.test.ts` (restoration after base edit/local commit).

### BA-119 Revision after restoration — met

**Scenarios:**
- The revised implementation requires fresh approval
- A base merge invalidates the archive relationship
- Recovery preserves review history

**Evidence:** `implementation.ts`/`monitor.ts` restoration uses ordinary commits/normal pushes, reruns reviews and presents revised head for fresh approval, invalidates base merge/post-approval edits; `implementation.test.ts` (`restores the change on a late remark and records the new head`, `resumes a committed restoration after restart without creating another commit`, `refuses publication when integrated inputs no longer match the reviewed evidence`); `monitor.test.ts` (`unarchives a late remark and requires a new cycle`, `unarchives a post-archive implementation edit even when an integration PASS is reported`, `restores an active change after a base update or local implementation commit on an archived head`, `restores an archived change when the local branch moved past H2 while the published head is still H2`, `keeps the archive commit immutable through a base merge...`); `archive-chain-acceptance.test.ts` (fresh approval after H4, clean base update keeps integration PASS, post-approval edit invalidates).

### BA-120 Batched release pull request — met

**Scenarios:**
- One release pull request per batch
- A second quiet interval opens nothing
- An open release pull request blocks another
- The app cannot merge the release

**Evidence:** `implementation.ts` release selection/publication and `release.ts`/`release-window` planner; `implementation.test.ts` (`excludes open implementation pull requests and defers for a competing release pull request`, `refuses the owner release path without a confirmed app-authored implementation merge`, `updates an open release pull request whose branch carries the previous version label`); `release.test.ts` (`returns no_changes when remote main equals the published release`, `reports a competing release pull request on an empty window while keeping no_changes`, `defers publication for an open competing release pull request only`, `reads only the published window and never a local commit or an open pull request`, `plans without a GitHub CLI from the latest stable tag`); `release.test.ts` release gate refuses app merge; `release-acceptance.test.ts` (task gating); `skills.test.ts` (owner-merged release boundary).

### BA-121 Release set inventory and classification — met

**Scenarios:**
- Classification evidence is incomplete

**Evidence:** `release.ts`/`implementation.ts` read complete merged set + proposal/delta specs from fetched target tree including archives; `implementation.test.ts` (`stops the release when a merged implementation pull request has no archived artifacts`, `stops a removed requirement or missing declared delta before preparing any version`, `shares minor and breaking classification with the archived planner`); `release.test.ts` (`blocks when the base tag setup manifest is missing`, `blocks when the canonical release window cannot be read`, `fails closed when the commit bodies cannot be read`, `fails closed when a completed issue has no readable label state`, `blocks a removed requirement that follows an inline-code comment opener literal`); `skills.test.ts`.

### BA-122 Release version classification — met

**Scenarios:**
- A fixes batch bumps patch
- A new capability bumps minor
- An additive requirement bumps minor
- A removed capability stops for the owner

**Evidence:** `release.ts` classification (patch for fixes/docs, minor for new capability/additive requirement, stop for removed capability/requirement); `release.test.ts` (`selects a patch for documentation and internal-test changes`, `raises an explicit conventional feature to a minor release`, `blocks a removed requirement that follows an inline-code comment opener literal`, `blocks an explicit breaking proposal declaration even when it also adds a requirement`, `classifies a change from its proposal and delta sections only`); `implementation.test.ts` (`shares minor and breaking classification with the archived planner`, `stops a removed requirement...`); `skills.test.ts` (version policy).

### BA-123 Removal precedence and incomplete classification evidence — met

**Scenarios:**
- An archived delta removes a requirement
- A removal takes precedence over additions
- A single change adds and removes requirements

**Evidence:** `release.ts`/`implementation.ts` removal detection including archived delta `REMOVED Requirements`, precedence over additions, stop on missing/unreadable evidence; `release.test.ts` (`blocks a removed requirement that follows an inline-code comment opener literal`, `blocks an explicit breaking proposal declaration even when it also adds a requirement`, `still blocks a skip_specs automated change with a missing required artifact`, `still blocks an automated change with no delta spec and no explicit skip_specs marker`, `fails closed when the commit bodies cannot be read`); `implementation.test.ts` (`stops a removed requirement or missing declared delta before preparing any version`, `stops the release when a merged implementation pull request has no archived artifacts`); `skills.test.ts`.

### BA-124 Release preparation path and owner merge — met

**Scenarios:**
- The release uses the existing preparation path
- The owner merges the release

**Evidence:** `release.ts`/`release-gate.ts`/`release-publish.ts` use existing release-prepare, generation, validation, guarded fast-forward push, no tag/GitHub Release; `release-e2e.test.ts` (`publishes one prepared fast-forward commit, its notes, and reconciles to completed closeout`, `drops a stale release plan when remote main advances concurrently and never pushes it`, `recovers a lost push response and scheduler restart without a second push or release`, `reconciles failed CI, partial tag publication, incomplete closeout, and repeated monitoring`, `honours the kill switch before push...`); `release.test.ts` (planner uses existing scripts); `release-gate.test.ts` (stages and validation); `release-acceptance.test.ts`; `skills.test.ts`.

### BA-125 Release content recomputation — met

**Scenarios:**
- A further fix joins an open release
- The target moves during release preparation

**Evidence:** `release.ts`/`implementation.ts` recompute open release PR merged set/version from fetched target before update; `implementation.test.ts` (`merges the target into an existing release branch for a second fix with an unchanged version`, `updates an open release pull request whose branch carries the previous version label`, `refuses a prepared release whose setup version differs or validation fails`); `release-e2e.test.ts` (`drops a stale release plan when remote main advances concurrently and never pushes it`); `release.test.ts` (open release planning); `skills.test.ts`.

### BA-126 Release reclassification and removal stop — met

**Scenarios:**
- An open patch release becomes minor
- A removed requirement stops an existing release update
- A recomputation lacks evidence

**Evidence:** `release.ts`/`implementation.ts` recompute classification; open patch gaining capability becomes minor; removal stops update; incomplete evidence stops; no stale version; `release.test.ts` (`raises an explicit conventional feature to a minor release`, `blocks a removed requirement that follows an inline-code comment opener literal`, `blocks an explicit breaking proposal declaration even when it also adds a requirement`, `defers publication for an open competing release pull request only`); `implementation.test.ts` (`updates an open release pull request whose branch carries the previous version label`, `stops a removed requirement or missing declared delta before preparing any version`, `refuses a prepared release whose setup version differs or validation fails`); `release-e2e.test.ts`; `skills.test.ts`.

### BA-127 Run state and safety — met

**Scenarios:**
- Operational state is private

**Evidence:** `state.ts` durable `.dsh/backlog` private journal (bindings, deliveries, stage requests, publication intents, claims, leases, presentations, archive/release/incident records); `.gitignore` ignores `.dsh/` in automation checkout setup; `state.test.ts` (journal persistence, private state, restart); `claim.test.ts`; `checkout.test.ts`; `monitor.test.ts` (journal/tracked records); `acceptance-concurrent.test.ts` (journal reservation facts, main untouched); `tools.test.ts`.

### BA-128 Journal records for lanes, reviews, and releases — met

**Scenarios:**
- A restart preserves progress

**Evidence:** `state.ts` journal entry kinds and `implementation.ts`/`monitor.ts` writes; `state.test.ts` (journal records, restart); `claim.test.ts`; `implementation.test.ts` (dispatch/publication/archive/release recovery); `monitor.test.ts` (presentations, reviews, remarks, incidents, archive records, releases); `acceptance-concurrent.test.ts`; `tools.test.ts`.

### BA-129 Journal evidence boundary — met

**Scenarios:**
- A journal entry cannot create a verdict

**Evidence:** `state.ts` journal records evidence identities only; `implementation.ts`/`monitor.ts` consume `workflows` status/receipts and never treat journal/claims as verdicts; `implementation.test.ts` (`refuses a current PASS that never covered a dispatched task`, `refuses to publish a task review that is missing, partial, or not a PASS`, `completes only when every started lane has a current PASS`, `refuses archive publication without current committed task-review evidence...`); `workflows/review-status.test.ts` (engine records authoritative; no journal-derived PASS); `workflows/gates.test.ts` (text claim refused); `skills.test.ts`.

### BA-130 Leases and single active dispatch — met

**Scenarios:**
- A live lease refuses a second run
- Independent jobs can run concurrently
- A stale lease recovers
- An issue has an active dispatch

**Evidence:** `state.ts` job lease + issue dispatch locks; `checkout.ts`/`state.ts` stale lease reconciliation; `state.test.ts` (competing leases, restart, recovery); `issue-delivery.test.ts` (expired dispatch reconciliation, single active delivery); `monitor.test.ts` (`refuses a competing monitor run while the monitor lease is live`); `tools.test.ts` (`backlog_lock`/`backlog_claim` lease behavior); `checkout.test.ts`; `acceptance-concurrent.test.ts` (concurrent monitor and nightly ticks).

### BA-131 Safety prohibitions — met

**Scenarios:**
- No merge without the owner's review
- No force-push

**Evidence:** `monitor.ts`/`implementation.ts` require live owner approval, exact verified head/pair, no force-push; `monitor.test.ts` (`never automates a pull request by another author or from another repository`, `signs and merges nothing before the check set arrives...`, `refuses a merge under a later owner remark or a dismissed approval`, `updates a conflicting branch with a base merge and never a force-push`, `refuses to merge an archive head whose git ancestry is not exactly H1 to H2`, `resolves an owner remark without moving the head`?); `archive-chain-acceptance.test.ts`; `implementation.test.ts` (push uses normal `git push`, never force).

### BA-132 Owner board — met

**Scenarios:**
- One change shows both pull requests
- An explored issue waits for the next request
- A merged proposal names the next owner action
- An implementation waits for approval
- The board is read-only

**Evidence:** `board.ts` read-only tool; `board.test.ts` 16 tests (`reads the board without an agent session and never writes`, `shows both pull requests and the next owner action for one change`, `shows every participating issue stage, linked pull requests, H1 approval, archive progress and next owner action without starting a session or writing GitHub`, `names the owner review while an implementation head is unapproved`, `names the proposal review before any implementation exists`, `names a re-proposal when the current proposal closed without a merge`); `plugin.test.ts` (tool registration); `skills.test.ts` (board guidance).

### BA-133 Board states and blocked recovery — met

**Scenarios:**
- An archive waits for checks
- A blocked merge explains its cause
- A missing session is visible
- A shared change appears against each issue

**Evidence:** `board.ts` states (stage request wait, owner approval wait, archive checks, blocked recovery, H1 approval/archive progress, shared rows, no H2 approval ask); `board.test.ts` (`shows approved H1 and verified archive H2 as pending checks without asking for H2 approval`, `explains a revoked approval or incompatible branch protection as a blocked merge on every row`, `shows every participating issue stage, linked pull requests, H1 approval, archive progress and next owner action...`, `waits for the implementation pull request when the merged proposal is claimed`, `does not wait for a merged implementation under a live claim`, `shows a claim without a pull request and ignores a foreign branch`).

### BA-134 Tracker boundary — met

**Scenarios:**
- GitHub is the configured tracker

**Evidence:** `config.ts` tracker selection (`github` default) + `trackerBoundaryError`; `github.ts` Host GitHub operations; `publisher.ts`/`proposal.ts`/`implementation.ts`/`monitor.ts` fail closed on unsupported tracker before token/GitHub; `config.test.ts` (tracker selection/defaults); `preflight.test.ts` (`stops with one remedy for a tracker without an adapter`); `publisher.test.ts` (`stops on a tracker without an adapter before minting a token or calling gh`); `proposal.test.ts` (`stops an unsupported tracker before minting a token or calling GitHub`); `monitor.test.ts` (`stops every monitor action before any external call for an unsupported tracker`); `board.test.ts` (`stops an unsupported tracker before minting a token or calling GitHub`).

### BA-135 Tracker adapter boundary — met

**Scenarios:**
- Another tracker stops the run

**Evidence:** `config.ts` `trackerBoundaryError` and tracker field; `publisher.ts`/`proposal.ts`/`implementation.ts`/`monitor.ts` boundary checks; `preflight.test.ts`, `publisher.test.ts`, `proposal.test.ts`, `monitor.test.ts`, `board.test.ts`, `tools.test.ts` (unsupported tracker stops before token/GitHub); `docs/backlog-automation.md` tracker boundary.

### BA-136 Migration and activation safety — met

**Scenarios:**
- Existing configuration remains usable
- Existing valid review history survives migration

**Evidence:** `config.ts` preserves existing registry values/default merge; `state.ts`/`schedule.ts`/`checkout.ts` preserve owned task bindings, checkout, journal/evidence; `monitor.ts`/`implementation.ts` legacy reconciliation; `state.test.ts` (`migrates a lease and a dispatch written before attempts existed`); `schedule.test.ts` (owned schedules/registry compatibility, checkout move); `claim.test.ts` (legacy claim semantics); `implementation.test.ts` (`resumes a failed push under the same tuple...`); `monitor.test.ts` (legacy H2 wait conversion, migration); `workflows/review-status.test.ts`/`automation-receipt.test.ts` (valid evidence retained); `acceptance.md` historical/current evidence.

### BA-137 Existing automation work reconciliation — met

**Scenarios:**
- Existing automation work is reconciled
- An old archive wait can resume
- An old archive cannot be authenticated

**Evidence:** `monitor.ts`/`implementation.ts`/`proposal.ts` reconcile app-authored PRs, active/archived changes, claims, pending publications, associations before resume; `monitor.test.ts` (`reconciles tracked merged and closed pull requests, resuming partial label transitions`, `leaves readiness labels pending after a failed merge or unconfirmed merged plan on the target`, `converts a legacy H2 approval wait only after verifying the original live H1 approval and exact archive-only successor`, `resumes an old H2 approval wait from proven H1 evidence without a second approval`, `refuses an arbitrary child commit as a legacy archive successor`); `proposal.test.ts`/`implementation.test.ts` (publication recovery, existing PR recovery, claim reconciliation); `acceptance-concurrent.test.ts`.

### BA-138 Activation hold for critical defects — met

**Scenarios:**
- Outstanding critical defects prevent activation

**Evidence:** `packages/setup/defaults.yml` and generated `packages/setup/cordis.patch.yml` keep `dsh-studio-backlog` `disabled: true`; `scripts/manual/accept-backlog-round.mjs` checks both; `docs/backlog-automation.md` activation hold; `skills.test.ts`/`release-docs.test.ts` docs checks; `acceptance.md` records #55 closure/owner activation/branch protection as remaining prerequisites (issue #55 not closed in this acceptance; row stays disabled).

### BA-139 Rollback preservation — met

**Scenarios:**
- Rollback preserves recoverable work

**Evidence:** `config.ts`/`schedule.ts` disable backlog row and remove/disable owned tasks while preserving checkout, bindings, review evidence, progress; `schedule.test.ts` (disable removes tasks, preserves issue bindings, moves tasks); `state.test.ts`/`claim.test.ts`/`checkout.test.ts` (records survive restart/disable); `release.test.ts` (`honours the kill switch before push, keeps history on disable after push, and leaves the owner checkout untouched`); `docs/backlog-automation.md` rollback guidance; `acceptance.md`/`verification.md` note.

### BA-140 Retired automation protocol — met

**Scenarios:**
- The retired change remains historical

**Evidence:** Archived `openspec/changes/archive/2026-12-12-add-autobatch/` retained; no main spec contains active `/approve` requirement or add-autobatch requirements; `skills.test.ts` (`rejects obsolete change quotas and two-approval archive instructions`); `docs/openspec-status.md` supersede note; `openspec validate`/`reviews:check` on this change; `tasks.md` workflow follow-up records keeping archive as history.

### BA-141 Retired approval command refusal — met

**Scenarios:**
- A retired approval command is encountered

**Evidence:** `monitor.ts`/`github.ts` accept only standard owner APPROVED review; slash-command/comments grant no authority; `monitor.test.ts` (`treats a changes-requested review and an owner comment as a remark`, `ignores an approval before the presentation and a new head invalidates the old one`, `never lets approval or archive hide an unconfirmed owner remark`, `refuses a merge under a later owner remark or a dismissed approval`, `cancels the H2 merge for a substantive COMMENTED owner review or an inline comment`); `github-app.test.ts` (`never counts the app review or a foreign review as the owner approval`, `accepts only the owner approval of the presented head after the presentation`); `skills.test.ts` (no obsolete two-approval/approval command instruction); `docs/backlog-automation.md` owner review guidance.


## Delta spec: `session-retro` (3 requirements, 8 scenarios)

### SR-01 Opt-in weekly execution — met

**Scenarios:**
- An installed setup remains idle
- A daily task runs one window

**Evidence:** `packages/plugin-backlog/src/host/config.ts` retro job default (01:00 UTC daily, disabled); `schedule.ts` creates the configured retro task only on explicit bootstrap/sync after the old weekly task is disabled; `packages/plugin-session-retro/src/host` tool registration spawns nothing and publishes only on invocation; `packages/plugin-backlog/test/schedule.test.ts` (`withholds the daily retro task while the old weekly task is active`, `creates the daily retro task after the old weekly task is disabled`, `registry sync preserves issue tasks and installation creates no schedules`); `packages/plugin-backlog/test/config.test.ts` (disabled default); `packages/plugin-session-retro/test/publisher.test.ts` (`runs preflight under plain Node without a TypeScript transform`, `runs the bundled preflight in a foreign checkout with no copied script`, cap test `caps creates at three, ranks the candidates, and reports the overflow privately`); `packages/plugin-backlog/test/skills.test.ts` (retro contract).

### SR-02 Writes stay within the retrospective — met

**Scenarios:**
- No idea qualifies
- The target repository is the checkout
- The publisher ships with the bundle

**Evidence:** `packages/plugin-session-retro/src/host/publisher.ts` target repository from `gh repo view --json nameWithOwner`, writes only retro issues/comments/labels/state, bundled skill publisher; `packages/plugin-session-retro/test/publisher.test.ts` (preflight stops with one remedy before public write, sanitizer blocks secrets/paths/session quotes, `sends no write when...` cases, `publishes a plan through the root argument and writes no tracked file`, `runs the bundled preflight in a foreign checkout with no copied script`, cap tests, `keeps the saved plan when a retry plan is rejected for its window`); `packages/plugin-backlog/test/skills.test.ts` (`retro: main-checkout root, preserved progress, bundled publisher, migration`); `docs/plugins.md`/`docs/backlog-automation.md`.

### SR-03 Quiet issues close and returning ideas reopen — met

**Scenarios:**
- A quiet idea returns
- An implemented issue awaits release closeout
- A released issue returns and closes quietly

**Evidence:** `packages/plugin-session-retro/src/host/publisher.ts` quiet-window accounting and closeout exclusion; `packages/plugin-session-retro/test/publisher.test.ts` (`closes an issue after four fully observed quiet windows with one one-off comment`, `records a recurrence, raises priority, and reopens a closed issue once per window`, `does not count a gap as a quiet window and resets the streak`, `keeps an implemented issue awaiting release open through four quiet windows while an ordinary retro issue closes`, `honors the configured completion label and ignores the default literal alone`, `keeps an issue awaiting release after a confirmed merge whose label update was interrupted`, `closes a released issue after a recurrence reopens it and four new quiet windows pass`, `keeps an issue with a closeout marker excluded when timeline history is unavailable`, `keeps an issue excluded after its marker was posted but the completed close failed`, `does not close an issue when the fourth window has only a portable approval`); `packages/plugin-session-retro/test/evidence.test.ts` (complete coverage, coverage gaps); `packages/plugin-backlog/test/skills.test.ts`.


## Delta spec: `workflows` (21 requirements, 66 scenarios)

### WF-01 Automation approval receipt — met

**Scenarios:**
- The owner review writes the receipt
- First issuance requires no existing receipt
- A direct implementation awaits owner approval
- The app's own review writes nothing
- A changed head invalidates the approval
- A revoked approval cannot authorize issuance
- A red check blocks the receipt

**Evidence:** `packages/plugin-workflows/src/host/automation-receipt.ts` signs only after live owner APPROVED review on exact presented head, strict validation, current whole-spec PASS, green checks; `packages/plugin-workflows/test/automation-receipt.test.ts` (`signs the standard adoption receipt for the owner review at the approved tree`, `writes nothing for the app's own review or a foreign approval`, `ignores an approval submitted before the presentation or for another head`, `refuses a revoked approval (later changes-requested or dismissed) and signs nothing`, `issues the first H1 adoption for a revised plan B only at its own tree and PASS digest`, `signs nothing when the local PASS is for another approved tree`, `signs nothing when a check is red or still running`, `signs nothing before any check result arrives, then signs the green set`, `signs nothing when strict validation fails or the tree is unreadable`, `accepts only the owner approval at the presented head after the presentation`); `packages/plugin-backlog/test/implementation.test.ts` (`obtains and records H1 adoption through the workflows Host for a direct or revised plan`); `packages/plugin-backlog/test/implementation-review.test.ts` (direct authorization chain).

### WF-02 Approval receipt issuance scope — met

**Scenarios:**
- A direct implementation receives its first receipt
- An approved implementation revises an adopted plan

**Evidence:** `automation-receipt.ts` issuance for proposal head and implementation head with direct/revised plan without prior receipt; `automation-receipt.test.ts` (`issues the first H1 adoption for a revised plan B only at its own tree and PASS digest`, `signs the standard adoption receipt for the owner review at the approved tree`, `signs nothing when the local PASS is for another approved tree`); `packages/plugin-backlog/test/implementation.test.ts` (`obtains and records H1 adoption through the workflows Host for a direct or revised plan`, `issues the direct-plan H1 receipt in the change worktree so the standard archive gate allows it`); `packages/plugin-backlog/test/archive-chain-acceptance.test.ts` (H1/H2 chain).

### WF-03 Plan digest and receipt binding — met

**Scenarios:**
- The working copy differs from the approved commit
- The approved commit tree cannot be verified
- A later plan does not reuse the receipt

**Evidence:** `automation-receipt.ts` computes plan digest from approved commit tree, binds workspace/change/digest, verifies against current PASS; `automation-receipt.test.ts` (`matches the working-copy digest and keeps the skip_specs marker bound`, `signs nothing when the local PASS is for another approved tree`, `refuses a receipt whose plan is not on the commit tree or the current PASS`, `refuses a whole-spec PASS record with missing required fields or an incompatible verdict`, `refuses verification when no commit is supplied`); `packages/plugin-workflows/src/host/evidence.ts` commit-tree digest; `packages/plugin-backlog/test/implementation.test.ts` (direct/revised receipt digest).

### WF-04 Receipt signing authority — met

**Scenarios:**
- The model cannot write the receipt

**Evidence:** `packages/plugin-workflows/src/host/automation-receipt.ts` and Host `index.ts` only sign; model writes refused by gate; `packages/plugin-workflows/test/gates.test.ts` (`refuses a model write to a definition, the approval store, and a receipt`); `packages/plugin-workflows/test/automation-receipt.test.ts` (issuance/read-only verification); `packages/plugin-backlog/src/host/implementation.ts` calls Host `workflowsAutomationReceipt` only (never signs); `skills.test.ts` (no model signing).

### WF-05 Receipt verification for automation selection — met

**Scenarios:**
- A valid receipt is verified
- A bad signature is refused
- A receipt belongs to another workspace or change
- The selected commit carries another plan
- Whole-spec evidence is missing or stale

**Evidence:** `packages/plugin-workflows/src/host/automation-receipt.ts` read-only verify(signature/workspace/change/digest/commit tree/current PASS); `packages/plugin-workflows/test/automation-receipt.test.ts` (`authorizes a valid receipt at the commit tree and writes nothing`, `refuses a bad signature with a matching digest and writes nothing`, `refuses a receipt whose plan is not on the commit tree or the current PASS`, `refuses a whole-spec PASS record with missing required fields or an incompatible verdict`, `refuses verification when no commit is supplied`); `packages/plugin-backlog/src/host/implementation.ts` selection calls verify; `packages/plugin-backlog/test/implementation.test.ts` (`selects from the fetched remote tree and reports every skip`, `refuses a dispatch the selection excluded or whose receipt expired after it`).

### WF-06 Verification refuses invalid evidence without writes — met

**Scenarios:**
- Verification writes nothing

**Evidence:** `automation-receipt.ts` pure read-only verification returns no authorization on missing/invalid/stale/unreadable/inconsistent evidence and writes nothing; `packages/plugin-workflows/test/automation-receipt.test.ts` (`authorizes a valid receipt at the commit tree and writes nothing`, `refuses a bad signature with a matching digest and writes nothing`, `refuses a receipt whose plan is not on the commit tree or the current PASS`, `refuses a whole-spec PASS record with missing required fields or an incompatible verdict`, `refuses verification when no commit is supplied`); `packages/plugin-backlog/test/implementation.test.ts` selection refusals.

### WF-07 Automation selection requires verified receipt — met

**Scenarios:**
- A merged plan cannot bypass failed verification

**Evidence:** `packages/plugin-backlog/src/host/implementation.ts` selection requires verified receipt from Host; failed verification skips change and starts no worker, never treats as direct entry; `packages/plugin-backlog/test/implementation.test.ts` (`selects from the fetched remote tree and reports every skip`, `refuses a dispatch the selection excluded or whose receipt expired after it`, `starts direct openspec-apply without a merged proposal or prior receipt`); `packages/plugin-workflows/test/automation-receipt.test.ts` (bad signature/refused receipt); `packages/plugin-backlog/test/implementation-review.test.ts` (direct entry refuses existing plan/failed receipt path via `refuses direct entry when another existing plan already covers the issue`).

### WF-08 Direct-entry receipt verification — met

**Scenarios:**
- A direct implementation verifies its approved plan

**Evidence:** `packages/plugin-backlog/src/host/implementation.ts` archive path obtains/verifies receipt against approved H1 head before archive; `packages/plugin-backlog/test/implementation.test.ts` (`issues the direct-plan H1 receipt in the change worktree so the standard archive gate allows it`, `obtains and records H1 adoption through the workflows Host for a direct or revised plan`, `publishes H2 only through a confirmed preparation and a current integration PASS`, `refuses archive without H1 adoption evidence and the issue closeout plan`); `packages/plugin-workflows/test/automation-receipt.test.ts` (first H1 adoption for revised/direct plan); `packages/plugin-backlog/test/archive-chain-acceptance.test.ts`.

### WF-09 Section review evidence for automation — met

**Scenarios:**
- A settled review covers the current assignment

**Evidence:** `packages/plugin-workflows/src/host/review.ts`, `review-snapshot.ts`, `tasks.ts`, `review-status.ts` retain run/workspace/worktree/change/section/ordinal/revision+digest/covered task ids/settlement/verdict; `packages/plugin-workflows/test/review-snapshot.test.ts` (68 tests; frozen snapshot, section coverage, task inputs); `packages/plugin-workflows/test/tasks.test.ts` (`section selectors`, frozen section submission coverage); `packages/plugin-workflows/test/review-status.test.ts` (assignment status, inputs, verdict); `packages/plugin-workflows/test/review.test.ts` (review records).

### WF-10 Section coverage set — met

**Scenarios:**
- A section includes previously approved tasks

**Evidence:** `tasks.ts`/`review-snapshot.ts`/`review.ts` cover complete checked task set in level-2 section at frozen snapshot, bind ids/texts/artifacts/snapshot, exclude unchecked; `packages/plugin-workflows/test/tasks.test.ts` (`keeps the submitted coverage and refuses a checked task that moved away`, `rejects a frozen section submission that omits a checked task or repeats one`, `is checked only while the live task is checked`, `matches the delegation engine id and parses checked tasks in file order`); `packages/plugin-workflows/test/review-snapshot.test.ts` (68 tests, snapshot/inputs); `packages/plugin-workflows/test/review-status.test.ts` (complete current checked set); `packages/plugin-backlog/test/implementation.test.ts` (`refuses a current PASS that never covered a dispatched task`).

### WF-11 Automation section PASS assignment identity — met

**Scenarios:**
- A different run reviewed the same tasks

**Evidence:** `packages/plugin-workflows/src/host/review-status.ts` `assignmentReviewStatus` and dispatch identity (change, section, heading ordinal, worktree, assigned task ids, starting revision); `packages/plugin-workflows/test/review-status.test.ts` (wrong worktree, wrong starting revision, another assigned id, another run, grown checked set, FINDINGS/ERROR, whole-spec/changed-input/task checks); `packages/plugin-backlog/test/implementation.test.ts` (`reads status from the worktree the dispatch assigned, never the list index`, `binds the lane wait to the recorded dispatch tasks and assignment-aware review status`); `packages/plugin-backlog/test/implementation-review.test.ts` (`keeps a new assignment PENDING for an old PASS before and after pruneRuns`).

### WF-12 Current section PASS conditions — met

**Scenarios:**
- An earlier assignment has a PASS for the same section
- The dispatched worktree is missing

**Evidence:** `review-status.ts` checks recorded worktree exists/current inputs verifiable, run belongs to current assignment, change/section/ordinal match; `packages/plugin-workflows/test/review-status.test.ts` (current PASS, wrong worktree/revision/assigned id/run, grown checked set, FINDINGS/ERROR); `packages/plugin-backlog/test/implementation.test.ts` (`completes only when every started lane has a current PASS`, `never completes a section with the PASS of its earlier checked work`, `binds the lane wait to the recorded dispatch tasks and assignment-aware review status`); `packages/plugin-backlog/test/implementation-review.test.ts` (previous PASS run rejected).

### WF-13 Section PASS coverage conditions — met

**Scenarios:**
- A dispatched task remains unchecked or disappears

**Evidence:** `review-status.ts` requires assigned tasks exist/checked, recorded coverage equals complete current checked set including assigned, reviewed revision/digest match, no later invalidation; `packages/plugin-workflows/test/review-status.test.ts` (coverage/condition tests); `packages/plugin-workflows/test/tasks.test.ts` (frozen section coverage); `packages/plugin-backlog/test/implementation.test.ts` (`waits on partial coverage and stops on FINDINGS or ERROR`, `refuses a current PASS that never covered a dispatched task`, `refuses to publish a task review that is missing, partial, or not a PASS`); `packages/plugin-backlog/test/implementation.test.ts` (`refuses publication when integrated inputs no longer match the reviewed evidence`).

### WF-14 Section review evidence prohibitions — met

**Scenarios:**
- A historical PASS has no coverage field
- Coverage omits a dispatched task
- Coverage omits another checked task
- The checked task set changes after review
- The reviewed inputs change without changing task ids

**Evidence:** `review-status.ts` never infers coverage from current list/assignment title/earlier verdict; requires explicit covered set and current inputs; `packages/plugin-workflows/test/review-status.test.ts` (missing coverage, omitted assigned/checked task, changed task set, stale digest, unsettled run); `packages/plugin-workflows/test/review-snapshot.test.ts` (frozen snapshot/task texts); `packages/plugin-workflows/test/review.test.ts` (historical records); `packages/plugin-backlog/test/implementation.test.ts` (`refuses a current PASS that never covered a dispatched task`, `never completes a section with the PASS of its earlier checked work`).

### WF-15 Current section findings and error visibility — met

**Scenarios:**
- A later review is unsettled
- A later review has findings or an error

**Evidence:** `review-status.ts` exposes current pending/FINDINGS/ERROR and never falls back to earlier PASS; `packages/plugin-workflows/test/review-status.test.ts` (pending review, FINDINGS, ERROR, earlier PASS not current); `packages/plugin-workflows/test/review.test.ts` (settlement/verdict); `packages/plugin-backlog/test/implementation.test.ts` (`waits on pending lanes and stops on FINDINGS or ERROR`, `stops publication after the lane status reported FINDINGS`, `refuses to publish while the dispatched lane worktree holds FINDINGS`, `waits on partial coverage and stops on FINDINGS or ERROR`).

### WF-16 Section review unit boundary — met

**Scenarios:**
- A task outside a section retains its review unit

**Evidence:** `tasks.ts`/`review.ts` keep tasks outside resolvable level-2 sections as individual task-review units, unchanged queue/retry/settlement/approval; `packages/plugin-workflows/test/tasks.test.ts` (`section selectors`: unnumbered headings, record id, unknown section/no checked task); `packages/plugin-workflows/test/review.test.ts`/`review-snapshot.test.ts`/`review-resume.test.ts`/`review-restart.test.ts` (existing behavior); `packages/plugin-backlog/test/implementation-review.test.ts` (`dispatches individual tasks outside sections alongside their section with unique lane ids`); `packages/plugin-workflows/test/acceptance.test.ts`.

### WF-17 Read-only review status for automation — met

**Scenarios:**
- Automation reads a settled section review
- Integration status is read before archive

**Evidence:** `packages/plugin-workflows/src/host/review-status.ts` + `index.ts` expose read-only status per assignment (run id, revision, digest, coverage, settlement, verdict, applicability); `packages/plugin-workflows/test/review-status.test.ts` (settled section review, integration status before archive, pending/missing/stale, no writes); `packages/plugin-backlog/test/plugin.test.ts` (service adapter wiring/refusal); `packages/plugin-backlog/test/implementation.test.ts` (`completes only when every started lane has a current PASS`, `publishes H2 only through a confirmed preparation and a current integration PASS`); `packages/plugin-workflows/test/integration-readiness.test.ts`.

### WF-18 Status reads bind recorded assignments — met

**Scenarios:**
- A filtered status request preserves assignment identity
- A pending review remains pending
- Missing evidence remains missing

**Evidence:** `review-status.ts`/`implementation.ts` use recorded dispatch assignment and run identity, never filtered-list position; distinguish missing/stale/incomplete/unverifiable from current PASS and preserve FINDINGS/ERROR; `packages/plugin-workflows/test/review-status.test.ts` (filtered request, pending review, missing evidence, wrong run/worktree, coverage); `packages/plugin-backlog/test/implementation.test.ts` (`reads status from the worktree the dispatch assigned, never the list index`, `binds the lane wait to the recorded dispatch tasks and assignment-aware review status`); `packages/plugin-backlog/test/implementation-review.test.ts` (`keeps a new assignment PENDING for an old PASS before and after pruneRuns`).

### WF-19 Authoritative review evidence boundary — met

**Scenarios:**
- A journal entry cannot establish a PASS

**Evidence:** `review-status.ts`/`review-store` consume engine run records and authenticated evidence; journal/claims/worker reports/comments cannot establish PASS; `packages/plugin-workflows/test/review-status.test.ts` (engine records authoritative, missing evidence, no repair); `packages/plugin-workflows/test/gates.test.ts` (text claim refused); `packages/plugin-workflows/test/review-store.test.ts`/`review.test.ts` (run record authority); `packages/plugin-backlog/test/implementation.test.ts` (`refuses to publish a task review that is missing, partial, or not a PASS`, `completes only when every started lane has a current PASS`); `packages/plugin-backlog/test/state.test.ts` (journal records identities only).

### WF-20 Read-only status side effects — met

**Scenarios:**
- Repeated polling changes no evidence

**Evidence:** `review-status.ts` read-only; no start/retry/settle/adopt/autostart, no record/receipt/gate changes; `packages/plugin-workflows/test/review-status.test.ts` (repeated reads leave evidence/gates/autostart unchanged; read-only checks); `packages/plugin-workflows/test/automation-receipt.test.ts` (`writes nothing` verification tests); `packages/plugin-backlog/test/implementation.test.ts` (status/read shell never writes); `packages/plugin-backlog/test/acceptance.md` historical targeted run note (22 passed).

### WF-21 Pre-execute archive gate — met

**Scenarios:**
- Archive is refused
- No intake run
- Stale review blocks archive
- Stale integration review blocks archive
- Adopted change archives
- Receipt survives pruning
- Archive is allowed
- Text claim is refused
- Separator cannot hide an unparsed archive
- Quoted or compound archive move is refused
- A quoted or commented mention is refused
- A commit message is data
- The documented archive form stays gated
- An evaluated message value is not data
- A wrapper's positional argument is not data
- A git alias is not a verified pair
- An escaped quote does not start a data mask
- A parenthesized subexpression is not a non-archive command
- Prose data does not hide an executable archive
- A readable non-archive OpenSpec command is allowed
- A non-archive OpenSpec exemption cannot hide an archive
- Benign compound command is not an archive
- A matching automation receipt is accepted
- A receipt for an older plan is refused

**Evidence:** `packages/plugin-workflows/src/host/gates.ts`/`owned-gates.ts`/`archive-authorization.ts`/`command-parse` and `automation-receipt.ts` implement pre-execute archive gate: required review/intake/receipt/whole-spec+integration PASS, HMAC receipt/digest A/B compare, parser refusals for compounds/quoted/commented/aliases/substitutions, prose `-m`/`--message`/`--body` data masks, non-archive OpenSpec command exemptions, text claim refusal, and trusted audit; `packages/plugin-workflows/test/owned-gates.test.ts` (102 tests), `packages/plugin-workflows/test/gates.test.ts` (61 tests), `packages/plugin-workflows/test/command-parse.test.ts` (36 tests), `packages/plugin-workflows/test/archive-authorization.test.ts` (13 tests including agent archive conformance/stale/missing integration), `packages/plugin-workflows/test/automation-receipt.test.ts` (`allows the A/A pair and refuses the A/B pair with the same green evidence`, `refuses the archive and leaves the branch, change, and integration record unchanged`), `packages/plugin-workflows/test/adoption.test.ts` (receipt survives pruning, forged adoption refused), `packages/plugin-workflows/test/review-status.test.ts`, `packages/plugin-backlog/test/archive-chain-acceptance.test.ts` (clean archive/base update/unarchive chain).

## Discrepancies, resolutions, and limits

1. **Integration-state extension of the job registry (not a defect in this change).** BA-01 and BA-03
   name the original four job kinds and their defaults. The integrated tree also accepts the `release`,
   `dependency-update`, `tokenomics`, and `performance-tuning` kinds added by concurrently active changes
   (`add-dependency-update-automation`, `add-tokenomics-automation`, `add-performance-tuning-automation`).
   The four `add-backlog-automation` kinds remain supported, unknown kinds are refused with the accepted
   kinds, and the original default schedules are unchanged. The `config.test.ts` case
   `loads release, dependency-update, and tokenomics together with all six supported kinds` confirms the
   integrated set. This is an authorized delta extension from the other active changes, not a backlog
   automation conformance gap.
2. **Pre-existing lint formatting drift blocks `pnpm check` (task 10.1 remains open).** On the base
   revision `d2354bea0`, `pnpm gen` and `pnpm build` produce no tracked diff, `pnpm typecheck` passes,
   `openspec validate add-backlog-automation --strict` passes, and the package/integration tests pass.
   However, `pnpm check` exits 1 at `biome check .` because four files outside this change's acceptance
   scope have pre-existing formatting drift:
   `packages/plugin-backlog/test/change-worktree-evidence.test.ts`,
   `packages/plugin-workflows/src/host/retired-roots.ts`,
   `packages/plugin-workflows/test/acceptance.test.ts`, and
   `packages/plugin-workflows/test/review-host.test.ts`.
   Per the lead's scope instruction those files were left unmodified in the committed tree, so task
   10.1 is not ticked; the remaining generated-output, validation, acceptance, regression, and
   conformance checks are recorded in [acceptance.md](acceptance.md).
3. **No requirement or scenario discrepancy remained in `add-backlog-automation` scope.** All 165
   requirements and 423 scenarios across `backlog-automation`, `session-retro`, and `workflows` are
   mapped above to production code paths and executed tests/checks. The acceptance evidence is recorded
   on the integrated revision `d2354bea0` and the docs-only evidence commit described in
   [acceptance.md](acceptance.md).
4. **External-services and deployment boundary.** Acceptance used the existing test seams:
   throwaway OpenSpec Git repositories, dedicated throwaway automation clones, temporary `DSH_HOME`,
   and fake `gh` command / GitHub API / session / GitHub App boundaries. No live GitHub App
   installation, network write, Desktop profile, or `~/.dsh` was used, and the fake boundaries do not
   substitute for live GitHub behaviour. Before lifting the activation hold the owner still must:
   close issue #55 (the four #55 regressions are green in the recorded suites); install the GitHub App
   with the documented permissions and store its private key in the profile secret; configure the
   machine-local registry and verify the nine workflow labels; confirm repository protection permits
   the standing H1 approval to remain effective for the verified archive-only H2; verify the single
   designated scheduling machine; and explicitly enable the rows and run bootstrap from the main
   checkout. `dsh-studio-backlog` remains `disabled: true` in `packages/setup/defaults.yml` and its
   generated patch. The historical live-Host retrospective acceptance in [acceptance.md](acceptance.md)
   used the pinned supported DSH CLI and remains the recorded live-host evidence for 10.4; the
   retrospective publisher is additionally exercised in the isolated suites on this revision.
