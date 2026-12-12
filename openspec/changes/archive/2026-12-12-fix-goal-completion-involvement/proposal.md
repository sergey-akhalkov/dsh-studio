# Proposal

## Why

Several sessions can work on different OpenSpec changes in the same workspace. The goal-completion guard in `HEAD` treats every active change as work that the calling session must finish. A checked task awaiting review in one session can therefore keep another session's goal active. Even an unrelated change directory with no readable `tasks.md` can prevent completion.

Workflows already records which active changes a session created or modified. Using that boundary lets a session finish its goal while other sessions continue their work. It also keeps the calling session accountable for checked tasks in every change it is involved in, including changes attributed before a restart.

## What Changes

- Limit the goal-completion guard to active changes attributed to the calling session by the existing `Session change involvement` requirement.
- Refuse completion when an involved change has an unreadable `tasks.md` or a checked task without a portable task-review `PASS`. The refusal identifies the involved change and gives the existing remedy.
- Allow the call through this guard when the session has no involved changes or when all involved plans are readable and their checked tasks have portable approval. An unrelated change can remain in flight in either case.

## Capabilities

### New Capabilities

### Modified Capabilities

- workflows: Gate goal completion on the calling session's involved changes. The Workflows engine owns the tool decision and the session attribution it depends on.

## Impact

The change affects the `@dsh-studio/plugin-workflows` host, its guard and host-wiring tests, the **Goal complete** entry in `docs/workflows.md`, and the generated plugin and setup bundle. The existing per-change approval rules continue to govern portable evidence. Archive approval and task-lane close retain their own enforcement boundaries.
