# Proposal

## Why

With the workflows plugin enabled, every tool call in a workspace can wait up to 30 seconds on a
single cross-process admission lock and then fail with `the pre-execute gate failed internally (the
workflow lock is held by another process); the call was not run`, including plain `Read` and `Pwsh`
calls that match no workflow trigger. Startup run recovery over a large run history and per-call
journal maintenance add further latency, so sessions stall instead of progressing.

## What Changes

- Non-matching tool events evaluate definitions without acquiring the workspace admission lock,
  without awaiting run recovery or trigger-identity seeding, and without reading authenticated run
  history.
- Matching events, intake/archive authorization, and run mutations keep the existing cross-process
  admission serialization and fail-closed behavior.
- Startup run recovery still runs automatically, but unrelated tool calls no longer wait for it;
  matching events and archive checks await it before deciding.
- Ordinary shell commands skip Git branch lookup when they are not merge commands.
- Journal rotation/pruning is checked without listing and statting every retained event file on every
  append while keeping retention and size caps.

## Capabilities

### New Capabilities

### Modified Capabilities

- `workflows`: tool pre-execute evaluation latency, lock admission scope, background recovery, merge
  classification cost, and journal maintenance cost.

## Impact

Affected code: `packages/plugin-workflows/src/host/index.ts`,
`packages/plugin-workflows/src/host/journal.ts`, and their tests. No wire/API schema or stored run
format changes. Behavior for matching workflow triggers, archive gates, and journal observability is
preserved.
