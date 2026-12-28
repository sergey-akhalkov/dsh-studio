# Conformance — default-quiet-telegram

- Code revision checked: `0b33b128c` (merge of `origin/main` at `6f26029e9` into the feature
  branch; feature implementation through `f0952f43e`, then merge resolution adopted main's removal
  of the root `docs/` folder and code-first contract line, shortened the working-principles rule to
  fit the 1200-byte cap, adapted the plugin/root READMEs, and regenerated the vendored outputs;
  later commits in this change are review/plan/docs records only)
- Date: 2026-12-28

## Proposal goals

| Goal | Evidence |
| --- | --- |
| Default quiet delivery: intermediate assistant text and GUI prompt echoes are suppressed; final completion, questions/approvals, errors, command replies, and lifecycle notices reach Telegram | `hub.ts` `deliverEvent` assistant/prompt gates and turn-end final branch; `mesh-hub.test.ts` tests: `sends only the final assistant text on turn end in a quiet default topic`, `creates no topic for suppressed quiet assistant text`, `suppresses direct GUI prompt echoes in a quiet topic`, `sends session errors and archive notices immediately in a quiet topic`, `renders a remote question card and returns the first button answer to its node` (topic is quiet by default) |
| `/verbose` restores streaming and quoted GUI echoes; `/quiet` returns to completion-only; mode is per topic and replicated | `protocol.ts` `HubTopic.verbose` and `topic.patch`; `model.ts` atomic `topic.patch` merge; `hub-router.ts` `verbosity` action; `hub.ts` `handleVerbosity` through `topic.patch`; `mesh-hub.test.ts` `switches a topic to verbose streaming with /verbose and back to quiet with /quiet`, `keeps verbose and quiet topic modes independent`, `keeps the topic verbosity when a title update races with /verbose`, `emits atomic topic patches that survive both proposal apply orders`; `mesh-model.test.ts` `merges topic patches atomically in either order without losing fields`; `renders connector owner prompts as quoted HTML before the reply` (verbose topic) |
| Turn-end carries final assistant text; quiet completion is one message; already streamed/failed/uncertain identities are not repeated; never-streamed final is delivered once after switching to verbose | `protocol.ts` `ConnectorEvent.final`; `connector.ts` `observeEvent` turn-end final payload; `hub.ts` `enqueueAssistantText` and `assistantIdentityKnown`; tests in `mesh-connector.test.ts` (`captures streamed assistant text, errors and a fallback only for an empty turn`), `mesh-hub.test.ts` (`falls back to a generic completion for a legacy silent turn-end`, `does not resend an uncertain streamed assistant identity after a quiet turn end`, `uses the fallback completion when final text is empty or whitespace`, `delivers a quiet turn final text after /verbose when it was never streamed`, `does not resend a failed streamed assistant identity after a quiet turn end`, `forwards verbose assistant messages in order without a turn-end duplicate`, `splits a quiet final completion into ordered HTML parts`) |
| Agent artifact guidance names HTML reports/pages, GIFs, screenshots, images, PDFs and the `present` caveat via a runtime-gated prompt section, the always-present tool description, and the fallback contract rule | `guidance.ts` constants/registration; `index.ts` `wireMeshRuntimeContext`; `surfaces.ts` `SystemPromptLike`; `file-share-tool.ts` description; `packages/plugin-working-principles/assets/working-principles/contract.md`; tests `prompt-guidance.test.ts` (3 content/budget/registration/absence tests), `file-share-tool.test.ts` (`tells the agent to share finished Telegram artifacts including presented pages`), `startup.test.ts` (joinable node registers no section), `packages/plugin-working-principles/test/prompt.test.ts`, `budget.test.ts` |

## Design decisions

- **D1 (filter at Hub, final on turn-end, identity dedup):** implemented in `hub.ts` `deliverEvent`,
  `enqueueAssistantText`, `syncQuietTopicTitle`, `assistantIdentityKnown`; final payload in
  `connector.ts`/`protocol.ts`; tests listed above and the new `splits a quiet final completion into
  ordered HTML parts`, `forwards verbose assistant messages in order without a turn-end duplicate`.
  The race-safe title merge is covered by `keeps the topic verbosity when a title update races with /
  verbose`.
- **D2 (replicated per-topic mode, commands, confirmations):** implemented in `protocol.ts`
  (`HubTopic.verbose`, `topic.patch` command) and `model.ts` (atomic field merge), `hub-router.ts`
  (`verbosity` action, only in a known session topic), `hub.ts` (`handleVerbosity`,
  `updateTopicTitle`, `pinTopicMessage` use `topic.patch`, and `handleVerbosity` sends a notice to
  the topic). Tests: router classification test; Hub switch/quiet test (no connector prompt);
  independence test; title-race test; both-order atomic patch tests; title-refresh assertion in
  the switch test. Persisted-state
  restoration is covered by tests that start with pre-populated `verbose: true` topics
  (`renders assistant Markdown as Telegram HTML and splits long messages`, `forwards verbose
  assistant messages in order without a turn-end duplicate`).
