# Feasibility spike evidence

Tested runtime: `@deepseek-ai/dsh` **0.2.2-rc.2** (the repository's supported
`enginesDsh` range is `>=0.2.2-rc.2 <0.3.0`), isolated `DSH_HOME` directories
outside the live profile, mock provider only (no credentials or live Desktop /
dev-host were touched). The installed Desktop bundle on this machine is
`0.3.0-rc.3`; it is outside the repository's supported range and was not used
for these probes.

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
- The legacy supervisor row was not inserted in this base+probe profile; the
  generated setup layer currently ships `dsh-studio-goal-controller`
  `disabled: true` and preserves the previous stack: stock
  `goal-round-driver` enabled plus legacy `goal-continuity` with
  `supervise: true` until all activation prerequisites are proven.

## Results by gate item

| Task | Result | Evidence |
| --- | --- | --- |
| 1.1 | Pass (isolated composition only) | Dump-config proved the stock driver disabled while goal, command-goal, tool-goal, and agent-loop remained enabled. Real headless probe created a goal through `create_goal` and executed attributed goal rounds, and the added `goal_command_dispatcher` probe invokes `/goal` through the real DSH command dispatcher (`ctx.commands.execute`, `command/run`/`command/done` journaled, `Goal created`) with `goal-round-driver` disabled and the legacy supervisor absent; the controller executed one attributed round and completed with verified evidence. This proves exclusive startup in an isolated probe only. The shipped setup keeps `dsh-studio-goal-controller` disabled and preserves the previous stock-driver plus legacy-supervisor composition; target activation remains blocked by the open prerequisites below. |
| 1.2 | Pass | Headless probe journaled `goal/change create`, then controller `user/message` with source `{kind:"goal", goalId, revision, round:1}`; DSH counted round 1. Model `update_goal complete` hit `tools/pre-execute` and was denied with "Completion is a proposal for Goal Controller verification"; it was not committed. In the isolated web host, round 2 failed default verification, round 3's structured login/MFA-style blocker was accepted, `goal/change block` advanced to phase `blocked` revision 2 with `blockedReason.code=owner-action-required`, and the persisted record ended `WAITING_USER` with the validated blocker at revision 2. |
| 1.3 | Pass | After headless exit, an isolated `dsh web --no-open --port 0` Host started on the same temporary `DSH_HOME`; cold discovery found the unfinished persisted session, restored it through `sessionController.resolveAgent`, and ran round 2 and then round 3 with no owner message. Log excerpts: `user/message goal ... round:2`, `turn/end {"kind":"completed"}`, `user/message goal ... round:3`, then `event goal/change block phase=blocked rev=2`. |
| 1.4 | Pass | Real isolated DSH 0.2.2-rc.2 runs via `scripts/goal-controller-acceptance.ts`: `crash_before_admission` persists a queued claim, kills the process before admission, and restart admits round 1 exactly once; `crash_after_admission_missing_ack` journals the admitted goal message, kills the process, strips the persisted `admitted` acknowledgement to simulate a crash before ack, and restart reconciles admission from session history without resubmitting round 1 (recovery continues at round 2); `durable_owner_stop_restart` persists PAUSED from UI Stop and keeps it across restart and an ordinary message with no new goal round. Deterministic runtime tests additionally cover queue/pre-step rejection, expired claims, and stale duplicate messages. |
| 1.5 | Pass | `stress_100_and_50` runs in one live isolated profile with `goal.defaultMaxGoalRounds: 5` and `roundCeilingIncrement: 50`: the controller emits live `goal/change edit` edits for ceilings `5 -> 55 -> 105 -> 155`, then continues in the same Host through 151 single-admission rounds (50 transient provider failures, 100 intermediate answers, verified completion). No process restart is needed to cross the former internal limits. |
| 1.6 | Gate open | Isolated crash/restart, ceiling continuation, fault-injection, verification and end-to-end acceptance evidence is recorded below on DSH 0.2.2-rc.2, but those probes use test-mounted blocker/verifier services and do not prove the target installed composition. The generated setup defaults keep the Goal Controller row disabled and preserve the previous stock driver plus legacy supervisor. Target composition activation (task 6.1) remains open until every prerequisite below has recorded evidence. |

## Activation prerequisite results

