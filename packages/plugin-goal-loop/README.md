# @dsh-studio/plugin-goal-loop

The stock `/goal`, Goal Service, goal tools, and `goal-round-driver` own goal state,
round prompts, admission, revision fences, and teardown. This plugin adds only two things.

- **Technical re-arm.** After max tokens, provider/agent error, technical abort, or restart,
  call `goals.resume` with exponential backoff from 5 seconds to one hour, repeated forever.
  The delay resets only after a completed goal round. Owner pause, Stop, complete,
  validated-stop, and explicit round limits are never auto-resumed.
- **Independent semantic audit.** Every model `update_goal blocked` call and every eighth
  completed goal round go to one fresh read-only validator model (`goal-validator`, restricted
  to `read`, `grep`, `glob`). Only a real owner-only dependency may stop the goal. Otherwise
  the validator must return a concrete continuation plan: an explicit stop is rejected with that
  plan, and a periodic audit injects it as a non-human `goal-loop` notice and re-arms the native
  driver. The driver yields to the queued corrective turn.

There is no heuristic progress detector, signature cache, custom round driver, durable record,
checkpoint, plan protocol, blocker category, grant, assumption, or OS probe. A validated stop is
native `blocked` with code `validated-stop` and waits for the owner's next message or `/goal resume`.
