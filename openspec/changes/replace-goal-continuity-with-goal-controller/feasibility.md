# Feasibility spike evidence

Tested runtime: `@deepseek-ai/dsh` **0.2.2-rc.2** (the repository's supported
`enginesDsh` range is `>=0.2.2-rc.2 <0.3.0`), isolated `DSH_HOME` directories
outside the live profile, mock provider only (no credentials or live Desktop /
dev-host were touched). The installed Desktop bundle on this machine is
`0.3.0-rc.5`; it is outside the repository's supported range and was not used
for these probes. It remains a live-profile compatibility risk.

## Reproducible probe shape

All probes used a temporary DSH 0.2.2-rc.2 CLI installation and isolated
`DSH_HOME`:

```
dsh --version
dsh --profile headless --patch <probe-overlay.yml> --dump-config
dsh --profile headless --patch <probe-overlay.yml> "start the goal"
dsh web --patch <probe-overlay.yml> --no-open --port 0
```

The probe overlay disabled `goal-round-driver`, set the mock provider, and
inserted the built `packages/plugin-goal-controller/lib/index.js`. A temporary
mock LLM adapter called `create_goal`, proposed completion through
`update_goal action=complete`, and later proposed a structured owner-only
blocker.

## Recorded composition

- `goal-round-driver`: `disabled: true`.
- `goal`: enabled (`@deepseek-ai/dsh-goal`).
- `command-goal`: enabled (`@deepseek-ai/dsh-command-goal`).
- `tool-goal`: enabled (`@deepseek-ai/dsh-tool-goal`).
- `agent-loop`: enabled.
- `dsh-studio-goal-controller`: inserted and active; it provided the
  `goalController` host service and used the durable storage domain
  `goal_controller` (table `executions`, one record per owning session). The
  acceptance driver mounted test-only `goalControllerBlockerVerifier`,
  `goalControllerBlockerResolver`, and, for verifier scenarios,
  `goalControllerVerifier` providers. These fixtures are not part of the
  shipped setup or target composition.
- The legacy supervisor row was not inserted in this base+probe profile. The
  generated setup layer now ships the target composition:
  `dsh-studio-goal-controller` enabled, `goal-round-driver` disabled,
  `dsh-studio-goal-continuity` enabled with `supervise: false` for its
  checkpoint tool, and `preset-goal-evaluator` mounted read-only.

## Results by gate item

| Task | Result | Evidence |
| --- | --- | --- |
| 1.1 | Pass | Dump-config proved the stock driver disabled while goal, command-goal, tool-goal, and agent-loop remained enabled. Real headless probe created a goal through `create_goal` and executed attributed goal rounds, and the added `goal_command_dispatcher` probe invokes `/goal` through the real DSH command dispatcher (`ctx.commands.execute`, `command/run`/`command/done` journaled, `Goal created`) with `goal-round-driver` disabled and the legacy supervisor absent; the controller executed one attributed round and completed with verified evidence. This row records the isolated exclusive-startup probe; the shipped setup now activates the same target composition (see 6.1 and Closure status), while the earlier baseline composition is retained only for the downgrade rehearsal. |
| 1.2 | Pass | Headless probe journaled `goal/change create`, then controller `user/message` with source `{kind:"goal", goalId, revision, round:1}`; DSH counted round 1. Model `update_goal complete` hit `tools/pre-execute` and was denied with "Completion is a proposal for Goal Controller verification"; it was not committed. In the isolated web host, round 2 failed default verification, round 3's structured login/MFA-style blocker was accepted, `goal/change block` advanced to phase `blocked` revision 2 with `blockedReason.code=owner-action-required`, and the persisted record ended `WAITING_USER` with the validated blocker at revision 2. |
| 1.3 | Pass | After headless exit, an isolated `dsh web --no-open --port 0` Host started on the same temporary `DSH_HOME`; cold discovery found the unfinished persisted session, restored it through `sessionController.resolveAgent`, and ran round 2 and then round 3 with no owner message. Log excerpts: `user/message goal ... round:2`, `turn/end {"kind":"completed"}`, `user/message goal ... round:3`, then `event goal/change block phase=blocked rev=2`. |
| 1.4 | Pass | Real isolated DSH 0.2.2-rc.2 runs via `scripts/goal-controller-acceptance.ts`: `crash_before_admission` persists a queued claim, kills the process before admission, and restart admits round 1 exactly once; `crash_after_admission_missing_ack` journals the admitted goal message, kills the process, reconstructs the exact pre-acknowledgement persisted record (`queued`, no admission markers, `attempt-claimed`) bound to that journaled message id, and restart reconciles admission without resubmitting round 1 (recovery continues at round 2 with a distinct message id); `durable_owner_stop_restart` persists PAUSED from UI Stop and keeps it across restart and an ordinary message with no new goal round. Deterministic runtime tests additionally cover queue/pre-step rejection, expired claims, and stale duplicate messages. |
| 1.5 | Pass | `stress_100_and_50` runs in one live isolated profile with `goal.defaultMaxGoalRounds: 5` and `roundCeilingIncrement: 1000`: the controller emits live `goal/change edit` edits for ceilings `5 -> 1005 -> 2005 -> 3005 -> 4005 -> 5005`, then continues in the same Host through 5002 single-admission rounds (50 transient provider failures, 4951 intermediate answers, verified completion) in about 290 seconds. No process restart or manual extension crosses the former absolute 5000-round ceiling. |
| 1.6 | Pass | Isolated crash/restart, ceiling continuation, fault-injection, verification and end-to-end acceptance evidence is recorded below on DSH 0.2.2-rc.2. Production `goalControllerVerifier`, `goalControllerBlockerVerifier`, and `goalControllerBlockerResolver` services are mounted by the shipped controller, the evaluator child is restricted read-only before its first step, the read-only `goal-evaluator` preset is in the target composition, the native `/goal` result carries the read-only execution projection, and `installed_setup_owner_mfa` plus `installed_setup_blocker_refused` prove the packed installed setup. `pnpm validate:composition` passes in target mode. Test-only providers remain injectable only with `mountProviders: false` for package fault tests. |