- **D3 (artifact guidance):** implemented in `guidance.ts` (`dsh-studio:telegram-bridge`, order 150,
  literal two-sentence text), wired in `wireMeshRuntimeContext` via `ctx.inject(['systemPrompt'],
  ...)` or direct fallback, structural type in `surfaces.ts`; tool description updated; fallback rule
  added. Section measured 314 UTF-8 bytes (limit 600); the merged contract asset is 1197 bytes
  (limit 1200) with the main code-first line, and registered with footer 1335 bytes (limit 1600).
  Tests:
  `prompt-guidance.test.ts`, `file-share-tool.test.ts`,
  `startup.test.ts`, working-principles `prompt.test.ts`/`budget.test.ts`.
- **D4 (unchanged delivery paths):** questions/approvals still enqueued by replicated
  `interaction.report` and covered by `mesh-hub.test.ts` question-card test; errors/archive notice
  immediate test added; command replies covered by existing `/sessions`, `/stop`, `/new`, `/inbox`
  tests; session-created topic creation covered by `creates and links a new session topic without
  posting a General notice`; typing covered by `shows typing only for a known session topic`.

## Delta requirements and scenarios

Legend: **M** = modified requirement, **A** = added requirement. Evidence below names the exact
test or code path. The base `telegram-bridge` spec is largely single-host wording that predates the
mesh implementation; scenarios carried into MODIFIED blocks that describe removed single-host
mechanics are marked **gap (inherited)** and are unchanged by this change (not introduced or
worsened here).

### A — Topic verbosity control

| Scenario | Evidence |
| --- | --- |
| Verbose enables streaming for its topic | `mesh-hub.test.ts` `switches a topic to verbose streaming with /verbose and back to quiet with /quiet`; `mesh-router.test.ts` `classifies /verbose and /quiet only in a session topic and never as prompts` |
| Quiet is the default | `mesh-hub.test.ts` `sends only the final assistant text on turn end in a quiet default topic`; `suppresses direct GUI prompt echoes in a quiet topic`; `sends session errors and archive notices immediately in a quiet topic`; question-card test runs in a quiet topic |
| Quiet restores completion-only delivery | `mesh-hub.test.ts` `switches a topic to verbose streaming ...` (second half sends a quiet turn and asserts only final text) |
| Topic modes are independent | `mesh-hub.test.ts` `keeps verbose and quiet topic modes independent` |
| Mode survives leader change or restart | Replicated `HubTopic.verbose` through `topic.patch`/`topic.bind` (`model.ts`), restored in `state.topics`; tests starting from pre-populated verbose topics stream through a fresh Hub instance; existing runtime failover tests exercise state replication (indirect test evidence for mode specifically) |
| Mode survives title refresh | `mesh-hub.test.ts` `keeps the topic verbosity when a title update races with /verbose` and `emits atomic topic patches that survive both proposal apply orders`; `mesh-model.test.ts` `merges topic patches atomically in either order without losing fields`; title-refresh assertion in the switch test |

### A — Agent artifact prompt guidance

| Scenario | Evidence |
| --- | --- |
| Agent is told to share finished artifacts | `prompt-guidance.test.ts` content test and `registers the section when a mesh runtime is wired into the host`; `file-share-tool.test.ts` description test |
| No bridge runtime adds no prompt section | `startup.test.ts` joinable-node test (`sections` empty); `prompt-guidance.test.ts` absent-service test |
| Prompt section stays within its budget | `prompt-guidance.test.ts` asserts `Buffer.byteLength(TELEGRAM_PROMPT_TEXT, 'utf8') <= 600` (measured 314); the delta spec states the limit |

### A — Fallback contract artifact rule

| Scenario | Evidence |
| --- | --- |
| Fallback contract carries the artifact rule | `packages/plugin-working-principles/test/prompt.test.ts` (`tells agents to send finished artifacts to Telegram when the tool is available`); `budget.test.ts` asset ≤1200; `skill-provider.test.ts` registered section ≤1600 |

### M — Completion and error notifications

