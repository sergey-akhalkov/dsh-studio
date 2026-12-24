# Tasks

## 1. Feasibility gate

- [x] 1.1 Prove in an isolated DSH profile that the stock goal-round driver and old supervisor can be excluded while Goal Service, `/goal`, goal tools, and Agent Loop remain functional. Record effective composition.
- [x] 1.2 Prove controller-initiated goal rounds retain native attribution, session journaling, revision checks, and owner authority. Demonstrate that model proposals cannot bypass completion or blocker validation.
- [x] 1.3 Restart Host with an unloaded unfinished session. Prove discovery and automatic continuation without opening the session or sending an owner message.
- [x] 1.4 Inject crashes before and after admission, including before admission acknowledgement. Prove one live claim per revision, no duplicate admission per attempt, and durable Stop precedence.
- [x] 1.5 Prove a safe path past the technical DSH round ceiling within owner constraints. Record DSH version, commands, observations, and pass/fail for every probe.
- [x] 1.6 Gate production implementation on these results. For unsupported capabilities, document the minimum DSH extension and compatibility impact or return to design.
  - Gate passed: the unsupported gaps are now implemented in production: `/goal` output carries the read-only execution-state/next-attempt/owner-action extension through the public command service; the shipped controller mounts independent completion/blocker evaluator services on the read-only `goal-evaluator` preset and owner-configured dependency probes; `validate:composition` proves the target composition on DSH 0.2.2-rc.2. Evidence is recorded in `feasibility.md`.

## 2. Minimal controller core

- [x] 2.1 Create the Goal Controller Host package with six states and one ordered decision function. Test state transitions and the unfinished-goal invariant.
- [x] 2.2 Persist revision-bound execution state, attempt identity, admission, lease, next due time, blocker, and last decision on the owning session.
- [x] 2.3 Claim and persist intent before dispatch, record admission, and reconcile attempts against session history. Allow successive rounds without overlapping live claims.
- [x] 2.4 Route startup, events, and periodic reconciliation through the same decision function. Recover missing auxiliary state and lost notifications from authoritative data.
- [x] 2.5 Project execution state onto Goal Service phases and existing `/goal` status, including next attempt or required owner action. Keep status reads side-effect free.
  - Done: the controller decorates the existing native `/goal` command result (no duplicate registration) with `Execution: <STATE>`, `Next automatic attempt: <ISO>` for `RETRY_WAIT`, `Attempt due: <ISO>` for due `READY`, and `Required owner action: <action>` for `WAITING_USER`. `goal_status_retry_wait` proves the real command dispatcher during `RETRY_WAIT`; `synthetic_local_owner_mfa` proves `WAITING_USER` plus required owner action. Status projection reads the durable record without mutation or a new turn. A future DSH native command-status hook can replace the documented `execute` shim.

## 3. Continuation policy

- [x] 3.1 Cover round endings, max-tokens, internal cancellation, queue/prompt rejection, persistence failures, worker errors, and unknown causes with table-driven decision tests.
- [x] 3.2 Implement bounded backoff with periodic retry at the cap, known quota resets, context recovery, and external waits without unnecessary model calls.
- [x] 3.3 Inspect actual progress after repeated failures. Supply objective, criteria, revision, attempt, evidence, failed approach, and concrete next action in each wake.
- [x] 3.4 Remove terminal resume, recovery, extension, review, and no-effect budgets. Apply the proven round-ceiling strategy while enforcing owner spending and permission limits.

## 4. Blockers, verification, and owner control

- [x] 4.1 Validate structured owner-only proposals against allowed categories, concrete action, evidence, alternatives checked, and all remaining work. Reject unsupported claims and continue diagnosis.
- [x] 4.2 Continue independent work and use reversible in-scope defaults for technical questions. Enter WAITING_USER only when all remaining work requires the proven owner action.
- [x] 4.3 Suppress model rounds while waiting. Re-evaluate on owner input or observed resolution and resume automatically when cleared. Test insufficient replies and unresolved dependencies.
- [x] 4.4 Preserve the objective and acceptance criteria per revision. Verify completion proposals using current mechanical or Workflows evidence and bounded independent semantic checks where needed.
  - Done: the shipped controller provides `goalControllerVerifier`, which reuses current mechanical/Workflows verification and sends only current non-mechanical `assessment`/`check` criteria to a fresh-context read-only subagent on the mounted `goal-evaluator` preset. Refusal becomes corrective work; unavailable, timeout, or malformed output retries; mechanical missing evidence cannot be overridden. `independent_semantic_verification` and package runtime/services tests verify refusal and recovery.