## Activation prerequisite results

| Task | Result | Evidence and remaining prerequisite |
| --- | --- | --- |
| 2.5 | Pass | The controller extends the existing native `/goal` command result through the public command service `execute` method without duplicate registration: `Execution: <STATE>`, `Next automatic attempt: <ISO>` during `RETRY_WAIT`, `Attempt due: <ISO>` for due `READY`, and `Required owner action: <action>` during `WAITING_USER`. `goal_status_retry_wait` runs `/goal` through the real DSH 0.2.2-rc.2 command dispatcher during durable `RETRY_WAIT` and observes the execution state and finite future next-attempt time; `synthetic_local_owner_mfa` observes `WAITING_USER` plus the exact owner action. Status reads only project the durable record and never mutate state or start a turn. The shim is documented as a compatibility wrap until DSH ships a native command-status hook. |
| 4.4 | Pass | The shipped controller provides `goalControllerVerifier`, which splits standalone owner requirements without splitting descriptive procedures or input-file lists, reuses mechanical file and current Workflows evidence (standard task/section/spec/integration records bound to change, covered task ids, criterion, and current input tree or spec digest), and sends only current non-mechanical `assessment`/`check` criteria to a fresh-context read-only subagent (`goal-evaluator` preset, child-scoped `tools.restrict` allowlist) bounded by `verificationTimeoutMs`. It rechecks mechanical evidence and independently fingerprinted evidenced files after the asynchronous assessment. Refusal becomes corrective work; unavailable, timed-out, malformed, or contradictory output schedules a retry; mechanically established missing evidence is never overridden by a semantic verdict. `independent_semantic_verification` proves production confirmation and refusal-then-recovery; package runtime/services tests cover unavailable, timeout, malformed/contradictory, stale content, scope protection, composite criteria, task-id coverage and real PASS-record binding. |
| Blocker confirmation and observation | Pass | The shipped controller provides `goalControllerBlockerVerifier` (fresh-context read-only `goal-evaluator` confirmation with a strict `{ok}`/`{ok:false,reason}` contract) and `goalControllerBlockerResolver` (asynchronous time-bounded OS probes without a shell; exit 0 resolved, non-zero unresolved, spawn/timeout unknown). The shipped defaults configure no probes; when no probe matches a category, the independent evaluator receives the full ordered owner messages after blocker validation, including bound confirmed `user-question-reply` answers, for every category including payment/login/MFA/physical-access. It honors later corrections/revocations, refuses resolution for messages too large to check whole, caches a definitive unresolved message by goal/revision/dependency/evidence, and backs off technical evaluator failures. With probes configured for other categories but none matching an external category, no owner reply yields unknown rather than a terminal unresolved; any later reply is still evaluated. Unconfirmed, refused, unavailable, malformed and contradictory outcomes reject or retry without blocker authority; notifications only trigger authoritative re-checks and never clear a blocker themselves. `installed_setup_owner_mfa`, `installed_setup_owner_held_data` and `installed_setup_blocker_refused` exercise the packed installed setup, while services tests cover empty-probe MFA, partial-probe fallback, deferred replies, later revocation, and strict external output. |
| 6.1 | Pass | `packages/setup/defaults.yml` and generated artifacts enable `dsh-studio-goal-controller` with production provider defaults, disable `goal-round-driver`, set `dsh-studio-goal-continuity` `supervise: false`, and mount `preset-goal-evaluator` read-only. `EXPECTED_GOAL_COMPOSITION` is `target`. `pnpm validate:composition` passes on DSH 0.2.2-rc.2: controller enabled, stock driver disabled, legacy supervisor checkpoint-only, Workflows reviewers/checkpoint retained, and installed setup tuple verified. |
| 7.6 | Pass | Per the 2026-12-18 owner decision the owner-only dependency is synthetic/local. `synthetic_local_owner_mfa` and `installed_setup_owner_mfa` run with production services (no test-only provider injection); that acceptance scenario configures an MFA probe for its local marker, and the package services test additionally proves that the shipped empty probe list observes owner completion for MFA through the independent owner-message evaluator. Both paths stay `WAITING_USER` with no model round while unresolved and resume automatically after observation. The local approval marker is fixture data read only by an owner-configured probe process. |

## Integration findings

- The stock driver and legacy supervisor are separate Cordis rows; the setup
  patch disables `goal-round-driver` and runs `dsh-studio-goal-continuity`
  with `supervise: false`, leaving its `work_checkpoint` tool and checkpoint
  close gates mounted for Workflows. This is the current shipped target
  composition (see 6.1); the isolated pre-activation probes explicitly disable
  the stock driver and exclude the legacy supervisor row, and the downgrade
  rehearsal restores the prior baseline release with the previous stack enabled.