| Scenario | Evidence |
| --- | --- |
| Completion notifies once | `mesh-hub.test.ts` `sends only the final assistant text on turn end in a quiet default topic`, `splits a quiet final completion into ordered HTML parts` |
| Quiet completion carries the final assistant text | `mesh-hub.test.ts` `sends only the final assistant text on turn end in a quiet default topic` |
| Oversized text is split | `mesh-hub.test.ts` `splits a quiet final completion into ordered HTML parts`; `format.test.ts` split/tag tests; shared `enqueueAssistantText` |
| Oversized text is trimmed | `format.test.ts` `trims rendered text without splitting tags or entities`; `trimFormattedHtml` used by notices/edits (unchanged path) |
| Delivered final text is not repeated | `mesh-hub.test.ts` `forwards verbose assistant messages in order without a turn-end duplicate`; `switches a topic to verbose streaming ...`; `does not resend uncertain...`; `does not resend failed...` |
| Streamed final text is not repeated after switching to quiet | `mesh-hub.test.ts` `switches a topic to verbose streaming with /verbose and back to quiet with /quiet` (dedup assertion: streamed text appears once after `/quiet` + turn-end) |
| Unstreamed final text is delivered once after switching to verbose | `mesh-hub.test.ts` `delivers a quiet turn final text after /verbose if it was never streamed` |
| Legacy silent turn-end without final text still completes | `mesh-hub.test.ts` `falls back to a generic completion for a legacy silent turn-end`; empty/whitespace final test |
| Refused final text is not replayed | `mesh-hub.test.ts` `does not resend a failed streamed assistant identity after a quiet turn end` (outbox `failed`/forbidden path recorded in `completedOutboxIds`); the inherited "while delivery is suspended" wording is single-host mechanics, unchanged by this change |
| Uncertain final text is not resent | `mesh-hub.test.ts` `does not resend an uncertain streamed assistant identity after a quiet turn end` |
| Turn without text still notifies | `mesh-connector.test.ts` `captures streamed assistant text, errors and a fallback only for an empty turn` and `rate-limits silent turn-end notices per session`; `mesh-hub.test.ts` legacy fallback and `coalesces silent turns without starving outbox delivery` |
| Paired failure is one message | Pre-existing error path retained unchanged: `connector.ts` emits one `error` event for a turn-end error; no separate `agent/error` event is forwarded (`observeEvent` handles assistant/prompt/turn-end only), so a paired failure cannot produce two messages |
| Standalone error is one named message | `mesh-hub.test.ts` `sends session errors and archive notices immediately in a quiet topic`; the error lands in the session's topic; the notice text itself omits the session title (inherited wording, unchanged) |

### M — Remote input

| Scenario | Evidence |
| --- | --- |
| Topic text reaches its session | `mesh-hub.test.ts` `routes a topic prompt once to the owning machine with a stable request id`; `mesh-router.test.ts` `routes topic text and stop only to the linked machine and session` |
| Verbose command is not a prompt | `mesh-router.test.ts` classification test; `mesh-hub.test.ts` switch test asserts `peers.prompts` stays empty |
| Quiet command is not a prompt | Same router test and switch test |
| Verbosity command outside a topic is ignored | `mesh-router.test.ts` classification test (`/verbose`, `/quiet` in General or unknown thread → ignore) |
| General-topic commands still work | Existing tests `creates a session on the selected machine through /new wizard and queues the idea`, `lists root sessions from all machines with machine-grouped actions` |
| Reply to a settled question is consumed | `hub.ts` `handleReply` closed/expired/superseded branches; `mesh-hub.test.ts` question-card test and `mesh-router.test.ts` quoted-card classification; no direct settled-reply test exists (pre-existing) |
| General topic routes nothing | Carried base behavior; `hub-router.ts` general-text panel path; `/sessions` test |
| Selecting a cold session creates its topic | `hub.ts` `runAction` `select-session` → `ensureTopic`; existing `/sessions` panel tests cover the panel (no direct cold-selection test; pre-existing) |

### M — Assistant text streaming

| Scenario | Evidence |
| --- | --- |
| Each assistant message is forwarded once | `mesh-hub.test.ts` `forwards verbose assistant messages in order without a turn-end duplicate`; `renders assistant Markdown as Telegram HTML and splits long messages` |
| Quiet topic streams nothing before the turn ends | `mesh-hub.test.ts` `sends only the final assistant text on turn end in a quiet default topic`; `creates no topic for suppressed quiet assistant text` |
| Duplicate event is ignored | `mesh-model.test.ts` `deduplicates connector events and keeps order until acknowledged`; `seenEventIds`/`events.ingest` state machine |
| Repeated identity before turn end is not re-sent | `mesh-model.test.ts` `does not re-enqueue a terminal outbox id after failover replay`; `outbox.enqueue` pending/completed id dedup |
| Tool and reasoning payloads stay private | `surfaces.ts` `assistantTextMessageOf` selects only `type: 'text'` blocks; unchanged connector capture; `mesh-connector.test.ts` capture test |
| Identity namespaces do not collide | Mesh connector event ids use the unique event sequence (`${nodeId}:${sessionId}:seq:${event.seq}:assistant`) and outbox item ids include the full event id; inherited message-id namespace wording belongs to the removed single-host bridge; outcome is unique identities (pre-existing event-id scheme, unchanged) |
| Archived session stops streaming | **gap (inherited)**: mesh filters archived direct prompts in `connector.ts` but has no archive guard on assistant/turn-end delivery; unchanged by this change |
| Closed turn stays closed | `mesh-hub.test.ts` turn-end identity dedup tests (`does not resend...`, `forwards verbose...`); repeated turn-end ids are deduped by `seenEventIds`/outbox ids |
| Older turn end keeps newer activity | **gap (inherited)**: mesh has no single-host working-marker/turn state; unchanged by this change |
| Overlapping turns stay independent | Carried base behavior; different turns have distinct turn-end/assistant ids in outbox and event streams; new tests cover per-turn final delivery |
| Older turn end syncs a title | **gap (inherited)** for the working-marker premise; generic title sync is covered by `mesh-hub.test.ts` `syncs the DSH title into the topic and follows later title changes` and the atomic title patch tests |

