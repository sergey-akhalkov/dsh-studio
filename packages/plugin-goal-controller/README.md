# @dsh-studio/plugin-goal-controller

Host-only Goal Controller for DeepSeek Harness. It is designed as the single
automatic goal-round starter in the prepared target composition, with the stock
`goal-round-driver` disabled and the legacy goal-continuity supervisor in
checkpoint-only mode (`supervise: false`). The shipped setup row is disabled and
production activation is forbidden until the mandatory prerequisites in the
change feasibility record pass. A mounted controller also suppresses legacy
supervision automatically even when an older profile config leaves `supervise`
at its default, but that does not waive activation prerequisites.

## Model

Six execution states (`READY`, `RUNNING`, `RETRY_WAIT`, `WAITING_USER`,
`PAUSED`, `COMPLETED`) are projections over the DSH Goal Service phases and the
owning session log. The controller keeps one durable execution record per
session (`storageDomain` domain `goal_controller`, table `executions`) and
reconciles it against authoritative session history on startup and every
notification.

One pure ordered decision function (`decide` in `lib/index.js`) handles owner
commands, revisions, round outcomes, technical failures, worker/checkpoint
notifications, timers, completion proposals, blocker proposals, verification
results, and reconciliation. Every unfinished goal outside `WAITING_USER` and
`PAUSED` has either a live attempt or a scheduled automatic action.

- `agent/pre-step` fences goal-source messages: only the controller's persisted
  attempt (message id, goal id, revision, next round) may enter; forged or stale
  goal messages are rejected.
- `tools/pre-execute` denies model `update_goal complete/blocked` mutations and
  routes them to verification or structured blocker validation.
- Successful `work_checkpoint outcome=done` is a verification proposal, never a
  terminal transition.
- `goal_controller_propose_completion` accepts current structured evidence for
  every accepted criterion. Completion still commits only after verification.
- UI Stop (`turn/end` with `aborted.user`) and `/goal pause` persist `PAUSED`;
  only explicit owner resume or verified dependency resolution clears the
  corresponding control. Ordinary messages do not resume a paused goal.
- Backoff is bounded: 5s, 15s, 1m, 5m, 15m with ±10% jitter, then repeated at the
  cap; known reset times and external waits schedule a timer without model calls.
- Explicit owner round limits are read from goal tool calls and remain binding.
  Default technical ceilings are raised by `roundCeilingIncrement` through a
  Goal Service edit that preserves the objective.

## Configuration

| Option                  | Default                            | Meaning                                                                   |
| ----------------------- | ---------------------------------- | ------------------------------------------------------------------------- |
| `enabled`               | `true`                             | Mount the controller.                                                     |
| `retryDelaysMs`         | `[5000,15000,60000,300000,900000]` | Bounded retry schedule in milliseconds.                                   |
| `leaseMs`               | `120000`                           | Attempt lease before reconciliation releases an unadmitted claim.         |
| `reconcileIntervalMs`   | `30000`                            | Fallback reconciliation period for lost notifications and waiting checks. |
| `roundCeilingIncrement` | `1000`                             | Added to a default technical DSH round ceiling.                           |
| `verificationTimeoutMs` | `60000`                            | Bound on one verifier invocation before it is retried as unavailable.     |

The generated setup layer ships the controller row `disabled: true` and keeps
the previous verified composition (`goal-round-driver` enabled,
`dsh-studio-goal-continuity` `supervise: true`), preserving Workflows and its
checkpoint gates. The composition validator has separate baseline and target
proofs; the shipped defaults and expected validator mode remain baseline until
the single activation switch task passes every prerequisite. Rollback restores
the previous setup; goal history and owner data stay in the session log and the
durable execution record remains ignorable host data.

## Verification

`verify` and `resolveBlocker` are injectable ports on the runtime, and a mounted
plugin may provide the optional `goalControllerVerifier` service for bounded
independent semantic assessment. No production evaluator is shipped, so
activation is forbidden for non-mechanical criteria. The default mechanical
verifier accepts only current structured evidence covering every criterion for
the current revision:
workspace-relative non-empty `file` artifacts (optional sha256 `digest`) and
`workflow` records under `.dsh/workflows/records/` with verdict `PASS`.
Checkpoint self-claims, stale revisions, failed artifacts, and malformed,
unavailable, quota-exhausted, or timed-out verification never complete a goal.
The optional `goalControllerBlockerVerifier` service supplies the required
independent check for structured owner-only blocker proposals; without it
proposals are rejected and activation is forbidden. The optional
`goalControllerBlockerResolver` service must be deployed to observe dependency
resolution. An unbound `goalController.notify(..., { kind: 'dependency-cleared'
})` only triggers an authoritative resolver re-check; embedded
`blockerResolved`/`evidence` is accepted only when bound to the current
`goalId`, `revision`, and `dependency` category/action. Stale proofs for another
goal or cleared blocker are ignored. Native `/goal` output currently omits the
next automatic retry time during `RETRY_WAIT`; the read-only
`goalController.status()` service exposes `nextDueAt`, but does not replace the
required native status extension.
The isolated real-Host acceptance suite is
`scripts/goal-controller-acceptance.ts`; results are recorded in the change's
`feasibility.md`. It includes `goal_command_dispatcher`, which creates a goal
through `/goal` via the real DSH command dispatcher with the stock driver
disabled and the legacy supervisor excluded, and `goal_status_retry_wait_gap`,
which confirms the upstream native `/goal` status gap. Its owner-only login/MFA
scenario is synthetic/local per the 2026-12-18 owner decision and uses the
acceptance driver's test-only verifier/resolver and local approval marker; it
does not prove the shipped composition.
