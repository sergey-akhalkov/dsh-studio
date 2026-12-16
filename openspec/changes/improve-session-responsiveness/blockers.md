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

- **1.2 — blocked on DSH marks.** The bench harness can measure only plugin-owned history
  verification and revision proofs. The five DSH-side intervals (Open/Stop click-to-frame,
  Open-to-ready, `turn/start` to first `step/start`, request-to-first-chunk) are reported as
  explicitly `unavailable` because the installed packages expose no interaction or paired phase
  marks; `docs/bench-session-responsiveness.json:84-103` records the same. The task explicitly
  leaves DSH-side intervals unavailable until a compatible DSH build supplies their marks (2.4).
- **2.3 — blocked on DSH session-queue and step marks.** Holding a predecessor in the session
  queue and attributing an unforced slow step to its dominant interval requires the DSH
  `agent-loop` queue and paired step boundaries. Plugin-side `queue-wait`/`shared-wait` records
  exist and are covered by plugin tests, but plugin code cannot observe or inject a hold into the
  DSH session queue or emit the missing DSH preparation marks (2.4).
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
  not step-phase marks. Plugin reader support cannot create upstream marks.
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
- **5.2 — blocked on 2.4/4.1–4.4 and the compatible DSH build.** Repeating the baseline at both
  history sizes and comparing click-to-frame, Open-to-ready, `turn/start` to first `step/start`
  and request-to-first-chunk p95 values requires the DSH marks and client feedback above. The
  bench currently reports only plugin-owned cold/warm history and revision-proof intervals and
  marks the five DSH intervals `unavailable` (`docs/bench-session-responsiveness.json:84-103`).

## Plugin-owned status

Checked plugin-owned tasks 1.1 and 2.1–2.2 and 3.1–3.3 were audited against the local task-review
findings. The plugin-owned implementation and regression tests cover prepared-history revision
freshness under shared admission (including the intent handler and turn-close review dispatch),
cross-process admission locking, incomplete-history refusal, cancellable ordered pre-step queues,
bounded phase spans, and Git abort propagation. Task 3.4 remains blocked by the DSH marks and
compatible build above; unchecked tasks are intentionally not ticked.
