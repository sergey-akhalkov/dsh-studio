# Autonomy

## Why `/goal` alone is not enough

`/goal` creates a durable objective. The stock `goal-round-driver` starts ordinary rounds while
the goal is active, armed, idle, and below its round cap. It stops on abnormal outcomes (max tokens,
provider error, cancellation, restart) and never re-arms an existing goal by itself after restart.
A model can also call `update_goal blocked`.

## One guard, two semantic checks

The setup keeps `/goal`, Goal Service, goal tools, and `goal-round-driver` enabled. It replaces both
old goal plugins with `@dsh-studio/plugin-goal-loop` and one read-only `preset-goal-validator`.

1. **Technical re-arm.** After max tokens, agent/provider error, technical abort, or restart, call
   `goals.resume` with backoff 5 s → 15 s → … → 1 h, repeated forever. The delay resets only after a
   completed goal round. Owner pause, Stop, complete, validated-stop, and round-limit are never
   auto-resumed.
2. **Semantic audit.** A fresh-context read-only child on another model invocation checks:
   - every model `update_goal blocked` call before it commits;
   - every eighth completed goal round, to catch a silent loop regardless of which tools were used.

There is no heuristic progress detector, tool-signature cache, no-progress counter, or custom goal
round driver. The periodic audit is deliberately simple: if the model is looping, an independent
model reads the objective and recent actions and says so. One validator call per eight full agent
rounds is cheaper and more reliable than guessing about progress from tool names and arguments.

## Validator contract

The child runs with `goal-validator` preset, `spawn` provider, another fresh model invocation, and
tools restricted to `read`, `grep`, and `glob`. It receives only the objective, proposal/audit
reason, recent actions, and workspace. It must return exactly one JSON object:

- `continue` + `reason` + mandatory concrete `nextAction`: stopping is not justified. The explicit
  blocked call is rejected with that full plan in the tool result. A periodic audit injects the plan
  into model context as a non-human `goal-loop` notice, queues it, and immediately re-arms the native
  driver; the native driver yields to the queued corrective turn. No separate corrective lifecycle is
  tracked by the plugin.
- `stop` + exact owner-only `reason`: valid only when the next step truly needs a password/secret/2FA,
  payment, physical-world action, data held only by the owner, or authority only the owner can grant,
  and independent work is exhausted. Goal becomes native `blocked` with code `validated-stop`.
- Anything else, timeout, missing provider, or malformed output is `unavailable` and never authorizes
  a stop. A periodic audit holds the goal disarmed and retries with backoff without starting rounds.

A validated stop waits for the owner's next message or `/goal resume`. Only the owner controls pause,
Stop, clear, edit, and explicit round limits. The default technical ceiling is 1,000,000.

## Removed

Both old plugins, `work_checkpoint`, independent completion and blocker evaluators, blocker
categories, grants, assumptions, OS probes, durable execution records, and legacy state are gone.
Quality review stays with tests and independent review.

## Limits

- A stopped Host cannot run the loop; work resumes on the next start.
- The validator is independent but not infallible: a wrong `continue` wastes a round, a wrong `stop`
  waits for the owner.
- Unit tests use a fake native Goal Service, followup, and validator. The real event ordering between
  the stock driver, `disarm`, corrective `followup`, and a real subagent still needs an isolated DSH
  integration run before release.
- Side effects are not exactly-once across crashes; tools and the model inspect state before repeats.