### M — Owner-message echo

| Scenario | Evidence |
| --- | --- |
| A GUI prompt is quoted once | `mesh-hub.test.ts` `renders connector owner prompts as quoted HTML before the reply` (verbose topic) |
| Quiet topic does not echo a GUI prompt | `mesh-hub.test.ts` `suppresses direct GUI prompt echoes in a quiet topic` |
| An echo costs one group-queue slot | Shared outbox/rate path unchanged (`hub.ts` enqueue priority 2; `mesh-hub.test.ts` queue/coalesce tests) |
| Owner text stays literal | `mesh-hub.test.ts` `renders connector owner prompts as quoted HTML before the reply` (literal `<now>` assertion) |
| A Telegram-admitted prompt is not echoed | `mesh-connector.test.ts` `queues direct GUI owner prompts once and skips bridge-originated prompts`; `mesh-hub.test.ts` `routes a topic prompt once...` |
| A bridge command is not echoed | `mesh-connector.test.ts` prompt test; `mesh-hub.test.ts` switch test (`peers.prompts` empty); `/new` test |
| A non-direct user message is not echoed | `mesh-connector.test.ts` prompt test; `ownerPromptMessageOf` requires direct user source |
| Subagent and fork sessions stay silent | `mesh-connector.test.ts` capture test observes subagent and expects no event; `isRootSession` guard |
| A suspended echo is refused | **gap (inherited)**: mesh audience gating defers event processing rather than refusing with a warning and marking the echo; unchanged by this change |
| An archived topic receives no echo | Carried base behavior; archived prompt filter in `connector.ts` and hub topic state unchanged |
| A duplicate event produces one echo | `events.ingest` `seenEventIds` dedup; `mesh-model.test.ts` deduplicates events; `mesh-connector.test.ts` prompt dedup |
| Echo order is preserved | `mesh-hub.test.ts` owner-prompt test asserts quote before reply; verbose topic |
| An oversized echo is trimmed with a closed quote | `hub.ts` `trimFormattedHtml` on `formatOwnerQuote`; `format.test.ts` trim/quote tests |
| Rejected HTML falls back to plain text | `mesh-hub.test.ts` `falls back to plain text when Telegram rejects mesh HTML entities` |

## Gate evidence

- `DSH_SKIP_UPDATE=1 pnpm verify:changed` (static typecheck/lint/build/gen:check/validate:repo +
  affected-module Vitest, re-run on the merged tree): passed — 34 test files, 366 tests passed.
- `DSH_SKIP_UPDATE=1 pnpm build && git diff --exit-code`: passed (`build-diff-clean`).
- `DSH_SKIP_UPDATE=1 pnpm gen:check`: `803 generated files match (25 plugin(s))`.
- `DSH_SKIP_UPDATE=1 pnpm validate:repo`: 1799 files scanned, 25 plugin packages, no problems.
- `DSH_SKIP_UPDATE=1 pnpm validate:composition`: setup bundle composes on DSH 0.4.0-rc.1 (all
  checks ok).
- `DSH_SKIP_UPDATE=1 pnpm validate:installer`: passed — `install.ps1 enables the setup on DSH
  0.4.0-rc.1` (all installer checks ok; background process started after merge commit `0b33b128c`,
  exit code 0).
- `openspec validate default-quiet-telegram --strict`: valid.

## Environment-only limits

No live Telegram bot token/chat was used; the bridge was exercised through the FakeTelegram/fake
Hubs in unit and integration suites (including the real three-node LAN/runtime failover tests for
the mesh), not against Telegram's servers. No real multi-machine Telegram delivery GIF capture is
available in this environment; see `reviews/gif-evidence.md`.
