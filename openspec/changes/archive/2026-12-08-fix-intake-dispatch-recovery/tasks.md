# Tasks

## 1. Retryable dispatch — `packages/plugin-workflows/src/host/executors.ts`, `packages/plugin-workflows/test/executors.test.ts`

- [x] 1.1 Read the turn signal before the dispatch: an already aborted signal settles the step
      `open` with `attempts + 1`, no tool evidence, and the run status unchanged.
- [x] 1.2 Keep a command that ran and failed terminal, including when a cancel lands after its
      result. Apply the bound to intake steps only; `task-review` keeps its own policy.
- [x] 1.3 Cover both: an aborted signal dispatches nothing and leaves the step open; a non-zero exit
      with a late cancel stays failed; a `task-review` step keeps its current status.

## 2. Idempotent intake step — `packages/plugin-workflows/src/host/intake.ts`, `packages/plugin-workflows/src/host/evidence.ts`

- [x] 2.1 Verify an intake step's evidence before dispatching and settle `done` when it passes.
- [x] 2.2 In `toolCheck` (`evidence.ts`), parse the tool command and the name with the gate's parser,
      so the bare, `rtk`, `pnpm exec`, and quoted-name forms of `openspec new change <name>` match
      the step's `openspec new change {name}`; `commandMatches` alone is not sufficient.
- [x] 2.3 Cover it in `packages/plugin-workflows/test/intake.test.ts` and
      `test/retire-gates.test.ts`: every form settles `done` with zero dispatches and no `failed`
      run; the matcher keeps its existing cases.

## 3. Gate and close path — `packages/plugin-workflows/src/host/gates.ts`, `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/test/gates.test.ts`

- [x] 3.1 Allow the agent's own create-change call while its run waits on that step, accept a
      `failed` run as resumable, and cover both in `test/gates.test.ts`.
- [x] 3.2 Pass the turn stop signal into the advance from the close handler, and carry an explicit
      `not-started` outcome in the tool adapter; an empty or lost result without it is not a refusal.
- [x] 3.3 Stop the close gate from writing `attempts`: it keeps its own steer count, and the dispatch
      counter survives the turn boundary. Cover the full cycle in `test/gates.test.ts`: after three
      refusals the persisted step keeps `attempts: 3`, the next close dispatches nothing, and the
      agent's own call is still allowed.
- [x] 3.4 Distinguish a host refusal on a live turn (persist the attempt) from a user stop (persist
      nothing); cover both through the close handler.

## 4. Verification — sequential, after the three groups above

- [x] 4.1 Run `pnpm exec vitest run packages/plugin-workflows/test/` and the repository typecheck.
- [x] 4.2 Rebuild the plugin and confirm the intake resumes a failed run and creates the change from
      the agent's own call in the bare and `pnpm exec` forms.
