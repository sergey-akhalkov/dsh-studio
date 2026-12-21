# Goal Controller

`@dsh-studio/plugin-goal-controller` (`dsh-studio-goal-controller`) replaces the
stock `goal-round-driver` and the supervisory half of `goal-continuity` with one
ordered continuation policy in DSH Host.

## Composition

The setup bundle ships `dsh-studio-goal-controller` disabled and preserves the
previous verified goal execution stack: the stock `goal-round-driver` stays
enabled and `dsh-studio-goal-continuity` runs its legacy supervisor
(`supervise: true`). The controller remains available to standalone installs
and isolated probes; production activation in the setup remains gated on the
recorded feasibility evidence, including the `/goal` command-dispatcher probe
and independent blocker verification deployment.

An opt-in composition inserts `dsh-studio-goal-controller` enabled with its
retry schedule, lease, reconciliation interval, verification timeout, and
round-ceiling increment, sets `goal-round-driver` `disabled: true`, and sets
`dsh-studio-goal-continuity` `supervise: false`, keeping the `work_checkpoint`
tool and checkpoint close gates mounted for Workflows while retiring supervisor
holds, question assumptions, and mandatory blocker review. A mounted controller
also yields the legacy supervisor automatically even if an older saved profile
config leaves `supervise` at its default. Rollback restores the prior driver
and supervisor; session history and owner data are retained.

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
state is rebuilt from the Goal Service and session history; legacy
`.dsh/goal-continuity` holds, counters, assumptions, and grants have no
continuation authority.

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
- Completion is a verification proposal. Current evidence must cover every
  accepted criterion for the current revision; missing evidence becomes
  corrective work and unavailable/malformed verification schedules a retry.
- `goal_controller_propose_completion` submits structured current evidence for
  the current goal id and revision. The default mechanical verifier accepts a
  workspace-relative non-empty `file` artifact (optional sha256 `digest`) or a
  `workflow` record under `.dsh/workflows/records/` with verdict `PASS`.
  Non-mechanical assessment is supplied through the optional
  `goalControllerVerifier` service; verification is bounded by
  `verificationTimeoutMs` and a timeout, unavailable, quota-exhausted, or
  malformed result is retried automatically without accepting completion.
- UI Stop (`turn/end` aborted by user) and `/goal pause` persist `PAUSED`;
  ordinary messages, restarts, and edits do not silently lift it. Objective
  edits advance the revision and invalidate prior attempts, blockers, and
  verification while preserving an explicit pause.
- `goalController.notify(sessionId, event)` exposes structured worker,
  checkpoint, guard-reset, owner-input, and dependency-cleared notifications.
  `goalController.status(sessionId)` returns the read-only state projection
  (execution state, next due time, next action, required owner action).

Existing `/goal` output shows phase, blocker message, rounds, and activation;
required owner action is projected through `blockedReason.message`. Next-attempt
time is available through `goalController.status()`. Extending the stock `/goal`
text itself would require a DSH command-status extension because duplicate
command names are refused.

## Feasibility and limits

The isolated DSH 0.2.2-rc.2 evidence is recorded in
[feasibility.md](../openspec/changes/replace-goal-continuity-with-goal-controller/feasibility.md).
It covers exclusive driver disabling, native attributed and journaled goal
rounds, `/goal` execution through the isolated DSH command dispatcher,
completion/blocker mediation, cold web-host session recovery without an
owner message, live continuation past raised technical ceilings (151 admitted
rounds with 50 provider failures and 100 intermediate answers), real process
crashes before/after admission and after a side effect, durable owner Stop and
objective-edit races, verifier outage retries, downgrade rehearsal, and
verified end-to-end completion. Reproduction:

```powershell
$env:DSH_CLI = '<path to dsh 0.2.2-rc.2 CLI>'
node scripts/goal-controller-acceptance.ts
node scripts/goal-controller-acceptance.ts --only=goal_command_dispatcher
```

The suite always creates throwaway `DSH_HOME` profiles and workspaces under the
OS temp directory and never touches the live Desktop or dev-host profile.

Known limits:

- Stock `/goal` status shows phase, blocker message, rounds, and activation;
  next-attempt time is exposed by `goalController.status()` rather than the
  `/goal` text, which needs a DSH command-status extension.
- Only mechanical evidence has a built-in verifier. A deployment needing
  semantic assessment must provide the optional `goalControllerVerifier`
  service; without it, `check`/`assessment`/`checkpoint` claims cannot complete.
- The owner-only login/MFA acceptance is synthetic/local per the 2026-12-18
  owner decision: a structured blocker is validated, a local owner approval
  marker resolves the dependency, and the controller resumes automatically
  without an external credential or MFA service.
- The installed Desktop runtime observed on this machine is 0.3.0-rc.3, outside
  the repository's supported `enginesDsh` range, and was not used for the probes.