- [x] 4.5 Turn unmet criteria into corrective work and unavailable or malformed verification into retry. Test false completion, stale evidence, scope expansion, and verified completion.
- [x] 4.6 Persist owner pause and UI Stop, honor clear and explicit resume, and invalidate stale attempts and verification on edit. Test races during dispatch, recovery, and verification.
- [x] 4.7 Mount a production independent owner-dependency confirmation source and resolution observer, and verify unconfirmed rejection, confirmed dependency, and automatic continuation through the installed setup.
  - Done: the shipped controller provides `goalControllerBlockerVerifier` (fresh-context read-only `goal-evaluator` reviewer) and `goalControllerBlockerResolver` (owner-configured OS probes without a shell; exit 0 = resolved, non-zero = unresolved, spawn/timeout = unknown). Unconfirmed/refused/unavailable proposals are rejected by core/runtime tests and the services suite; `installed_setup_owner_mfa` installs the packed setup and proves confirmed dependency, waiting without model rounds, probe-observed local approval without a notification, automatic continuation, and verified completion.

## 5. Single wake ownership

- [x] 5.1 Make controller dispatch the sole automatic goal-round start path. Route Workflows, workers, Loop Guard, and checkpoints through evaluation notifications while preserving running-turn interruption and non-goal behavior.
- [x] 5.2 Treat checkpoint done and model completion or blocker updates as proposals. Preserve Workflows checks and prevent model mutations from bypassing owner controls.
- [x] 5.3 Retire supervisor holds, question assumptions, and mandatory blocker reviews from goal execution. Preserve checkpoint progress evidence and align session guidance.
- [x] 5.4 Race worker completion, guard reset, timer, and round-end notifications. Assert one automatic starter and rejection of stale notifications.

## 6. Composition, migration, and rollback

- [x] 6.1 Perform the single activation switch when every prerequisite passes: update setup defaults and generated artifacts to enable the controller, disable the stock goal-round driver, run legacy continuity with `supervise: false` while preserving Workflows/checkpoint, flip the composition validator expected mode from baseline to target, and verify the installed setup. Until then metadata, docs, and isolated proofs may be prepared, but the previous verified composition remains the shipped default.
  - Done: `packages/setup/defaults.yml` now enables `dsh-studio-goal-controller` with production provider defaults, disables `goal-round-driver`, sets `dsh-studio-goal-continuity` `supervise: false`, and generated artifacts were refreshed with `pnpm gen`. `EXPECTED_GOAL_COMPOSITION` is `target`; `pnpm validate:composition` passes on DSH 0.2.2-rc.2 with Workflows and checkpoint retained. Rollback remains a version downgrade.
- [x] 6.2 Upgrade existing active, technically blocked, paused, edited, and completed goals. Preserve history, owner decisions, and constraints without trusting legacy local holds or grants.
- [x] 6.3 Rehearse version downgrade and verify restoration of the previous driver and supervisor with session history and owner data intact.
- [x] 6.4 Align affected goal-continuity, work-checkpoints, and session-guidance deltas with the controller contract and recorded feasibility findings.

## 7. Fault-injection acceptance

- [x] 7.1 Exercise a real isolated DSH loop through 100 intermediate answers, 50 transient provider failures, and every former internal limit. Verify automatic progress after recovery.
- [x] 7.2 Inject queue rejection, context exhaustion, lost round-end events, worker failures, repeated guard resets, false done, and verifier outages. Assert retry or corrective work and eventual verified completion.
- [x] 7.3 Restart before dispatch, after admission, and after an external side effect. Verify no lost obligation, duplicate admitted attempt, or blind repetition of an uncertain irreversible action.
- [x] 7.4 Race owner Stop and objective edits against recovery and verification. Restart Host and verify no unauthorized wake or stale completion.
- [x] 7.5 Run a reachable goal end to end with zero manual continue, resume, or extension messages. Verify all criteria pass and no further rounds start.
- [x] 7.6 Exercise a synthetic/local owner-only login/MFA dependency as the final remaining step. Verify the exact request, no model rounds while unresolved, automatic continuation after the owner completes the local action, and verified completion.
  - Owner decision (2026-12-18): replace the real external login/MFA acceptance with a synthetic/local owner-only login/MFA scenario. Product behavior still recognizes genuine owner-only blockers; only this acceptance dependency is synthetic/local.
  - Done: `synthetic_local_owner_mfa` and `installed_setup_owner_mfa` run with production services (no test providers). The installed-setup scenario accepts the exact MFA request through the independent evaluator, stays `WAITING_USER` with no second model round, observes the local owner approval through the configured probe without a `dependency-cleared` notification, resumes automatically, and completes with verified evidence.
- [x] 7.7 Record reproducible commands, DSH version, sanitized session evidence, and outcomes. Run scoped checks, pnpm check, pnpm gen:check, pnpm validate:repo, and pnpm validate:composition.
  - DSH 0.2.2-rc.2 full isolated acceptance: 16/16 scenarios passed (including production semantic verification, synthetic/local owner MFA, installed-setup path, real command-dispatcher status, crashes, fault injection, stress, and downgrade). Scoped package tests: 189 passed across the eight affected suites (core/runtime/services/validator/setup-release/workflows-setup and both load-sensitive workflow suites rerun alone). Full `pnpm check` ran through static checks, build and 10,391 passing tests; its six failures were two stale baseline expectations (updated and rerun green) and four load-sensitive timing tests that passed on isolated rerun at the same pool. `pnpm gen:check`, `pnpm validate:repo`, and target-mode `pnpm validate:composition` pass; closure evidence is recorded in `feasibility.md`.
