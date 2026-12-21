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
  `goal_controller` (table `executions`, one record per owning session).
- The legacy supervisor row was not inserted in this base+probe profile; the
  generated setup layer currently ships `dsh-studio-goal-controller`
  `disabled: true` and preserves the previous stack: stock
  `goal-round-driver` enabled plus legacy `goal-continuity` with
  `supervise: true` until production activation is accepted.

## Results by gate item

| Task | Result | Evidence |
| --- | --- | --- |
| 1.1 | Pass | Dump-config proved the stock driver disabled while goal, command-goal, tool-goal, and agent-loop remained enabled. Real headless probe created a goal through `create_goal` and executed attributed goal rounds, and the added `goal_command_dispatcher` probe invokes `/goal` through the real DSH command dispatcher (`ctx.commands.execute`, `command/run`/`command/done` journaled, `Goal created`) with `goal-round-driver` disabled and the legacy supervisor absent; the controller executed one attributed round and completed with verified evidence. The shipped setup currently keeps `dsh-studio-goal-controller` disabled and preserves the previous stock-driver plus legacy-supervisor composition pending production activation, including independent blocker-verifier deployment. |
| 1.2 | Pass | Headless probe journaled `goal/change create`, then controller `user/message` with source `{kind:"goal", goalId, revision, round:1}`; DSH counted round 1. Model `update_goal complete` hit `tools/pre-execute` and was denied with "Completion is a proposal for Goal Controller verification"; it was not committed. In the isolated web host, round 2 failed default verification, round 3's structured login/MFA-style blocker was accepted, `goal/change block` advanced to phase `blocked` revision 2 with `blockedReason.code=owner-action-required`, and the persisted record ended `WAITING_USER` with the validated blocker at revision 2. |
| 1.3 | Pass | After headless exit, an isolated `dsh web --no-open --port 0` Host started on the same temporary `DSH_HOME`; cold discovery found the unfinished persisted session, restored it through `sessionController.resolveAgent`, and ran round 2 and then round 3 with no owner message. Log excerpts: `user/message goal ... round:2`, `turn/end {"kind":"completed"}`, `user/message goal ... round:3`, then `event goal/change block phase=blocked rev=2`. |
| 1.4 | Pass | Real isolated DSH 0.2.2-rc.2 runs via `scripts/goal-controller-acceptance.ts`: `crash_before_admission` persists a queued claim, kills the process before admission, and restart admits round 1 exactly once; `crash_after_admission_missing_ack` journals the admitted goal message, kills the process, strips the persisted `admitted` acknowledgement to simulate a crash before ack, and restart reconciles admission from session history without resubmitting round 1 (recovery continues at round 2); `durable_owner_stop_restart` persists PAUSED from UI Stop and keeps it across restart and an ordinary message with no new goal round. Deterministic runtime tests additionally cover queue/pre-step rejection, expired claims, and stale duplicate messages. |
| 1.5 | Pass | `stress_100_and_50` runs in one live isolated profile with `goal.defaultMaxGoalRounds: 5` and `roundCeilingIncrement: 50`: the controller emits live `goal/change edit` edits for ceilings `5 -> 55 -> 105 -> 155`, then continues in the same Host through 151 single-admission rounds (50 transient provider failures, 100 intermediate answers, verified completion). No process restart is needed to cross the former internal limits. |
| 1.6 | Pass | Real crash/restart, ceiling continuation, fault-injection, verification and end-to-end acceptance evidence is recorded below on DSH 0.2.2-rc.2. The generated setup defaults currently keep the Goal Controller row disabled and preserve the previous stock driver plus legacy supervisor until production activation is accepted. Lane review/integration gate remains with the lead. |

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
- Existing `/goal` status renders phase, blocked reason, rounds, and activation
  only. A plugin cannot register a duplicate `goal` command (registration is
  refused by name), so next-attempt time is exposed on the controller's
  read-only `goalController.status()` service and required owner action is
  projected through `blockedReason.message`; extending `/goal` itself requires
  a DSH command-status extension.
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
previous stock-driver plus legacy-supervisor composition.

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
| `synthetic_local_owner_mfa` | 4.3, 7.6 | Structured login/MFA-category blocker accepted as proposal with the exact owner action, projected to blocked phase, record `WAITING_USER`, and no model rounds while unresolved. The isolated local owner approval marker completes the synthetic login/MFA dependency; its observed `dependency-cleared` notification resumes the controller automatically at round 2, which verifies completion. No external credential or MFA service is used. |
| `downgrade_rehearsal` | 6.3 | New stack left unfinished active goal at `RETRY_WAIT`; prior composition (stock `goal-round-driver` enabled + legacy `goal-continuity` with `supervise: true`, no controller) started on same session/workspace: session id, history, goal objective and durable controller record bytes were unchanged; after explicit owner `/goal resume` (prior stock driver disarms on restart), prior driver ran round 2 and stock supervisor row mounted without rejecting the session. |
| `goal_command_dispatcher` | 1.1 | Isolated DSH profile with `goal-round-driver` disabled, legacy supervisor absent, and built controller inserted: driver dispatched `/goal Acceptance objective: ...` through `ctx.commands.execute`; `command/run`/`command/done` journaled, `Goal created`, `goal/change create` journaled, exactly one native attributed controller round, verified artifact and `COMPLETED`, no manual continuation. |

### Remaining gaps

- **Production activation**: the shipped setup keeps `dsh-studio-goal-controller`
  disabled on the previous stock-driver plus legacy-supervisor stack.
  Activation remains an owner decision after the recorded proof is accepted and
  an independent `goalControllerBlockerVerifier` deployment is chosen for
  owner-only blockers; the acceptance driver supplies a synthetic local
  verifier, while the shipped setup has none.
- **Native `/goal` next-attempt line**: Task 2.5 is complete within the
  supported plugin boundary. Goal Service phases and the validated required
  owner action (through `blockedReason.message`) are projected onto existing
  `/goal`, and the read-only `goalController.status()` service exposes state,
  `nextDueAt`, `nextAction` and required owner action without side effects.
  Stock `/goal` renders phase, blocker, rounds and activation only; duplicate
  command names are refused, so a native next-attempt line in `/goal` still
  requires a DSH command-status extension and is not fabricated.
- **7.6 synthetic/local owner-only acceptance**: Per the 2026-12-18 owner
  decision, the acceptance dependency is synthetic/local: a local owner
  approval marker resolves the validated login/MFA blocker and the controller
  resumes automatically. No external credential or MFA service is exercised;
  product behavior still recognizes genuine owner-only blockers.
- **Semantic verifier deployment**: Mechanical artifact/Workflows PASS evidence
  is built in; non-mechanical assessment requires a mounted provider of the
  optional `goalControllerVerifier` service (`verificationTimeoutMs` bounds a
  call, timeout/malformed unavailable results retry automatically). No
  production semantic verifier backend is bundled by this change.
- **Blocker observation deployment**: Structured owner-only blocker validation
  is built in and works without an independent checker; the optional
  `goalControllerBlockerVerifier` service can add a stricter independent check.
  Automatic observation that an external payment/login/MFA action was completed
  requires a mounted `goalControllerBlockerResolver` service or a
  `dependency-cleared` notification with resolution evidence. Without one, the
  validated blocker stays `WAITING_USER` until the owner clears or edits the
  goal; the synthetic local MFA acceptance driver supplies its own resolver.
