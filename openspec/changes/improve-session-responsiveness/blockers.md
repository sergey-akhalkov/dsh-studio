# Blockers

The unchecked DSH-owned tasks below cannot be implemented in this repository. The repository
supports DSH `>=0.2.2-rc.2 <0.3.0` (`dsh.json`) and depends only on the published 0.2.2-rc.2
packages listed in `package.json` and `pnpm-lock.yaml`; the upstream packages that own these
behaviours are not shipped here. The installed workspace graph contains
`@deepseek-ai/dsh-agent@0.2.2-rc.2`, `@deepseek-ai/dsh-session@0.2.2-rc.2`,
`@deepseek-ai/dsh-tools@0.2.2-rc.2`, `@deepseek-ai/dsh-working-directory@0.2.2-rc.2`,
`@deepseek-ai/dsh-client-ui-conversation@0.2.2-rc.2`,
`@deepseek-ai/dsh-client-ui-primitives@0.2.2-rc.2` and, transitively,
`@deepseek-ai/dsh-api-session-controller@0.2.2-rc.2`. The packages
`@deepseek-ai/dsh-agent-loop`, `@deepseek-ai/dsh-client-ui-workspace` and
`@deepseek-ai/dsh-client-ui-chat` named by the design do not appear in any manifest, the lockfile,
or the installed `node_modules/.pnpm` store.

## Task classification

- **2.3 — blocked on DSH session-queue and step marks.** Plugin-side held-predecessor
  attribution to `queue-wait` is covered by `journal.test.ts`. Capturing an unforced slow DSH step
  and identifying its dominant interval and owner requires the DSH `agent-loop` queue and paired
  step boundaries (2.4); plugin code cannot emit the missing DSH preparation marks.
- **2.4 — DSH-owned (`dsh-agent-loop`), blocked upstream.** No package contains the required
  paired boundaries for `turn/start` to first `step/start`, `tools.resolve()`,
  `systemPrompt.assemble()`, recorder return to `step/start`, request to first chunk, or client
  Open/Stop click to frame. `@deepseek-ai/dsh-session@0.2.2-rc.2`
  (`lib/types/types.d.ts:268,279,284,289,338,352,401`) defines `turn/start`, `turn/end`,
  `step/start`, `step/end`, `assistant/message`, `assistant/attempt` and `request/header`/
  `request/context`, but no tool-resolution, prompt-assembly, recorder-return or first-chunk
  boundary; `assistant/attempt` is a durable settlement record, not a first-chunk mark.
  `@deepseek-ai/dsh-agent@0.2.2-rc.2` exposes only `AgentStatus` (`idle`/`running`) and
  `Agent.cancel(cause, options?): void` (`lib/types/runtime-types.d.ts:110,170-207`); its
  `agent/pre-step` payload carries a cancellation `AbortSignal` (`runtime-types.d.ts:328-338`),
  not step-phase marks. The Workflows reader now accepts the documented DSH session mark contract
  (`step/phase`/`agent/step-phase` marks paired by `executionId`, plus `step/phases` records) and
  merges it with the Workflows journal, but plugin reader support cannot create upstream marks and
  live DSH measurements remain unavailable until the compatible host emits them.
- **2.6 — DSH-owned (`dsh-agent-loop` event dispatch and listener chain), blocked upstream.** The
  Workflows plugin can wrap only its own `agent/pre-step` listener, now recorded under
  `listener:agent/pre-step:workflows:before|after`. Other installed listeners (for example
  `plugin-loop-guard` and `plugin-goal-continuity`) register directly on the host dispatcher and
  cannot be observed or identified around their own `next()` by Workflows. Distinguishable
  per-listener chain marks require DSH dispatch instrumentation and a stable listener identity per
  registration; the Workflows reader test covers the expected marks synthetically but the installed
  DSH `0.2.2-rc.2` packages have no such event.
- **3.4 — blocked on 2.3/2.4 and a compatible DSH build.** The plugin-owned pre-step work in
  3.1–3.3 is implemented and tested, but replaying the unforced slow case and proving the
  before/after reduction on the same pair of marks requires the missing DSH trace and the owning
  DSH component when the dominant interval is outside Workflows.
