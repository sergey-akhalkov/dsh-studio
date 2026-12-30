# @dsh-studio/plugin-goal-loop

The stock `/goal`, Goal Service, goal tools, and `goal-round-driver` own goal state,
round prompts, admission, revision fences, and teardown. This plugin adds direct-message
goal continuity, technical re-arm, and independent stop validation without creating a
second goal driver.

## Direct-message continuity

A published root `user/message` with a direct human source is recorded without mutating
the goal during session event publication. At the next `llm/stream` request boundary,
the plugin re-reads the current goal and owner controls:

- no goal, cleared, or `complete` -> `create` an active, armed goal from the bounded
  direct-message text;
- `active` and `disarmed` -> `resume`;
- `active` and `armed` -> leave unchanged;
- `paused`, owner-stopped, audit-held, `validated-stop`, `round-limit`, and other technical
  blocks -> leave their owner or retry policy intact.

A rejected, removed, or failed pre-step publishes no direct message and creates no goal.
An aborted model request is checked before mutation and clears the one-shot trigger.
The host never rewrites the objective on every message; the current agent reconciles
scope with the existing goal tool and completes a fully satisfied auto-created goal in
the same turn. The trigger and the bounded turn evidence are kept separately so the
validated-stop resume gate can inspect the current turn's direct messages.

There is no heuristic progress detector, signature cache, custom round driver, durable
record, checkpoint, plan protocol, blocker category, grant, assumption, or OS probe.

## Blocker and resume rules

A blocker is only an exhausted authorized route where the next step needs the user's
direct physical action or unique user knowledge or authority. Review findings, FAIL
verdicts, missing tests, red CI, build or tool errors, dependencies, rate limits,
technical waits, owner pause/Stop/clear, and round limits are not blockers.

Every model `update_goal blocked` call and every eighth completed goal round go to one
fresh read-only validator model (`goal-validator`, restricted to `read`, `grep`, `glob`).
A user-only stop becomes native `blocked` with code `validated-stop` and the visible
message `Waiting for you: <exact action>`. Technical round limits are reported separately
from waiting for the user; queue and prompt failures remain technical retries.

An agent `update_goal resume` from `validated-stop` is gated by a fresh read-only
validator that checks the direct human messages of the current turn against the recorded
dependency. Ambiguous, unrelated, or absent messages and validator unavailability deny
resume. The explicit owner `/goal resume` command remains the owner bypass.

## Technical re-arm and audit

After max tokens, provider/agent error, technical abort, or restart, the plugin calls
`goals.resume` with exponential backoff from 5 seconds to one hour, repeated forever;
the delay resets only after a completed goal round. Owner pause, Stop, complete,
validated-stop, and explicit round limits are never auto-resumed.

Every eighth completed goal round triggers the independent audit. A `continue` verdict
injects a bounded non-human `goal-loop` notice with a concrete continuation plan and
re-arms the native driver; the driver yields to the queued corrective turn. Unavailable
or malformed validation never authorizes a stop and is retried without starting rounds.
