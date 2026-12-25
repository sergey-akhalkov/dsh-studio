# Goal Controller

`@dsh-studio/plugin-goal-controller` (`dsh-studio-goal-controller`) replaces the
stock `goal-round-driver` and the supervisory half of `goal-continuity` with one
ordered continuation policy in DSH Host.

## Composition

The shipped setup enables `dsh-studio-goal-controller` with its retry schedule,
lease, reconciliation interval, verification timeout, evaluator policy, and
probe list. It disables `goal-round-driver` and runs
`dsh-studio-goal-continuity` with `supervise: false`, keeping the
`work_checkpoint` tool and checkpoint close gates mounted for Workflows while
retiring supervisor holds, question assumptions, and mandatory blocker review.
The setup also mounts `preset-goal-evaluator`, a read-only agent preset used by
the production independent evaluator services. The composition validator keeps
baseline and target proofs; the shipped defaults and expected validator mode are
target. Rollback restores the prior setup; session history and owner data are
retained.

The legacy host supervisor remains inert under the controller, and legacy
`.dsh/goal-continuity` holds, counters, assumptions, and grants carry no
continuation authority.

## States and phases

| Execution state | Goal Service phase | Meaning                                                                                      |
| --------------- | ------------------ | -------------------------------------------------------------------------------------------- |
| `READY`         | `active`           | Authorized work is due; an attempt is claimed before dispatch.                               |
| `RUNNING`       | `active`           | One attempt is queued or admitted for the current revision.                                  |
| `RETRY_WAIT`    | `active`           | Durable due time for automatic reconsideration (technical failure, wait, or verifier retry). |
| `WAITING_USER`  | `blocked`          | A structured owner-only dependency was validated and no independent work remains.            |
| `PAUSED`        | `paused`           | Explicit owner pause or UI Stop.                                                             |
| `COMPLETED`     | `complete`         | Verification accepted current evidence for every accepted criterion.                         |

The controller persists a compact execution record in the host durable storage
domain `goal_controller` (table `executions`, key `sessionId`) using the
supported `storageDomain` service, and reconciles it against the authoritative
session log on startup and missed notifications. Missing or corrupt auxiliary
state is rebuilt from the Goal Service and session history.

## Ordered decision

Owner controls and revision checks come first. The controller preserves a live
attempt, then chooses verified completion, runnable work, timed technical retry,
a validated owner-only wait, or immediate diagnosis. Every unfinished goal
outside `WAITING_USER` and `PAUSED` has a live attempt or a scheduled automatic
action. Round endings, `max-tokens`, provider/queue/prompt/persistence/worker
failures, guard resets, and unknown outcomes all flow through the same pure
decision function in `lib/index.js` with table-driven tests.

## Owner controls, blockers, and verification

- Model `update_goal complete` and `update_goal blocked` calls are mediated in
  `tools/pre-execute`; raw model transitions never commit.
- A blocker proposal must be JSON in `blocked_reason` with `category` in
  `payment`, `login`, `mfa`, `physical-access`, `owner-held-data`, `authority`;
  `action`, `ownerOnlyReason`, non-empty `alternativesChecked`,
  `dependentWork`, `evidence`, and `independentWorkRemaining: false`. Otherwise
  the controller rejects it with a concrete corrective action and continues.
- The production composition provides `goalControllerBlockerVerifier` and
  `goalControllerBlockerResolver` services. The verifier runs a fresh-context
  read-only subagent (`evaluator` policy, default provider `spawn` and preset
  `goal-evaluator`) and returns strict `{ "ok": true }` or
  `{ "ok": false, "reason": "..." }`. Unavailable, timed-out, or malformed
  checks supply no blocker evidence and stay retryable. A structured proposal
  cannot self-confirm.
- The resolver runs every `ownerDependencyProbes` entry matching the blocker
  category as an asynchronous, time-bounded OS process without a shell. Exit
  code 0 is `resolved`, non-zero is `unresolved`, and a spawn error/timeout is
  `unknown`. The process receives the goal revision, category, action, and
  session id in environment variables. The shipped defaults configure no
  probes; when no probe matches a category, ordered owner messages after
  validation (including confirmed `user-question-reply` answers bound to their
  `ask_user_question` call) are evaluated by the independent evaluator for
  every category, honoring later corrections and revocations. If probes are
  configured for some categories and none matches an external category, that
  category stays `unknown` until an owner reply supplies evidence or a matching
  probe is added.
