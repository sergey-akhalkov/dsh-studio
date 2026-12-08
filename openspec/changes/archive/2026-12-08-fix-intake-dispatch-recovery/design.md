# Design

## Context

`runToolStep` catches every dispatch failure and stamps the step and the run `failed`. `intake.ts`
keeps that terminal for every definition except `task-review`. The pre-execute gate denies the agent's
own call while a run is `running` and treats only `interrupted` and `blocked` runs as resumable. The
turn-close handler dispatches owned tool steps while the turn is stopping, so the host can abort the
call before it runs.

## Decisions

### D1: Two counters, one per question

A retryable dispatch needs two independent facts, and today one number serves both:

- `attempts` — how many times the engine's own dispatch was refused before start. It bounds the
  automatic retry and MUST survive a turn boundary. The close handler's steer bookkeeping must never
  write this counter; it keeps its own message count.
- the steer count — how many times the agent was told about the step this turn.

`runToolStep` increments `attempts` only for a refusal before start; the close gate never rewrites
it. Past `MAX_TOOL_STEP_ATTEMPTS` the engine stops dispatching and the gate names the agent's own
`openspec new change <name>` call as the remedy. The bound applies to intake steps only; every other
definition, including `task-review`, keeps its own policy.

### D2: The evidence check must parse the command the way the gate does

A successful `create-change` must settle from the agent's call in the bare, `rtk`, `pnpm exec`, and
quoted-name forms. That requires the tool evidence check — `toolCheck` in `evidence.ts`, not only
`commandMatches` — to parse the command and the name with the gate's parser, so
`pnpm exec openspec new change "auth"` matches the step's `openspec new change {name}`. `commandMatches`
alone is not enough: it normalizes prefixes, not quoting or spacing.

### D3: The agent's own call is the step's action

The gate allows the matching `openspec new change <name>` while the run waits on `create-change`, and
`isResumableIntake` accepts `failed`, so a retry resumes the existing run instead of creating a
second one. Before dispatching, an intake step verifies its own evidence and settles `done` when it
passes.

### D4: A host refusal and a user stop are different events

- Host refusal before start on a live turn (the adapter reports that the call never dispatched):
  persist the step open with `attempts + 1`; the next close retries.
- A sandbox runner failure before the command body ran (including the native structured
  `SANDBOX_UNAVAILABLE` error with no shell value) is that same not-started refusal on a live
  turn: the step stays open with one more attempt and no evidence, and the next close retries.
- User stop: persist nothing and steer nothing; the run keeps its last persisted state, per the
  existing turn-close contract. The next turn owns the obligation. A plain non-zero result the
  command already produced is the exception: it is a fact the stop cannot undo and is persisted
  (D5), so the next turn cannot turn the settled failure back into a retry. An `ABORTED` result
  from a started call and a sandbox runner failure carry no command outcome and stay in the
  persist-nothing branch.

The adapter must carry an explicit `not-started` outcome. An empty or lost result without that
confirmation is not a refusal: it is recovered as a failure of the advance, without an automatic
redispatch.

### D5: The close path carries the signal

The close handler passes the turn signal into `advanceIntake` and the adapter, so the classification
in D4 is possible. A stop that arrives after the result never reclassifies a confirmed non-zero exit,
and the confirmed failure is persisted without the turn-stop fence so the next close cannot
re-dispatch the command. Only a plain numeric non-zero exit is confirmed: the registry replaces a
cancelled call's result with `ABORTED`, the sandbox reports a synthetic code or a structured
`SANDBOX_UNAVAILABLE` error when the command never ran, and a lost result carries no code at all, so
none of them is read as a command failure.

## Alternatives rejected

- Parsing the host's abort message alone: a host-owned string, fragile.
- Dropping the signal from the dispatch: the call would run after the turn, losing cancellation.
- Making `create-change` a pure `main` step: the engine loses its own creation path.

## Risks

- A genuine command failure still ends the run; the evidence check cannot mask it because no file
  exists then.
- A permanently aborted dispatch escalates to the agent's own call after the attempt bound.

## Risk posture

- Trust boundary: the pre-execute gate compares the agent's invocation with the step's declared
  command; the allowed call ids and completed runs are host-authenticated. No request text reaches
  the CLI without that comparison.
- State loss: a persisted refinement that drops the open step or its attempt count, or a steer that
  resets it, is the failure this change exists to prevent; it is P0.
- Defect budget: P0 is a lost retryable step, a reset attempt bound, or a call that runs without the
  gate allowing it. Everything else is P1 hardening.

## Visual contract

No mockup: the change alters no control, layout, or colour.