| Task | Result | Evidence and remaining prerequisite |
| --- | --- | --- |
| 2.5 | Open, blocked upstream | The real-dispatcher probe `goal_status_retry_wait_gap` runs `/goal` without arguments during durable `RETRY_WAIT` on DSH 0.2.2-rc.2. Native output is `Goal`, `Status: active`, `Objective: ...`, `Rounds: 1/256`, `Activation: armed`, and the command list; it omits the next automatic retry time even though the controller record and `goalController.status()` carry a finite future `nextDueAt`. DSH 0.2.2-rc.2 renders only phase, blocker message, rounds, and activation, and refuses duplicate `goal` command registration. A native `/goal` status extension is mandatory before activation; task 2.5 stays unchecked. |
| 4.4 | Open | The default mechanical verifier refuses a non-mechanical `assessment` criterion instead of accepting a self-claim. With an injected independent verifier, runtime tests show a concrete refusal becomes corrective work and a later independent confirmation completes the goal. No production independent evaluator backend is bundled or mounted in the target composition, so activation remains forbidden for non-mechanical criteria; task 4.4 stays unchecked. |
| Blocker confirmation and observation | Open | Core rejects an owner-only proposal when independent confirmation is absent; acceptance scenarios succeed only because the test driver mounts `goalControllerBlockerVerifier` and `goalControllerBlockerResolver`. The shipped target has neither. Unbound `dependency-cleared` notices now only trigger an authoritative resolver re-check; embedded payload evidence is accepted only when bound to the current goal, revision, and blocker category/action. Production activation still requires deployed confirmation and resolution-observation sources, so the synthetic MFA scenario is not shipped-path proof. |
| 6.1 | Open | `validate-composition.ts` separates baseline proof (previous driver + supervisor enabled, controller disabled) from target proof (controller enabled, stock driver disabled, legacy supervisor `supervise: false`, Workflows and checkpoint retained). The installed setup currently passes only baseline validation; the target validator is unit-tested but the shipped defaults, generated artifacts, and validator expected mode still intentionally stay on baseline until prerequisites pass. |
| 7.6 | Open for production | The isolated `synthetic_local_owner_mfa` scenario passes with the acceptance driver's test-only local-marker resolver and verifier. It runs no shipped composition provider and does not exercise an installed setup target; task 7.6 stays unchecked until production confirmation/observation sources exist and that installed path passes. |

## Integration findings

- The stock driver and legacy supervisor are separate Cordis rows; the setup
  patch can disable `goal-round-driver` and run `dsh-studio-goal-continuity`
  with `supervise: false`, leaving its `work_checkpoint` tool and checkpoint
  close gates mounted for Workflows. Until production activation, the shipped
  setup instead leaves `dsh-studio-goal-controller` disabled and keeps the
  previous stack enabled; the isolated probes explicitly disable the stock
  driver and exclude the legacy supervisor row.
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
  rounds, and activation only. The real-dispatcher probe
  `goal_status_retry_wait_gap` confirms that during `RETRY_WAIT` it prints
  `Status: active` and no next automatic retry time or due time, although the
  controller's compact record and read-only `goalController.status()` service
  contain a finite future `nextDueAt`. Required owner action is projected
  through `blockedReason.message`. A plugin cannot register a duplicate `goal`
  command (registration is refused by name), and a side-channel service does
  not satisfy the native `/goal` requirement. Extending `/goal` itself requires
  a DSH command-status extension; it is a mandatory activation prerequisite and
  task 2.5 remains open.
- The target composition must mount deployed independent services for
  non-mechanical assessment, owner-only blocker confirmation, and resolution
  observation. The acceptance driver supplies test-only providers to prove
  controller behavior; their absence from the shipped target keeps activation
  disabled.
