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
  generated setup layer mounts it with `supervise: false` (checkpoint-only).

## Results by gate item

| Task | Result | Evidence |
| --- | --- | --- |
| 1.1 | Partial | Dump-config proved the stock driver disabled while goal, command-goal, tool-goal, and agent-loop remained enabled. Real headless probe created a goal through `create_goal` and executed goal rounds. `/goal` command row active but the slash command itself was not typed into the headless profile; legacy supervisor exclusion was generated in setup defaults and not exercised in a full setup profile. |
| 1.2 | Pass | Headless probe journaled `goal/change create`, then controller `user/message` with source `{kind:"goal", goalId, revision, round:1}`; DSH counted round 1. Model `update_goal complete` hit `tools/pre-execute` and was denied with "Completion is a proposal for Goal Controller verification"; it was not committed. In the isolated web host, round 2 failed default verification, round 3's structured login/MFA-style blocker was accepted, `goal/change block` advanced to phase `blocked` revision 2 with `blockedReason.code=owner-action-required`, and the persisted record ended `WAITING_USER` with the validated blocker at revision 2. |
| 1.3 | Pass | After headless exit, an isolated `dsh web --no-open --port 0` Host started on the same temporary `DSH_HOME`; cold discovery found the unfinished persisted session, restored it through `sessionController.resolveAgent`, and ran round 2 and then round 3 with no owner message. Log excerpts: `user/message goal ... round:2`, `turn/end {"kind":"completed"}`, `user/message goal ... round:3`, then `event goal/change block phase=blocked rev=2`. |
| 1.4 | Partial (unit fault injection only) | Deterministic tests cover crash before admission (fresh single claim), crash after admission without acknowledgment (admitted attempt reconciled and not resubmitted), expired claim, queue/pre-step rejection, and durable owner Stop precedence. A deliberate real-process kill at the exact before/after admission instants was not reproduced in this spike. |
| 1.5 | Partial | Real isolated probe with `goal` configured `defaultMaxGoalRounds: 1`: `create_goal` was called without `max_goal_rounds`, round 1 was admitted, then the controller emitted `goal/change edit phase=active rev=2 rounds=1 max=1001`, proving technical ceiling extension preserved the objective. Executing the following round in the same live Host was not observed before the probe host exited/was stopped; unit tests cover continuation through the raised ceiling. |
| 1.6 | Not signed off | Production activation is gated on the missing real crash/acceptance evidence and lane review; see the change tasks. |

## Integration findings

- The stock driver and legacy supervisor are separate Cordis rows; the setup
  patch can disable `goal-round-driver` and run `dsh-studio-goal-continuity`
  with `supervise: false`, leaving its `work_checkpoint` tool and checkpoint
  close gates mounted for Workflows.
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

## Open evidence gaps

Real-process crash injection around admission and the acknowledgment write,
live continuation past the raised technical ceiling, full setup-profile
composition (`/goal` command invocation, legacy supervisor checkpoint-only
mode, exclusive activation), and real end-to-end acceptance runs (tasks 1.4,
1.5 live continuation, 1.6, 7.1-7.7) remain for the lead's integrated gate.
