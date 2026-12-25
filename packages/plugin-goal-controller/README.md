# @dsh-studio/plugin-goal-controller

Host-only Goal Controller for DeepSeek Harness. It is the single automatic
goal-round starter in the shipped target composition, with the stock
`goal-round-driver` disabled and the legacy goal-continuity supervisor in
checkpoint-only mode (`supervise: false`). A mounted controller also suppresses
legacy supervision automatically even when an older profile config leaves
`supervise` at its default.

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

| Option                  | Default                                       | Meaning                                                                   |
| ----------------------- | --------------------------------------------- | ------------------------------------------------------------------------- |
| `enabled`               | `true`                                        | Mount the controller.                                                     |
| `retryDelaysMs`         | `[5000,15000,60000,300000,900000]`            | Bounded retry schedule in milliseconds.                                   |
| `leaseMs`               | `120000`                                      | Attempt lease before reconciliation releases an unadmitted claim.         |
| `reconcileIntervalMs`   | `30000`                                       | Fallback reconciliation period for lost notifications and waiting checks. |
| `roundCeilingIncrement` | `1000`                                        | Added to a default technical DSH round ceiling.                           |
| `verificationTimeoutMs` | `60000`                                       | Bound on one verifier invocation before it is retried as unavailable.     |
| `mountProviders`        | `true`                                        | Provide the production evaluator/blocker/resolver services when absent.   |
| `evaluator`             | `{ provider: spawn, preset: goal-evaluator }` | Fresh-context read-only subagent policy for independent checks.           |
| `ownerDependencyProbes` | `[]`                                          | Owner-configured OS probe commands that observe dependency resolution.    |

The generated setup layer ships the controller enabled, disables
`goal-round-driver`, and runs `dsh-studio-goal-continuity` with
`supervise: false` so its checkpoint tool and close gates stay mounted for
Workflows. It also mounts `preset-goal-evaluator`, a read-only preset used for
independent semantic completion checks and blocker confirmation. The composition
validator keeps separate baseline and target proofs; the shipped defaults use
target mode. Rollback restores the previous setup; goal history and owner data
stay in the session log and the durable execution record remains ignorable host
data.

## Verification

The controller provides production `goalControllerVerifier`,
`goalControllerBlockerVerifier`, and `goalControllerBlockerResolver` services
unless another plugin has already mounted them (`mountProviders: false` keeps
those ports injectable for tests). Independent completion and blocker checks
run in a fresh-context read-only subagent through the configured provider and
`goal-evaluator` preset; the call is bounded by `verificationTimeoutMs`.
Mechanical evidence still completes without a model call. The mechanical
verifier accepts only current structured evidence covering every criterion for
the current revision:
workspace-relative non-empty `file` artifacts (optional sha256 `digest`) and
`workflow` records under `.dsh/workflows/records/` with verdict `PASS`.
Checkpoint self-claims, stale revisions, failed artifacts, missing mechanical
evidence, and malformed, unavailable, quota-exhausted, or timed-out
verification never complete a goal. Non-mechanical `assessment`/`check`
evidence goes to the independent evaluator; its refusal becomes corrective work
and its unavailability or malformed output schedules a retry.

Structured owner-only blocker proposals require independent confirmation from
the read-only evaluator. Dependency resolution is observed by running every
configured `ownerDependencyProbes` entry matching the blocker category as an
OS process without a shell; exit code 0 means resolved, non-zero means
unresolved, and spawn errors/timeouts mean unknown. Blockers that need real
owner action can configure a probe (for example MFA completion or payment state)
in the owning profile; a synthetic local owner action can use the same probe
mechanism. An unbound `goalController.notify(..., { kind: 'dependency-cleared'
})` only triggers an authoritative resolver re-check; embedded
`blockerResolved`/`evidence` is accepted only when bound to the current
`goalId`, `revision`, and `dependency` category/action. Stale proofs for another
goal or cleared blocker are ignored.

The controller decorates the existing native `/goal` command result with
read-only `Execution: <STATE>`, next automatic attempt time for
`RETRY_WAIT`/`READY`, and `Required owner action` for `WAITING_USER`; it does
not register a duplicate command, and status reads never start work or mutate
the record. This compatibility shim wraps the public command service's
`execute` method until DSH ships a native command-status extension.
The isolated real-Host acceptance suite is
`scripts/goal-controller-acceptance.ts`; results are recorded in the change's
`feasibility.md`. It includes `goal_command_dispatcher`, which creates a goal
through `/goal` via the real DSH command dispatcher with the stock driver
disabled and the legacy supervisor excluded, `goal_status_retry_wait`, which
checks the extended `/goal` execution state and next retry time, and
`installed_setup_owner_mfa`, which installs the packed setup bundle in an
isolated profile and proves independent blocker confirmation and probe-based
resolution through the shipped composition. The owner-only login/MFA dependency
is synthetic/local per the 2026-12-18 owner decision; the probe runs as an
owner-configured OS process, and the test fixture writes only the local approval
marker.