- Loop Guard interruption arrives as a hook-caused turn abort; the controller
  classifies it as technical recovery, while explicit UI Stop arrives as
  `turn/end` with `aborted.user` and is persisted as pause before any restart.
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
node scripts/goal-controller-acceptance.ts --only=goal_status_retry_wait_gap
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
directory on failure. Full suite result on 2026-12-19: **12/12 scenarios
passed**. Rerun on the integrated tree (current main merged into
`apply-goal-controller`, DSH `0.2.2-rc.2` CLI, 2026-12-21): **13/13 scenarios
passed** after adding `goal_command_dispatcher`; `pnpm validate:composition`
also passed on the same isolated runtime with the shipped setup preserving the
previous stock-driver plus legacy-supervisor composition. Rerun on the
`fix/r6-goal` repair branch (DSH `0.2.2-rc.2` CLI, 2026-12-22): **14/14
scenarios passed**, including `goal_status_retry_wait_gap`, which confirms the
upstream native `/goal` status gap rather than satisfying task 2.5.
`pnpm validate:composition` also passed on the repair tree for the active
baseline composition; target-composition validation is unit-tested only and
stays inactive until the switch task.

| Scenario | Gate tasks | Observed outcome |
| --- | --- | --- |
| `reachable_completion` | 4.4, 7.5 | Mock model called real `write` tool, then `goal_controller_propose_completion` at goal revision 1; controller mechanical verifier checked the workspace artifact and emitted `goal/change complete`; exactly one goal round admitted, zero manual continue/resume messages, no further rounds. |
| `stress_100_and_50` | 1.5, 7.1 | 50 injected provider failures followed by 100 intermediate answers and a verified completion: 151 goal rounds, each admitted once; ceiling edits 5→55→105→155 in the same live Host; final record `COMPLETED`, `retryCount=0`. |
| `fault_injection_real_loop` | 7.2 | Real loop: round 1 `max-tokens` (context restore retry); round 2 denied `update_goal complete` proposal (missing evidence corrective round); rounds 3–4 hook guard resets (repeated failure changed next action to diagnosis); round 5 worker-failure notification without competing wake; round 6 verification returned unavailable, then malformed, then verified on third automatic verification attempt. Six goal rounds each admitted once, final `COMPLETED`. Queue rejection/pre-step rejection are covered by deterministic runtime fault tests. |
| `crash_before_admission` | 1.4, 7.3 | Process exited 137 with a persisted `RUNNING` claim `queued` and zero admitted goal messages; restart removed the stale queued message, claimed once, and completed with round 1 admitted exactly once. |
| `crash_after_admission_missing_ack` | 1.4, 7.3 | Process exited 137 after the goal round was journaled and streamed; test rewrote persisted attempt status back to `queued` and removed `admittedAt`/`turn`; restart reconstructed admission from session history, did not duplicate round 1, reconciled the uncertain outcome with diagnosis, continued at round 2 and completed. |
| `crash_after_side_effect` | 7.3 | Real `write` tool created `side-effect.txt`; process exited 137 before turn end; restart wake contained `diagnose=true inspect=true` and unknown-outcome next action; next round inspected the existing file, did not repeat the write, and verified completion using that artifact. File content remained one recorded effect; round 1 still admitted once. |
| `restart_before_retry_dispatch` | 7.3 | Provider failure left durable `RETRY_WAIT` with a future due time; process stopped; restart after due time dispatched the retry automatically and completed, with rounds 1 and 2 each admitted once. No lost obligation. |
| `durable_owner_stop_restart` | 1.4, 7.4 | UI-style owner cancel produced `turn/end aborted:user`, persisted `PAUSED` and `goal/change pause`; restart stayed paused with no goal round model call; an ordinary user message after restart produced no goal round and did not resume. |
| `objective_edit_race` | 7.4 | Owner `goals.edit` to “Edited acceptance objective” during a live round advanced revision to 2; next wake used edited objective at revision 2; stale round 1 did not complete; artifact content and final verified criteria matched the edited objective; both rounds admitted once. |
| `restart_during_verification` | 7.4 | Process exited 137 while the external semantic verifier call was pending after turn end; restart verified the pending proposal against the existing workspace artifact using the mechanical verifier, completed, and started no new model round (round 1 admitted once). |
| `synthetic_local_owner_mfa` | 4.3 (test-provider probe) | Structured login/MFA-category blocker accepted by the acceptance driver's test-only independent verifier with the exact owner action, projected to blocked phase, record `WAITING_USER`, and no model rounds while unresolved. The isolated local owner approval marker read by the test-only resolver completes the synthetic login/MFA dependency; its observed `dependency-cleared` notification resumes the controller automatically at round 2, which verifies completion. No external credential or MFA service is used, and this is not shipped-path proof for task 7.6. |
| `downgrade_rehearsal` | 6.3 | New stack left unfinished active goal at `RETRY_WAIT`; prior composition (stock `goal-round-driver` enabled + legacy `goal-continuity` with `supervise: true`, no controller) started on same session/workspace: session id, history, goal objective and durable controller record bytes were unchanged; after explicit owner `/goal resume` (prior stock driver disarms on restart), prior driver ran round 2 and stock supervisor row mounted without rejecting the session. |
| `goal_command_dispatcher` | 1.1 | Isolated DSH profile with `goal-round-driver` disabled, legacy supervisor absent, and built controller inserted: driver dispatched `/goal Acceptance objective: ...` through `ctx.commands.execute`; `command/run`/`command/done` journaled, `Goal created`, `goal/change create` journaled, exactly one native attributed controller round, verified artifact and `COMPLETED`, no manual continuation. |
| `goal_status_retry_wait_gap` | 2.5 | Isolated DSH 0.2.2-rc.2 profile with retry wait durable and future; driver dispatched `/goal` with no arguments through `ctx.commands.execute`: `Status: active`, objective, rounds, activation, and command list returned, with no next automatic retry time. Confirms the native status gap rather than satisfying task 2.5. |

