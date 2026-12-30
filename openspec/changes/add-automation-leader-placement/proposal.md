# Proposal

## Why

Some Automation tasks must run on every PC, such as weekly Git cleanup, while others must run on
only one PC of a Remote agents cluster so the same project work is not repeated. DSH `0.4.0-rc.1`
Schedule has no placement field or admission hook, but its reminders enter a Session before the
model runs. A plugin can therefore keep the scheduler unchanged and block a leader-only reminder
from reaching the model on a non-leader.

This change adds one shared Host service in `plugin-remote-agents` so task-creating plugins do not
each reimplement message parsing, leader checks, or filtering. No DSH package changes are required.

## What Changes

- Add the Host service `automationPlacement` in `plugin-remote-agents` with a durable local registry
  of tasks marked `leader`, a helper that creates and registers a leader-only Schedule task, and
  methods to mark, clear, and list tasks.
- Register one `agent/pre-step` waterfall in `plugin-remote-agents`. It recognizes Schedule
  reminders, drops leader-only reminders when the local PC does not hold the active quorum-backed
  leader lease, preserves ordinary tasks and other Messages, and short-circuits fully suppressed
  steps without a model call.
- Keep the stock Schedule behavior: delivery receipts, Sessions, and the next occurrence still
  update on every PC.
- Provide a test-only canary fixture, not included in the shipped setup, that creates harmless
  `canary-leader` and `canary-all` tasks for live verification on two PCs.
- Do not change DSH, the Automation tasks editor, Git cleanup, or the Schedule storage format.
  A manual Client settings toggle is out of scope for this change.

**Full-lifecycle multi-session load scenario.** With the Remote agents Host active, two live
Sessions, one busy turn, queued next-turn input, a one-shot leader-only reminder, a recurring
leader-only reminder, a mixed recurring batch containing a leader-only and an ordinary task, and an
external `submit()` observation, this change reproduces and verifies the complete lifecycle. It
runs with the local PC as leader, as follower, after lease loss and regain, and across plugin
unload and reload while reminders remain queued. It verifies that only leader-only reminders are
suppressed on non-leaders, ordinary Messages and later `agent/pre-step` listeners remain intact,
a normal next-turn Message queued behind a suppressed reminder reaches the model after that turn
becomes idle without new external input, a fully suppressed step has no model request or
`step/start`, and Schedule receipts and next occurrences are unchanged.

## Capabilities

### New Capabilities

- `automation-placement`: Host placement service, durable local leader-only registry, Schedule
  reminder filtering at `agent/pre-step`, and its failure boundaries.

### Modified Capabilities

None.

## Impact

- `packages/plugin-remote-agents` Host implementation and tests; no DSH, Schedule, setup defaults,
  or Client UI changes.
- A test-only canary fixture used for live acceptance, not shipped in the default setup.
- Existing tasks remain ordinary `all` tasks; no task storage migration and no cluster replication
  of task definitions or placement markers.