- **4.1 — DSH-owned (`dsh-client-ui-workspace`), blocked upstream.** The workspace editor package
  is absent from the dependency graph. `@deepseek-ai/dsh-client-ui-conversation@0.2.2-rc.2`
  (`lib/types/index.d.ts`) exposes only conversation preferences (`busyEnter`) and
  `@deepseek-ai/dsh-client-ui-primitives@0.2.2-rc.2` only presentation primitives; there is no
  composer/workspace `connectBlank`/`replaceMain` API. A plugin cannot paint an editable composer
  before the client creates the workspace editor (design, "Deliver each change through its
  owner").
- **4.2 — DSH-owned (`dsh-agent-loop`, `dsh-client-ui-chat`), blocked upstream.** The chat UI
  package is absent, and the installed agent/session packages expose no preparation-versus-
  model-wait phase status or marks for chat status. Plugin code cannot change how
  `dsh-client-ui-chat` derives "Deep diving" from `turn/start`.
- **4.3 — DSH-owned (`dsh-client-ui-chat`, `dsh-api-session-controller`), blocked upstream.**
  The chat UI package is absent. In `@deepseek-ai/dsh-api-session-controller@0.2.2-rc.2`,
  `SessionCancelRequest` carries only `{ sessionId }` and `SessionCancelValue` only
  `{ accepted: true }` (`lib/types/types.d.ts`, "Active-turn cancellation request"/"Receipt
  after cancellation is admitted to the live Agent"); `commands.d.ts` documents `cancel()` as an
  acknowledgement that cancellation was requested, and the client contract
  (`lib/types/client/contract/session.d.ts:119-121`) exposes only
  `cancel(): Promise<RemoteResult<{ accepted: true }>>`. There is no turn identity in the
  request/reply and no completion status, so plugin code cannot implement the DSH chat
  "Stopping..." frame or bind replies to the owning turn in that UI.
- **4.4 — DSH-owned integration exercise, blocked on 4.1–4.3 and 4.5.** Verifying Stop while
  queued, during preparation, streaming and tool calls (operation exit, cleanup, final status,
  draft and pending-message retention) requires the DSH client chat/workspace UI and the upstream
  agent-loop/session-controller cancellation contract. Plugin tests cover only plugin pre-step
  cancellation, not DSH UI or agent-loop phases.
- **4.5 — DSH-owned (`dsh-agent-loop`, `dsh-api-session-controller`), blocked upstream.**
  Propagating a synchronous abort phase signal through DSH fingerprinting, the session queue,
  history work, shared access, intent handling, authoritative cancellation acknowledgement and
  idempotent repeats requires upstream source/API changes. `@deepseek-ai/dsh-agent@0.2.2-rc.2`
  has `Agent.cancel(...): void` and `whenIdle()` (whole-agent quiescence, not a per-turn
  completion receipt; `lib/types/runtime-types.d.ts:170-207`), and
  `@deepseek-ai/dsh-api-session-controller@0.2.2-rc.2` returns only the `{ accepted: true }`
  request receipt above. Neither package exposes the synchronous phase signal or authoritative
  cancellation completion API; the `agent-loop` package is not present in this repository.
  Plugin code honours the `agent/pre-step` signal it receives and honours cancellation in its
  own waits, but cannot alter DSH's queue or controller.
- **5.1 — blocked on a compatible DSH build.** Running the setup in an isolated profile with an
  updated compatible DSH build requires that release. The repository pins DSH packages to
  `0.2.2-rc.2` and no compatible DSH CLI/host is installed (`dsh --version` is unavailable to
  the harness; the Desktop runtime `versions.json` lists only Node/pnpm); the supported range
  excludes 0.3.x. `docs/bench-session-responsiveness.json` records `dsh: { version: "unknown",
  compatible: false, source: "unavailable" }`.
- **5.2 — blocked on 2.4/2.6/4.1–4.4 and the compatible DSH build.** Repeating the baseline at both
  history sizes and comparing click-to-frame, Open-to-ready, `turn/start` to first `step/start`
  and request-to-first-chunk p95 values requires the DSH marks and client feedback above. The
  bench harness now groups all five DSH intervals under each history size, accepts compatible
  client/server samples with `--dsh-measurements`, checks each size group against the independent
  p95 thresholds, rejects any exceeding group, and keeps old or incompatible builds' intervals
  explicitly `unavailable`; without a compatible build it cannot pass acceptance on live
  measurements (`docs/bench-session-responsiveness.json` records that incomplete state).

## Plugin-owned status

Checked plugin-owned tasks 1.1, 1.2 and 3.1–3.3 were audited against the local task-review
findings; tasks whose behavior changed in this repair (1.3, 2.1, 2.2, 2.5) are implemented in the
worktree and deliberately left unchecked until their independent reviews pass. The plugin-owned
implementation and regression tests cover merging Workflows journal spans with DSH session marks,
pairing DSH start/end marks by execution id without cross-step pairing, allow-list field filtering,
distinguishable Workflows listener identity, completed background intent spans tied to the
originating step without blocking pre-step, per-history-size bench threshold validation, and
prepared-history revision freshness under shared admission (including the intent handler and
turn-close review dispatch), cross-process admission locking, incomplete-history refusal,
cancellable ordered pre-step queues, bounded phase spans, held-predecessor `queue-wait`
attribution, legacy phase placeholders, and Git abort propagation. Tasks 2.3, 2.4, 2.6, 3.4,
4.1–4.5, 5.1 and 5.2 remain open with the concrete upstream blockers above; unchecked tasks are
intentionally not ticked.