### Remaining gaps

- **Production activation**: the shipped setup keeps `dsh-studio-goal-controller`
  disabled on the previous stock-driver plus legacy-supervisor stack.
  Activation remains forbidden until these mandatory prerequisites have
  recorded evidence: native `/goal` status extension, deployed independent
  owner-dependency confirmation and resolution observation, deployed independent
  non-mechanical assessment provider, and the single target-composition switch
  with target validation. The acceptance driver supplies only test providers;
  the shipped setup has none of those production services.
- **Native `/goal` next-attempt line**: Task 2.5 remains open and is blocked
  upstream. DSH 0.2.2-rc.2 `/goal` without arguments prints phase, blocker
  message, rounds, and activation only; the real-dispatcher
  `goal_status_retry_wait_gap` probe shows `Status: active` with no next
  automatic retry time while `nextDueAt` is stored. `goalController.status()`
  exposes state, `nextDueAt`, `nextAction` and required owner action without
  side effects, but is not a substitute for native `/goal`. Duplicate command
  names are refused, so a DSH command-status extension is required before
  activation.
- **7.6 synthetic/local owner-only acceptance**: Per the 2026-12-18 owner
  decision, the isolated acceptance dependency is synthetic/local: a local
  owner approval marker, read by the test driver's resolver, resolves the
  login/MFA blocker and the controller resumes automatically. No external
  credential or MFA service is exercised. The driver's verifier and resolver
  are test-only and are not shipped composition; task 7.6 remains open until a
  production path is deployed and tested through the installed setup.
- **Semantic verifier deployment**: Mechanical artifact/Workflows PASS evidence
  is built in; non-mechanical assessment requires a mounted provider of the
  optional `goalControllerVerifier` service (`verificationTimeoutMs` bounds a
  call, timeout/malformed/unavailable results retry automatically). Runtime
  tests verify that a non-mechanical `assessment` criterion is refused by the
  mechanical fallback, that a concrete independent refusal becomes corrective
  work, and that recovery completes after independent confirmation. No
  production semantic verifier backend is bundled or mounted; task 4.4 remains
  open and activation is forbidden for non-mechanical criteria.
- **Blocker confirmation and observation deployment**: Structural proposal
  validation is built in, but production acceptance requires a deployed
  independent `goalControllerBlockerVerifier` and a `goalControllerBlockerResolver`.
  Without them an unconfirmed proposal is rejected and a validated owner
  dependency could not be observed clearing after the owner's last step; no
  production path is shipped. Unbound `dependency-cleared` notifications only
  trigger an authoritative resolver re-check. A payload proof clears a blocker
  only when bound to the current goal id, revision, and blocker category/action;
  stale proofs for a cleared goal cannot clear another current goal and are
  ignored.
- **Target composition switch**: Baseline validation covers the installed
  previous composition and retains Workflows/checkpoint. Target validation
  covers controller enabled, stock driver disabled, legacy supervisor
  `supervise: false`, and Workflows/checkpoint retained. The switch task remains
  open; defaults, generated setup output, and validator expected mode stay on
  baseline until the prerequisites above pass.