- Completion is a verification proposal. Current evidence must cover every
  accepted criterion for the current revision; missing evidence becomes
  corrective work and unavailable/malformed verification schedules a retry.
- `goal_controller_propose_completion` submits structured current evidence for
  the current goal id and revision. The mechanical verifier accepts a
  workspace-relative non-empty `file` artifact (optional sha256 `digest`) or a
  `workflow` record under `.dsh/workflows/records/` with verdict `PASS`.
  Non-mechanical `assessment`/`check` evidence for current criteria goes to the
  production independent `goalControllerVerifier`, which starts the same
  read-only fresh-context evaluator bounded by `verificationTimeoutMs`.
  Mechanical missing evidence is never overridden by the semantic evaluator;
  an independently refused criterion becomes corrective work and later
  confirmation completes the goal without expanding scope.
- UI Stop (`turn/end` aborted by user) and `/goal pause` persist `PAUSED`;
  ordinary messages, restarts, and edits do not silently lift it. Objective
  edits advance the revision and invalidate prior attempts, blockers, and
  verification while preserving an explicit pause.
- `goalController.notify(sessionId, event)` exposes structured worker,
  checkpoint, guard-reset, owner-input, and dependency-cleared notifications.
  An unbound `dependency-cleared` notification only triggers an authoritative
  resolver re-check. A resolution proof in the notification requires the
  current `goalId`, `revision`, and `dependency` category/action with
  `blockerResolved: true` and evidence; stale proofs are ignored.
  `goalController.status(sessionId)` returns the read-only state projection
  (execution state, next due time, next action, required owner action).

The controller extends the native `/goal` command result with read-only
projection lines: `Execution: <STATE>`, `Next automatic attempt: <ISO time>` for
`RETRY_WAIT`, `Attempt due: <ISO time>` for `READY` with a due time, and
`Required owner action: <action>` for `WAITING_USER`. It does not register a
second command, and status reads never mutate the record or start a turn. The
extension wraps the public command service's `execute` method as a compatibility
shim until DSH exposes a native command-status extension.

## Feasibility and limits

The isolated DSH 0.2.2-rc.2 evidence is recorded in
[feasibility.md](../openspec/changes/replace-goal-continuity-with-goal-controller/feasibility.md).
It covers exclusive driver disabling, native attributed and journaled goal
rounds, `/goal` execution through the isolated DSH command dispatcher,
completion/blocker mediation, cold web-host session recovery without an
owner message, live continuation past raised technical ceilings (151 admitted
rounds with 50 provider failures and 100 intermediate answers), real process
crashes before/after admission and after a side effect, durable owner Stop and
objective-edit races, verifier outage retries, downgrade rehearsal, independent
semantic verification, probe-based owner dependency observation, and the
installed-setup acceptance path. Reproduction:

```powershell
$env:DSH_CLI = '<path to dsh 0.2.2-rc.2 CLI>'
node scripts/goal-controller-acceptance.ts
node scripts/goal-controller-acceptance.ts --only=goal_command_dispatcher
node scripts/goal-controller-acceptance.ts --only=goal_status_retry_wait
node scripts/goal-controller-acceptance.ts --only=installed_setup_owner_mfa
```

The suite creates throwaway `DSH_HOME` profiles and workspaces under the OS temp
directory and never touches the live Desktop or dev-host profile.

Known limits:

- The `/goal` status extension wraps the command service's `execute` method
  because DSH 0.2.2-rc.2 has no native command-status extension hook; upgrade to
  a native hook when DSH provides one.
- Independent completion and blocker confirmation require the configured
  subagent provider and read-only `goal-evaluator` preset. If the provider or
  preset is unavailable, the controller rejects blockers and marks semantic
  verification unavailable, retrying automatically instead of self-approving.
- Owner-dependency resolution depends on the profile's
  `ownerDependencyProbes`. With the shipped empty probe list, all categories
  are resolved by the independent owner-message evaluator; with partially
  configured probes, an uncovered external category still uses owner-message
  evaluation (or stays unknown before any reply) and the goal remains
  `WAITING_USER` until evidence or a matching probe resolves it.
- The installed Desktop runtime observed on this machine is 0.3.0-rc.5, outside
  the repository's supported `enginesDsh` range, and was not used for the probes.