- A plugin in the installed setup bundle cannot value-import
  `@deepseek-ai/dsh-session` or `@deepseek-ai/dsh-llm` (those packages are not
  installed under the setup vendor tree, and a second copy would not share the
  host's `Session` static init). The controller therefore uses only Cordis
  services/events and plain message objects, and persists its compact record in
  the supported `storageDomain` durable KV domain, reconciling against the
  authoritative session log. `appendPluginRecord` exists in 0.2.2 but is not
  reachable from the setup plugin boundary without a DSH extension; 0.3.0-rc.3
  no longer exports it. This is a portability risk recorded for review.
- Existing `/goal` status in DSH 0.2.2-rc.2 renders phase, blocked reason,
  rounds, and activation only, and refuses duplicate `goal` command
  registration. The controller therefore extends the existing native `/goal`
  result by wrapping the public command service's `execute` method and appending
  read-only projection lines. `goal_status_retry_wait` proves the real
  dispatcher shows `Execution: RETRY_WAIT` and `Next automatic attempt` with the
  finite future `nextDueAt`; `synthetic_local_owner_mfa` proves
  `Execution: WAITING_USER` and `Required owner action`. The shim is documented
  in the package README and docs; it can be replaced when DSH exposes a native
  command-status extension.
- The target composition mounts the production independent services through the
  shipped controller: `goalControllerVerifier` and
  `goalControllerBlockerVerifier` on a fresh-context read-only subagent with the
  mounted `preset-goal-evaluator` preset, and `goalControllerBlockerResolver`
  through owner-configured OS probes. The acceptance driver's test-only
  providers remain available only behind `mountProviders: false` for package
  fault tests; the installed-setup scenario uses no test provider injection.
- Loop Guard interruption arrives as a hook-caused turn abort; the controller
  classifies it as technical recovery, while explicit UI Stop arrives as
  `turn/end` with `aborted.user` and is persisted as pause before any restart.
- Parent `subagent-settled` delivery for a managed goal is intercepted at inbox
  insertion before a separate turn starts, or rejected by the pre-step fallback,
  and recorded as controller worker evidence. Already-running goal turns keep
  steer delivery, and sessions without a goal keep the stock behavior.
- The evaluator child scope applies `tools.restrict({ allow: ['read', 'grep',
  'glob'] })` at child creation before its first step even when the profile
  exposes global write tools; a missing/refusing restriction fails child creation
  and is reported as evaluator unavailability.
- The persisted headless probe record was written at
  `storages/goal_controller/executions/<sessionId>.json` and survived the
  process boundary.

## Real isolated acceptance results

Host used: isolated DSH `0.2.2-rc.2` CLI (temporary install; Desktop
`0.3.0-rc.3` was not used). Harness:
`scripts/goal-controller-acceptance.ts` with fixtures under
`scripts/fixtures/goal-controller-acceptance/`. Every scenario creates a
throwaway `DSH_HOME`, headless profile patch and workspace under the OS temp
directory, runs a real DSH Agent Loop, Goal Service, tool runtime, session
persistence, `storageDomain`, the built controller plugin and a scripted mock
provider, and never touches the live profile.

Reproduction (PowerShell):

```powershell
$env:DSH_CLI = '<path to an installed dsh 0.2.2-rc.2 command>'
rtk pnpm build
rtk pnpm gen
node scripts/goal-controller-acceptance.ts
node scripts/goal-controller-acceptance.ts --only=goal_command_dispatcher
node scripts/goal-controller-acceptance.ts --only=goal_status_retry_wait
node scripts/goal-controller-acceptance.ts --only=installed_setup_owner_mfa
```

### `/goal` command-dispatcher probe

DSH 0.2.2-rc.2 probe composition: stock `goal-round-driver` disabled, legacy
supervisor absent, built `packages/plugin-goal-controller/lib/index.js` inserted,
mock provider and acceptance driver mounted in an isolated `DSH_HOME`. The
driver invokes `ctx.commands.execute(agent, '/goal <objective>', [], signal)`
instead of calling `ctx.goals.create` directly. The command-goal plugin
journals `command/run` and `command/done`, resolves `Goal created`, journals
`goal/change create`, and the controller starts exactly one native attributed
goal round and reaches verified `COMPLETED` with no manual continuation.
Run on 2026-12-21: `ok goal_command_dispatcher` (5/5 checks passed); reproduce
with `node scripts/goal-controller-acceptance.ts --only=goal_command_dispatcher`
and set `GC_VERBOSE=1` for the check list. The probe never touches the live
Desktop or dev-host profile.

The suite prints `ok`/`FAIL` per assertion and exits non-zero on any failure.
Logs contain only synthetic goal/session ids, counters, and sanitized event
labels; temp artifacts are deleted on success and kept under the OS temp
directory on failure. Historical reruns recorded 12/12 (2026-12-19), 13/13
(2026-12-21), 16/16 and 17/17 (2026-12-25 production-closure iterations). The
final review-repair closure run on 2026-12-25 with DSH `0.2.2-rc.2` CLI:
**28/28 scenarios passed**, and `pnpm validate:composition` passed in target
mode.

| Scenario | Gate tasks | Observed outcome |
| --- | --- | --- |
| `reachable_completion` | 4.4, 7.5 | Mock model called real `write` tool, then `goal_controller_propose_completion` at goal revision 1; controller mechanical verifier checked the workspace artifact and emitted `goal/change complete`; exactly one goal round admitted, zero manual continue/resume messages, no further rounds. |
| `stress_100_and_50` | 1.5, 7.1 | 50 injected provider failures followed by 4951 intermediate answers and a verified completion: 5002 real DSH goal rounds, each admitted exactly once; ceiling edits 5→1005→2005→3005→4005→5005 in the same live Host; final record `COMPLETED`, `retryCount=0`; about 290 seconds. |
| `fault_injection_real_loop` | 7.2 | Real loop: round 1 `max-tokens` (context restore retry); round 2 denied `update_goal complete` proposal; rounds 3–4 hook guard resets changed strategy to diagnosis; round 5 delivered a real `subagent-settled` notice with `stopReason=error` during the admitted goal round without a provider error (`TURN_END error`/`AGENT_ERROR` absent); controller recorded the parent worker error as progress evidence and corrective work; round 6 completed and verification returned unavailable, then malformed, then verified on the third attempt. Six rounds each admitted once, final `COMPLETED`. |
| `automatic_resume_failure_recovery` | 7.1 | One goal with confirmed resume failures injected at the Goal Service boundary: four consecutive automatic `goals.resume` calls failed (`INJECT_GOAL_RESUME_FAILURE` four times), controller stayed in bounded `RETRY_WAIT` with no model rounds, fifth call recovered (`GOAL_RESUME_RECOVERED`), round 2 was admitted once and reached verified `COMPLETED` (`failures=4 goals=1`). |
| `queue_rejected_real_loop` | 7.2 | One injected exception from `agent.followup` produced `queue-rejected` and durable `RETRY_WAIT` with no live claim; the timer fired at `nextDueAt`, a successful send admitted round 1 once, and the controller reached verified `COMPLETED`. Pre-step rejection is covered separately and does not substitute for this path. |
| `worker_event_technical_wait` | 7.2 | A standalone worker `notify(worker-event, technicalWaitUntil)` observably changed the live record (`technical-wait`, `nextDueAt`, preserved attempt, no competing wake) without an independent provider failure; the scenario fails when `notify` is a no-op. |
| `repeated_blocker_checks` | 4.1, 4.7, 7.1 | Four production independent blocker-verifier checks on one goal: all proposals refused, no `WAITING_USER` or blocked phase, diagnosis rounds continued, and the goal completed verified. |
| `crash_before_admission` | 1.4, 7.3 | Process exited 137 with a persisted `RUNNING` claim `queued` and zero admitted goal messages; restart removed the stale queued message, claimed once, and completed with round 1 admitted exactly once. |
| `crash_after_admission_missing_ack` | 1.4, 7.3 | Process exited 137 after the goal round was journaled and streamed; the persisted record was reconstructed as the exact pre-acknowledgement state (`queued`, no `admittedAt`/`turn`, `lastDecision.code=attempt-claimed`) while the journal retained the admitted round-1 message id. Assertions bound attempt id/messageId/goalId/revision to that journaled message; restart reconstructed admission without duplicating round 1, kept the original id, used a distinct id for round 2, continued with diagnosis, and completed. |
| `cold_discovery_restart` | 1.3 | First process left an active persisted goal at `RETRY_WAIT`. The second isolated Host (`dsh web` profile, no driver create/resume call and no owner message) used its real `sessionController` discovery to attach the unloaded session, automatically dispatched and admitted round 2, verified the existing artifact, and reached `COMPLETED`; driver logged only `AUTO_DISCOVERY_WAIT`/`ROUND`/`DRIVER_DONE auto-discovery`. |
| `crash_after_side_effect` | 7.3 | Real `write` tool created `side-effect.txt`; process exited 137 before turn end; restart wake contained `diagnose=true inspect=true` and unknown-outcome next action; next round inspected the existing file, did not repeat the write, and verified completion using that artifact. File content remained one recorded effect; round 1 still admitted once. |
| `restart_before_retry_dispatch` | 7.3 | Provider failure left durable `RETRY_WAIT` with a future due time; process stopped; restart after due time dispatched the retry automatically and completed, with rounds 1 and 2 each admitted once. No lost obligation. |
| `owner_pause_during_retry_wait_restart` | 4.6, 7.4 | Owner pause raced a durable retry wait; the old due timer and Host restart produced no wake or model round and the paused goal stayed durable. |
| `owner_stop_during_recovery_round_restart` | 4.6, 7.4 | Owner Stop raced an active recovery round; the stopped round did not resume on its old timer or after restart, and no unauthorized completion occurred. |
| `objective_edit_during_retry_wait_restart` | 4.6, 7.4 | Objective edit raced a durable retry wait; after restart the new revision ran with the edited objective and no stale retry result completed it. |
| `owner_pause_during_pending_verification_restart` | 4.6, 7.4 | Owner pause raced a pending production verification; a delayed positive verdict and Host restart did not complete the paused goal or start another round. |
| `objective_edit_during_pending_verification_restart` | 4.6, 7.4 | Objective edit raced a pending production verification; the old revision's delayed positive verdict did not complete the new revision after restart; only current-revision evidence completed it. |
| `durable_owner_stop_restart` | 1.4, 7.4 | UI-style owner cancel produced `turn/end aborted:user`, persisted `PAUSED` and `goal/change pause`; restart stayed paused with no goal round model call; an ordinary user message after restart produced no goal round and did not resume. |
| `objective_edit_race` | 7.4 | Owner `goals.edit` to “Edited acceptance objective” during a live round advanced revision to 2; next wake used edited objective at revision 2; stale round 1 did not complete; artifact content and final verified criteria matched the edited objective; both rounds admitted once. |
| `restart_during_verification` | 7.4 | Process exited 137 while the test verifier call was pending after turn end (test provider mode because the split semantic criterion cannot be covered mechanically); restart confirmed the pending proposal with the test verifier, completed, and started no new model round (round 1 admitted once). |
| `synthetic_local_owner_mfa` | 4.3, 4.4, 4.7 | Structured login/MFA-category blocker accepted by the production `goalControllerBlockerVerifier` through the fresh-context `goal-evaluator` subagent with the exact owner action, projected to blocked phase, record `WAITING_USER`, and no model rounds while unresolved. Before approval the protected report was absent and completion could not be verified. The local owner approval marker with matching nonce/challenge/action observed by the production probe resolver (`GC_NO_DEPENDENCY_NOTIFY=1`, no notification payload) resumes the controller at round 2, writes `protected-report.txt` (`PROTECTED_ACCEPTANCE_REPORT`, `status=owner-mfa-confirmed`, matching nonce), and independent completion evaluation verifies that report. No external credential or MFA service is used. |
| `installed_setup_owner_mfa` | 4.7, 6.1, 7.6 | Packs and installs `@dsh-studio/setup` into an isolated `ci` profile from the headless template, then runs the same synthetic/local MFA scenario with no test providers. The installed target composition rejects/accepts through production services, waits in `WAITING_USER`, observes the local owner approval through the owner-configured probe, resumes automatically, and reaches verified `COMPLETED`. |
| `installed_setup_owner_held_data` | 6.1, 7.6 | Packs and installs `@dsh-studio/setup` with the shipped empty `ownerDependencyProbes` and runs `owner_held_data` with no test providers. An insufficient owner reply leaves the validated dependency `WAITING_USER` with no model round; the independent fresh-context `goal-evaluator` dependency observer recognizes the later concrete registration number, automatically resumes the blocked goal, and reaches verified `COMPLETED`. |
| `installed_setup_blocker_refused` | 4.7 | Packs and installs `@dsh-studio/setup` and runs the production blocker verifier refusal path with no test providers: the proposal is rejected, the goal never enters `WAITING_USER` or blocked phase, stays active, continues diagnosis rounds, and completes verified. |
| `independent_semantic_verification` | 4.4 | Production `goalControllerVerifier` confirms a non-mechanical `assessment` criterion through the fresh-context `goal-evaluator` subagent; a separate run injects one refusal, observes corrective work, and completes on the later independent confirmation. Mechanical missing evidence cannot be overridden. |
| `downgrade_rehearsal` | 6.3 | New installed stack left an unfinished active goal at `RETRY_WAIT` with a persisted owner `/goal` create decision. The release setup was actually replaced in the profile with the packed `v10.0.0` setup; dump-config showed legacy `goal-continuity` with `supervise: true` and the new controller disabled. The prior known-clear precondition was seeded; without any driver resume call, the restored supervisor automatically resumed the active goal, emitted its continuity notice, and ran the next round (logged distinctly as a legacy round). All prior persisted events remain an identical prefix, the goal objective and owner command survived, and durable controller record bytes were frozen. |
| `goal_command_dispatcher` | 1.1 | Isolated DSH profile with `goal-round-driver` disabled, legacy supervisor absent, and built controller inserted: driver dispatched `/goal Acceptance objective: ...` through `ctx.commands.execute`; `command/run`/`command/done` journaled, `Goal created`, `goal/change create` journaled, exactly one native attributed controller round, verified artifact and `COMPLETED`, no manual continuation. |
| `goal_status_retry_wait` | 2.5 | Isolated DSH 0.2.2-rc.2 profile with retry wait durable and future; driver dispatched `/goal` with no arguments through `ctx.commands.execute`: native output includes `Status: active`, `Execution: RETRY_WAIT`, and `Next automatic attempt: <finite future ISO time matching nextDueAt>` without mutating the record. |

### Closure status

- **Production activation**: complete. The shipped setup enables the Goal
  Controller, disables the stock driver, runs legacy continuity only for its
  checkpoint tool/gates (`supervise: false`), and mounts the read-only
  `preset-goal-evaluator`. `pnpm validate:composition` passes in target mode;
  the accepted baseline proof remains available for downgrade validation.
- **`/goal` status**: complete via the read-only command-result extension
  described above; real-dispatcher coverage passes for `RETRY_WAIT` and
  `WAITING_USER`. Corrupt persisted due times are rejected by record validation,
  recovered from the journal when possible, and safely omitted by the status
  formatter instead of throwing.
- **Independent semantic verification**: complete through
  `goalControllerVerifier` and the fresh-context read-only `goal-evaluator`
  subagent. Composite objectives split into independently verified criteria;
  mechanical file/Workflows evidence remains the fast path, while refusal,
  timeout, malformed or contradictory output, stale evidence, and unavailable
  providers follow the corrective/retry policy. Workflows PASS evidence must be
  a complete current record bound to the criterion's change, approval scope,
  task/criterion identity and current Git tree; missing or foreign evidence is
  an unmet criterion. Mechanically established missing artifacts cannot be
  overridden by a semantic `verified: true` verdict.
- **Blocker confirmation and observation**: complete through
  `goalControllerBlockerVerifier` and `goalControllerBlockerResolver` OS probes
  configured by the owner in `ownerDependencyProbes`. When no probe matches
  `owner-held-data` or `authority`, the production resolver independently judges
  the full ordered owner messages after blocker validation, preserves later
  corrections/revocations, refuses resolution when the message set cannot be
  checked whole, caches definitive unresolved replies by goal/revision/
  dependency/evidence so passive timers do not invoke the model again, and
  applies bounded backoff to technical evaluator failures. Notifications are
  only triggers for an authoritative independent re-check; they cannot clear a
  dependency themselves, and every automatic check receives the authoritative
  goal id and revision.
- **Synthetic/local owner-only acceptance**: complete for the owner-approved
  synthetic/local login/MFA scope. `installed_setup_owner_mfa` runs the packed
  installed setup with the production provider and probe, writes only the local
  owner approval fixture, and verifies automatic continuation and completion.
- **Review repair regressions**: the live Workflows review findings are covered
  at their boundaries. Runtime/core tests cover serialized current-attempt
  admission on delayed startup, recovery of last-settled-round effects
  (including max-tokens uncertainty) and persisted quota retry after record
  loss, restoration of confirmed owner dependencies and bounded phase pause for
  owner Stop, synchronous/asynchronous explicit resume journal evidence,
  journal and periodic fallback discovery of lost goal creation, corrupt retry
  timestamp validation and `/goal` formatting, pending-verification
  invalidation on blocker acceptance and resolution ordering, independent
  observer-only resolution with authoritative goal/revision binding, passive
  timer deduplication/backoff with full-message corrections and late
  revocation, model resume denial, old-attempt clearing/binding, worker-driven
  independent work with preserved dependency restriction, corrective-action
  preservation during retry waits, attempt-id rejection of stale notices, a
  real clock-advanced racing-timer test, restored quota store persistence, and
  parent `subagent-settled` interception for idle/retry/running/non-goal paths.
  Services tests cover contradictory evaluator output, semantic-versus-
  mechanical gaps, full-message revocation after 4000 characters, oversize
  refusal, evaluator outage backoff and irrelevant-question recovery.
  Workflows completion-guard regressions cover `WORKER_DEGRADED` and pending
  owner-intake refusals through `workflowsGoalGuard`; Loop Guard/Workflows/
  working-principles tests cover controller-mode non-competing behavior.
  Second-wave repairs also cover read-before-write ordering for restored
  uncertainty, structured blocker markers preserving punctuated actions,
  scoped/superseded resume commands, stale blocked-reason invalidation after
  objective edit, read-only `/goal` status without observer/mutation/dispatch,
  chunked owner history with cached bounded decisions and structured
  independent-work confirmation, complete Workflows PASS eligibility (only
  non-blocking P1 observations; no P0/spec-conformance) bound to the required
  review action/criterion/change, preserved ordinary parent results after
  completion, and real Goal Service transitions for Stop on a blocked exhausted
  goal plus technical-ceiling renewal on dependency resolution.
  A third review repair pass tightened mechanical eligibility to simple
  file-creation criteria and exact workflow records, added chunk processing
  for a single oversized owner message, strict whole-object evaluator JSON,
  journal rechecks for in-flight revocation, durable deferred goal
  projections for failed pause/resume/cap operations, interrupted-write
  uncertainty invalidation, exact recovery of stale legacy blockers, and an
  independent-work assessor for worker and subagent evidence.
  Fourth-wave repair edits cover deferred action cancellation on later
  authoritative owner pause/resume, pending resume dependency rechecks,
  PAUSED restoration timers, multi-rule Workflow coverage, authoritative
  objective/criteria restoration, semantic file digest/content prechecks,
  and independent-work assessment retries.
  Goal Controller package suites: 238 tests passed; specified focused
  integration suites: 109 tests passed. Full isolated acceptance `28/28` passed,
  including 5002 real rounds, four independent blocker checks on one goal,
  queue rejection, worker-event technical wait, owner Stop/edit races during
  retry/recovery/verification with restart, installed blocker refusal, and the
  downgrade rehearsal where the restored prior supervisor acts automatically.
  Full `pnpm check` passed on the prior repair commit (`de5688ed2`): 483 test
  files, 10,448 tests passed, 17 skipped. On the final repair tree
  `pnpm verify:changed` passed: 236 test files, 4,758 tests passed, 6 skipped;
  `pnpm gen:check`, `pnpm validate:repo`, and the strict OpenSpec validation
  also passed.
- **Acceptance result**: full isolated suite on DSH 0.2.2-rc.2, 2026-12-25:
  **28/28 scenarios passed**, including `reachable_completion`,
  `independent_semantic_verification`, `stress_100_and_50`,
  `fault_injection_real_loop`, `queue_rejected_real_loop`,
  `worker_event_technical_wait`, `repeated_blocker_checks`, `cold_discovery_restart`, crash/restart
  scenarios, owner Stop/edit races during retry/recovery/pending verification,
  `durable_owner_stop_restart`, `objective_edit_race`,
  `restart_during_verification`, `synthetic_local_owner_mfa`,
  `goal_command_dispatcher`, `installed_setup_owner_mfa`,
  `installed_setup_owner_held_data`, `installed_setup_blocker_refused`,
  `goal_status_retry_wait`, and `downgrade_rehearsal`. Reproduce with:

  ```powershell
  $env:DSH_CLI = '<path to dsh 0.2.2-rc.2 CLI>'
  rtk pnpm build
  rtk pnpm gen
  node scripts/goal-controller-acceptance.ts
  ```

## Obligation-to-implementation evidence matrix

Every approved delta requirement is mapped to the owning implementation and
executable check family below; `pnpm check`/`pnpm verify:changed` and the
isolated acceptance runner execute these checks together.

| Delta spec / obligation | Implementation | Executable evidence |
| --- | --- | --- |
| `goal-controller`: Exclusive goal execution, effective composition, Workflows reporting, Loop Guard interruption, non-goal execution | `packages/plugin-goal-controller/src/host/{index,services}.ts`, `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-loop-guard/src/host/index.ts`, `packages/setup/cordis.patch.yml` (generated) | `packages/plugin-working-principles/test/{prompt,budget}.test.ts`; `packages/plugin-workflows/test/runtime/worker-degraded-guard.test.ts`; `packages/plugin-loop-guard/test/loop-guard.test.ts` (managed goal attribution, ordinary turns in waiting/retry states, snapshot-unavailable fallback); acceptance `reachable_completion` |
| `goal-controller`: Feasibility before activation (identity/authority, technical ceiling, cold recovery, missing capability/status prerequisite, independent dependency/assessment sources) | `index.ts` activation/attach/discovery and `services.ts` independent evaluators | `core.test.ts` technical round ceiling; `runtime.test.ts` recovery/cold discovery and capability tests; `services.test.ts` completion/blocker evaluators; acceptance `cold_discovery_restart`, `downgrade_rehearsal` |
| `goal-controller`: Durable execution state and status (creation, unfinished goal, projections, inactive states, read-only status, lost auxiliary state) | `core.ts` state model/validation/persistence, `index.ts` record store and status extension | `core.test.ts` state model and read-only projection; `runtime.test.ts` status/read-only `/goal`, recovery, quota/crash, corrupt criteria/retry time; acceptance `goal_status_retry_wait`, crash/restart scenarios |
| `goal-controller`: Owner commands and revision changes (pause/Stop, ordinary message, explicit resume, clear, objective edit, stale notification) | `core.ts` reconciliation/owner controls; `index.ts` command scan, resume journal scope, Stop/pause projection, stale-block invalidation | `core.test.ts` ordered policies, stale proofs, stop/resume dependency tests; `runtime.test.ts` owner Stop/resume scoping, edit/race, stale persisted blocker and resume retry; acceptance `durable_owner_stop_restart`, `objective_edit_race`, `owner_stop_during_recovery_round_restart`, `owner_pause_during_retry_wait_restart` |
| `goal-controller`: Ordered decision and automatic progress (executable priority, technical wait, unknown/lost outcome, attempt context, reachable objective) | `core.ts` `decide`/outcome classification/`buildRoundContext`; `index.ts` run evaluation/admission | `core.test.ts` round outcomes and continuation; `runtime.test.ts` worker technical wait, lost round-end, progress/attempt tests; acceptance `reachable_completion`, `worker_event_technical_wait`, `stress_100_and_50`, `fault_injection_real_loop`, `queue_rejected_real_loop` |
| `goal-controller`: Exclusive attempt and recovery (concurrency, crash before/after admission, expired claim, queue/pre-step rejection, irreversible action, Stop race) | `core.ts` attempt fencing/recovery decisions; `index.ts` durable intent, queue rejection, pre-step and journal reconstruction | `core.test.ts` claim/stale attempt; `runtime.test.ts` admission/recovery/race tests; acceptance `crash_before_admission`, `crash_after_admission_missing_ack`, `restart_before_retry_dispatch`, queue/restart scenarios |
| `goal-controller`: Verified completion (incomplete, required Workflows evidence, non-mechanical, missing provider, unavailable, verified, unrequested improvement) | `core.ts` verification state machine; `index.ts` `verifyMechanicalEvidence`/`readWorkflowEvidence`; `services.ts` bounded semantic evaluator | `core.test.ts` verified completion/contradictions; `runtime.test.ts` mechanical file/workflow/task coverage, semantic refusal, completed parent delivery; `services.test.ts` verifier/semantic gaps; acceptance `independent_semantic_verification`, `restart_during_verification`, `owner_pause_during_pending_verification_restart`, `objective_edit_during_pending_verification_restart` |
| `goal-controller`: Owner-only blockers (valid dependency, available alternative, unsupported/incomplete proposal, reviewer unavailable/missing sources, automatic quota reset, payment) | `core.ts` validation/state; `index.ts` tool mediation and blocker recovery; `services.ts` blocker verifier/resolver | `core.test.ts` owner-only blockers and strict conclusion validation; `services.test.ts` blocker verifier/resolver including empty-probe owner-message MFA; `runtime.test.ts` structured/legacy recovery and independent work; acceptance `repeated_blocker_checks`, `synthetic_local_owner_mfa`, `installed_setup_owner_mfa`, `installed_setup_owner_held_data`, `installed_setup_blocker_refused` |
| `goal-controller`: Questions and automatic resumption (technical/owner pending, owner resolves, insufficient reply, late correction) | `core.ts` waiting/dependency transitions; `services.ts` chunked owner observer and strict output | `core.test.ts` waiting/insufficient/late revocation; `services.test.ts` owner observer cache/chunk/oversize/revocation; `runtime.test.ts` async revocation and restart preservation; acceptance `worker_event_technical_wait`, `repeated_blocker_checks` |
| `goal-controller`: Recovery without terminal internal limits (repeated rounds/failures, former budgets, context exhaustion, execution failure, no writes, ineffective approach, explicit owner limit) | `core.ts` bounded retry/continuation policy and explicit limit; `index.ts` durable deferred projections, journal owner-limit updates and technical ceiling | `core.test.ts` former budgets/retry cap/round ceiling; `runtime.test.ts` backoff/ceiling/edit failure/Stop cap restore/history-unavailable limit, lost-record cap restore, no resume on exhausted limit, owner journal limit update; acceptance `stress_100_and_50`, `fault_injection_real_loop`, `queue_rejected_real_loop` |
| `goal-controller`: Upgrade and rollback (active work, owner restrictions, legacy technical hold, version downgrade) | `core.ts` legacy reconstruction; `index.ts` startup recovery; generated setup compatibility | `core.test.ts` legacy upgrade; `runtime.test.ts` migrated blocked/Stop/owner restrictions; acceptance `downgrade_rehearsal` |
| `loop-guard`: Bounded escalation/automatic reset, managed vs non-goal follow-up, completed tool call survives, reset-limit and zero-limit stops, recovery ends escalation | `packages/plugin-loop-guard/src/host/index.ts` | `packages/plugin-loop-guard/test/loop-guard.test.ts`: intervention/reset-limit/zero-limit/recovery cases, including `final-stops with disabled resets after a completed tool call` (zero reset limit) and the reset-limit final-stop case |
| `loop-guard`: Reset boundary preserves user input, completed tool call per step, follow-up publication, managed reset notice, no pre-step cancellation | `packages/plugin-loop-guard/src/host/index.ts` | `packages/plugin-loop-guard/test/loop-guard.test.ts` reset-boundary/queued-steering cases; `packages/plugin-workflows/test/review-notice-goal-controller.test.ts` |
| `session-guidance`: Goal blocker/completion evidence, round-cap discipline, block-review guidance, goal as work unit, effective default policy, pending/goal question continuation incl. late answer | `packages/plugin-working-principles/assets/working-principles/contract.md`, `packages/plugin-working-principles/src/host/index.ts`, controller prompts | `packages/plugin-working-principles/test/{prompt,budget}.test.ts`: policy renderings, 6,000-byte/1,500-token ceiling in all four modes, and separate completion/blocker tool instructions; `runtime.test.ts` completion/blocker/continuation paths; acceptance installed/blocker scenarios |
| `work-checkpoints`: Goal rounds, continuation/block review/no separate trigger, configuration and off switches, invalid intervals/thresholds/fields | `packages/plugin-goal-continuity/src/**` checkpoint modules, composed through `packages/setup/cordis.patch.yml` | `packages/plugin-goal-continuity/test/{config,checkpoint,checkpoint-age,checkpoint-automation,checkpoint-goal,checkpoint-remedy,checkpoint-trigger,managed-checkpoint}.test.ts`; `packages/plugin-goal-continuity/test/config.test.ts` validates invalid `stepInterval`/`bottleneckAge` fields; `pnpm validate:composition` |
| `workflows`: Retro applicability in controller mode, owned checkpoint gate, pending answer binding, repeated non-applicable turns, terminal non-applicable runs | `packages/plugin-workflows/src/host/execution/manager.ts`, `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/src/host/review-notice.ts` | `packages/plugin-workflows/test/execution/{manager,host-integration}.test.ts`; `packages/plugin-workflows/test/runtime/{owner-intake-host-wiring,worker-degraded-guard}.test.ts`; `review-notice-goal-controller.test.ts`; full `pnpm verify:changed` |
| `workflows`: Retired-grant migration and controller-mode close safety, including `Stale goal epoch refuses the close` and `Withdrawn grant refuses the close` | `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/src/host/execution/manager.ts`, `packages/plugin-goal-continuity/src/host/**` retained grant readers | `packages/plugin-workflows/test/retire-gates.test.ts` (migration/retired-source and stale-epoch refusal cases around the retired-goal gate tests); `packages/plugin-workflows/test/host-wiring.test.ts` (`retro fresh checkpoint` cases `refuses an owned close when the host log has a contrary late answer`, `refuses an answered close revoked before a mid-turn goal create`, `refuses an assumed decision whose grant the supervisor no longer accepts`); `pnpm verify:changed` |
| `goal-continuity`: Retained legacy policy, block/question review gates, assumptions, restart holds, adoption, watchdog, stop marker, autonomy status, retirement and structured-grant requirements | Existing `packages/plugin-goal-continuity/src/**` unchanged by this replacement; only compatibility boundary/retention is exercised through controller tests | Existing `packages/plugin-goal-continuity/test/**` (config incl. `Invalid step interval`, restart/review/assumption/watchdog suites); controller `runtime.test.ts` legacy migration/Stop/upgrade cases; acceptance `downgrade_rehearsal` |
