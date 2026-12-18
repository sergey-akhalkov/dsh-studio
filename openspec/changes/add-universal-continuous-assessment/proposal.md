# Proposal

## Why

In live sessions the shipped continuous-execution feature did not engage for ordinary prompts, did not run semantic assessments, and let work drift into repeated reviews without implementation progress. Owners want one periodic health check for every active session and subagent, independent of goals, OpenSpec changes, or explicit execution registration.

## What Changes

- Add a Host-owned Session Execution Review that observes every active root and subagent session regardless of prompt form, goal presence, OpenSpec change, or `execution_begin`.
- Track accumulated active work time per session and trigger a mandatory review after every 30 minutes of active work, with one shared review scheduler.
- Run deterministic process-health checks and a bounded read-only semantic review that examines complete scope, verified progress, remaining work, parallelization opportunities, bottlenecks, and red flags such as repeated reviews without intervening fixes.
- Record review findings, execute only authorized corrective actions, and verify the effect of previous remedies on the next review.
- Cover subagents hierarchically, preserve accumulated time across restarts, pause while solely waiting for the owner, and stop immediately on user stop or completion.
- Replace the placeholder assessment loop with a real bounded Flash assessment and expose review state, active time, red flags, obligations, and outcomes in Workflows surfaces.
- Keep the immediate `workflows start` and turn-close repair guardrail in the separate `require-repair-before-rereview` change; Session Execution Review detects its red flags and checks its effectiveness without owning that enforcement path.

## Capabilities

### New Capabilities

- `session-execution-review`: universal observation, active-work time accounting, 30-minute periodic semantic and deterministic health reviews across roots and subagents, corrective actions, verification, persistence, stop behavior, and visibility.

### Modified Capabilities

None. The new capability supersedes conflicting periodic-assessment and intake scope decisions in the pending `add-continuous-parallel-execution` delta specs when both are synchronized.

## Impact

- **Workflows Host**: execution manager, owner intake and observation hooks, active-time accounting, scheduler, real semantic review runner, bottleneck actions, recovery, stop handling, and projection.
- **Workflows Client and observability**: read-only Session Execution Review status, active time, red flags, reviewed obligations, actions, and outcomes.
- **Workflows configuration**: enable the review layer by default with a 30-minute active interval while migrating the old assessment timer to the single review scheduler.
- **Tests and documentation**: deterministic clock and red-flag tests, live-host acceptance for ordinary prompts and subagents, restart/stop tests, setup defaults tests, and `docs/workflows.md`.
- **Setup and guidance**: generated setup defaults and working-principles guidance describing the always-on review without duplicating schedulers.
