# Design

## Context

See `proposal.md` for motivation. The installed target is DSH `0.4.0-rc.1`. The setup keeps the stock `/goal` command, Goal Service, goal tools, and `goal-round-driver` enabled. `@dsh-studio/plugin-goal-loop` adds technical re-arm with exponential backoff and an independent read-only validator for model-initiated stops.

Verified contracts in the installed target:

- `@deepseek-ai/dsh-goal` exposes compare-and-set `create`, `edit`, `resume`, `pause`, `complete`, `block`, and `clear`. `create` arms a new goal; `edit` preserves phase and activation; `resume` arms an active, paused, or blocked goal.
- `@deepseek-ai/dsh-goal-round-driver` starts a round only when the agent is idle and the current goal is `active` and `armed`. A completed turn does not itself mean the task is complete.
- `session/event` delivers a committed `user/message`. A direct human message carries `source.kind === 'user'`; goal rounds, notices, subagent traffic, runtime context, and skill invocations carry other sources or are filtered by the root-session check. Native slash commands append `command/run` and `command/done`, not `user/message`.
- `@deepseek-ai/dsh-session-store` refuses `session.append()` while another append is being published (`publicationEntry()` sets `appending` around the observer call). A Goal Service mutation inside a `session/event` listener therefore throws instead of committing.
- `@deepseek-ai/dsh-agent-loop` runs `agent/pre-step` before `step/start` and before `user/message` is appended. A downstream listener can reject the step or remove the direct message; those cases publish no `user/message`. An accepted step appends `user/message` and then calls `llm.stream(request)`, whose request carries the turn abort signal. An abort during message publication or before request dispatch must be checked before any goal mutation.
- `@deepseek-ai/dsh-llm` exposes the `llm/stream` waterfall at request dispatch; a loop-built `GenerateOptions` carries `sessionId`, and the waterfall wraps the adapter call after the step's `user/message` append. `plugin-loop-guard` already uses this hook pattern.
- `plugin-goal-loop` already has an `onSessionEvent` listener for goal-round diagnostics and a tool pre-execute gate for `update_goal` with `action: "blocked"` that can commit a user-only stop as `validated-stop` before the model tool runs.

No new goal service, round driver, durable schema, or upstream DSH change is required.

## Goals / Non-Goals

**Goals:**

- Deterministically ensure a published direct root user message leaves an active, armed native goal when no explicit owner control forbids it.
- Preserve the user's original objective while allowing the current agent to reconcile genuine scope changes in the same turn.
- Enforce one meaning of "blocker" across goal validation, always-active guidance, OpenSpec guidance, and active prompt assets.
- Prevent an agent tool call from reopening a validated user-only stop without a direct human message that actually resolves the dependency.
- Keep tests and the required full-lifecycle multi-session load scenario bounded, isolated, and free of live-profile mutations.

**Non-Goals:**

- Replacing the stock goal-round driver, changing Goal Service persistence, or editing DSH packages.
- Validating model-initiated `complete` calls; this change covers `blocked`/resume semantics and goal presence.
- Renaming the native durable `blocked` phase or the upstream goal-tool threshold; compatibility is preserved and presentation is separated.
- Creating a new plugin, a new config surface, or an automatic model classifier for short messages. The plugin row remains the off switch.
- Changing archived OpenSpec changes, historical review records, or the durable session log format.

## Decisions

### D1. Track published direct messages and mutate at the `llm/stream` boundary

The direct-message hook has two phases inside `packages/plugin-goal-loop/src/host/index.ts`:

1. The existing `session/event` listener observes a committed `user/message`. For a root agent with a direct human source (`source.kind === 'user'`), it records the bounded message text/id in process memory in two places: a one-shot pending trigger for goal creation, and a bounded turn-evidence buffer for the current turn's direct human messages. It performs no Goal Service mutation, clears both on `turn/end` and on agent disposal, and removes the current synchronous rescue of a validated stop from this listener.
2. A new `llm/stream` waterfall listener sees the model request after the step's `user/message` is published. It resolves `options.sessionId` to the exact live root agent, checks `options.signal?.aborted` and pending direct messages, re-reads the current goal and owner controls, applies the state policy, clears only the pending trigger (the turn evidence stays for the resume gate), and calls `next()`. An aborted request clears the pending trigger without mutating the goal. A Goal Service failure is caught and logged; the request still proceeds.

This triggers only for an actually published direct message and mutates before the model request is dispatched. A rejected step, a removed direct message, and a failing downstream pre-step listener publish no `user/message` and therefore create or arm no goal. If the turn aborts during message publication or immediately before request dispatch, the signal check prevents mutation; pending state is cleared at turn end. The `llm/stream` boundary is outside session event publication, so it cannot hit the store's reentrant-append fence. Multiple messages or a retried pre-step see the current goal on each pass; only the pending trigger is cleared after the first model-request consumption. The separate turn-evidence buffer remains available to the `update_goal resume` gate until turn end and never carries into the next turn.

Alternatives considered:

- Mutating inside `session/event` is incompatible with the real SessionStore publication fence.
- Mutating before `next()` in `agent/pre-step` can arm a goal for a step that is later rejected, emptied, or fails before its message is published.
- Mutating after awaiting `next()` in `agent/pre-step` still runs before `user/message` publication and depends on listener ordering; an outer listener can still reject the step.
- `queueMicrotask` scheduled from `user/message` cannot guarantee creation before the model request is dispatched.
- A separate plugin would duplicate the lifecycle, discovery, and owner-stop memory already owned by `goal-loop`.

The host interface gains only the Goal Service methods needed for `create` and `edit`; existing `get`, `resume`, `block`, and `disarm` remain.

### D2. Direct-message state policy

For a root agent, only a published direct human message with `source.kind === 'user'` is eligible. Normalize its text blocks; if multiple direct messages are pending, bound the combined initial text. If there is no text but there are attachments, create a neutral objective that refers to the message and its attachments; the agent can refine it in the same turn.

| Current goal | Host action |
| --- | --- |
| None, cleared, or `complete` | `create` with the published direct message as the initial objective; the new goal is active and armed |
| `active` and `armed` | No mutation; keep the objective and activation |
| `active` and `disarmed` | `resume`; keep the objective |
| `paused` | No mutation; an explicit owner pause outranks a later message |
| `blocked` with `validated-stop` | Keep waiting; do not resume on every direct message |
| `blocked` with `round-limit` | Keep the policy limit; never present it as a user blocker |
| Other technical block codes | Leave the existing retry or policy handling in place; do not create a second goal |

A validated stop is cleared only by an explicit `/goal resume` command or an agent-initiated resume supported by direct human messages of the current turn that actually resolve the dependency. A message such as "I still cannot log in" must not restart the loop.

To enforce that boundary, the pre-execute gate also handles `update_goal` with `action: "resume"` when the current goal is blocked with `validated-stop`. It runs a fresh read-only validator with the exact goal, the stop reason/dependency, and the bounded direct human messages retained in the turn-evidence buffer (not the consumed one-shot pending trigger). The validator allows resume only when those messages confirm the required user action is complete. A non-resolving message, missing evidence, or validator unavailability denies the tool call and leaves the goal waiting with the exact required action. The host hook itself never resumes `validated-stop`. The `/goal resume` command remains explicit owner control and bypasses the model-tool gate.

The hook never calls `clear` or `complete` and never overrides a pause. Native slash commands do not produce a direct `user/message`, so `/goal pause`, `/goal clear`, and `/goal resume` keep their own semantics. A source other than a direct human message never creates a goal. Existing durable goals and round counters are untouched by the hook.

### D3. The host guarantees presence; the agent edits the objective semantically

The hook must not replace the objective with the latest message or concatenate every message into it. A status question ("did you run the review?") must not turn a large task into "answer about the review"; "continue" must not erase the task. Mechanical concatenation also grows the objective repeated in every goal round and increments the revision, resetting diagnostics tied to the revision.

The host therefore handles only mechanical presence and arming. In the same direct-user turn, the current agent uses the existing `update_goal edit` authority when the message refines scope, adds constraints, or explicitly replaces the task. It leaves the objective unchanged for status questions and acknowledgements. If a direct reply fully satisfies an auto-created goal, the agent completes it in that turn. The always-active working contract carries this short rule and instructs the agent not to resume a validated stop without direct confirmation that the dependency is resolved.

### D4. Blocker means an exhausted user-only dependency

A `blocker` exists only when no authorized agent-executable path remains and the next step needs the user's direct physical action (for example login, MFA, payment, or device access) or knowledge or authority only the user has (a secret, private data, or authority beyond a standing grant). If independent work remains, there is no goal-level blocker yet. The agent must name the exact user action and what it already checked.

Non-blockers are review findings, FAIL verdicts, missing tests or scenarios, red CI, build failures, unclear plans, uncertainty, context limits, rate limits, network/provider/tool errors, agent or task dependencies, explicit owner pause/Stop/clear, and round limits. They are recorded as findings, work, dependencies, technical waits, policy limits, or owner controls.

The native Goal Service phase `blocked` stays for compatibility. Only a validated user-only stop uses code `validated-stop` and is shown as "Waiting for you: `<action>`". `round-limit` is presented as a round limit, and `queue-failed` / `prompt-rejected` remain technical retries. The read-only compatibility status maps only `validated-stop` to `WAITING_USER`; round-limit is a distinct policy-limit state and technical failures are retry/other states. The pre-execute validator already defaults to continuing when a non-user route exists; its prompt and tests gain explicit non-blocker examples. The validator remains independent and read-only; an unavailable validator never authorizes a stop or an agent-initiated resume.

The installed `dsh-tool-goal` prompt describes a round threshold and broad blocked wording. It is outside this repository. The always-active rule and the pre-execute gate enforce the user-only meaning in this setup; upstream files are not modified.

### D5. One terminology across active guidance

- `packages/plugin-working-principles/assets/working-principles/contract.md` gets a compact blocker definition, the direct-message goal rule, and the validated-stop resume confirmation rule. The raw contract currently measures 1,184 bytes and must stay at or below the 1,200-byte raw-contract test budget; the assembled always-on section including its footer must stay at or below 1,600 bytes, as checked by the existing skill-provider test. The edit compresses existing fallback prose rather than appending unbudgeted text, and tests cover both measured values.
- `openspec/specs/working-contract-fallback/spec.md` is modified by this change to allow the compact goal-continuity and blocker rules required by `session-guidance`; active workflow guidance still wins for workflow procedure, and the fallback precedence and 1,600-byte budget remain.
- `packages/plugin-openspec/assets/guidance/delivery-guidance.md` uses must-fix findings, findings, and failed repair rounds; a repeated finding class returns to design and involves the user only if the decision is genuinely user-only.
- `packages/plugin-openspec/assets/guidance/explore-context.md` calls an unverified or unavailable mechanism a non-selectable or unverified variant with a named prerequisite, not a blocker.
- `packages/plugin-openspec/assets/guidance/update-polish.md` and the rulebook wording use `unresolved` for a gap rather than `blocked` where no owner dependency exists. These rulebook `instructions` and `notes` are rendered in the Client settings page.
- `packages/plugin-refactoring`, `packages/plugin-exploratory-testing`, and `packages/plugin-issue-triage` prompt assets replace non-user blocker labels with precise work, finding, or defect terms. Goal notices are also user-visible.
- Reviewer prompts require "PASS or findings", not "PASS or BLOCKERS". Historical archives and existing review records stay unchanged.

### D6. Full-lifecycle verification boundary and visible evidence

Unit tests in `packages/plugin-goal-loop/test/runtime.test.ts` use the existing fake Goal Service harness. They cover every state row, source filtering, root/subagent separation, message normalization, attachments-only input, failed mutations, owner pause/Stop preservation, validated-stop waiting, non-resolving resume denial, resolving confirmation, explicit `/goal resume`, unavailable validator behavior, and technical retry.

A focused real-SessionStore/AgentLoop test in `packages/plugin-goal-loop/test/pre-step.integration.test.ts` uses a real agent loop and scripted LLM adapter to verify: a downstream pre-step reject, a removed direct message, and a throwing listener create no goal and start no automatic round; an abort during `user/message` publication (a listener cancels the turn after the message is appended) creates no goal, makes no adapter request, and starts no automatic round; an accepted direct message publishes `user/message`, the `llm/stream` boundary creates the goal before the adapter request, and the turn settles with the goal active. A sequential runtime test covers `user/message → llm/stream → get_goal → next request → update_goal resume`, proving the direct confirmation survives pending-trigger consumption, the resume gate observes it, and turn end clears it before the next turn.

The full-lifecycle scenario is a bounded in-process Cordis Host test in `packages/plugin-goal-loop/test/full-lifecycle.integration.test.ts`. It composes the installed DSH `0.4.0-rc.1` packages `dsh-session-store`, `dsh-goal`, `dsh-tool-goal`, `dsh-goal-round-driver`, `dsh-agent-loop`, `dsh-tools`, the session projection and system-prompt services, the native tool registry, and `plugin-goal-loop`; it substitutes only a deterministic LLM adapter, deterministic validator/subagent responses, and a test-owned SessionData store that survives Context recreation. Positive and negative agent resumes run through scripted LLM `update_goal` tool calls and the real `dsh-tool-goal` authority checks; assertions cover the tool result and actual goal-phase change, not only the validator verdict. It creates two root sessions and one subagent/side session over a temp workspace and a throwaway home, then drives: a rejected/removed direct try that produces no goal; a published direct message and a completed turn with unfinished work; one automatic next goal round; a technical failure and backoff rearm; concurrent session traffic; explicit pause; a validated user-only stop; a non-resolving direct message followed by an agent resume attempt; a resolving direct confirmation; a non-user block proposal; and one Host restart. Limits are 8 model requests per session, 4 goal rounds per goal, and a 30-second timeout; `afterEach` disposes all contexts and removes temp directories. Counters assert exactly one goal per expected session, exactly one next round after the completed turn, no cross-session mutation, no duplicate round, no resume on the non-resolving message, and no new driver. No child process or live profile is touched.

Prompt-content tests separately assert that validator instructions include the user-only definition and non-blocker examples. Runtime transition tests use controlled validator outcomes; the full-lifecycle scenario uses deterministic validator outcomes, not model judgment.

Visible behavior: the rulebook instructions/notes are shown in the Client settings page and goal notices/status are shown in the session surface. The final GIF task therefore inspects the final tree, records and inspects a sanitized GIF of the changed visible rulebook or notice state, and attaches it to the PR; it may declare GIF not applicable only if the final review proves that the delivered UI/session-visible text did not change.

## Risks / Trade-offs

- **Trivial messages can create a goal** -> If the agent fails to complete a fully answered auto-created goal, the stock driver starts one extra round. The always-active rule requires immediate completion for a fully satisfied reply; the worst case is one corrective round, not an infinite loop unless the model keeps failing to complete.
- **Agent forgets semantic objective edit** -> The host still guarantees a goal and the original objective is preserved. The agent continues to receive the new message in session context and can edit or complete the goal with existing tools; a test covers the prompt rule and the known risk stays visible.
- **No automatic resume after a validated stop** -> A genuine resolution message may require an explicit `/goal resume` or an agent confirmation. This is deliberate owner control; blindly resuming on every message can restart work while the dependency is still unresolved.
- **Resume validator unavailability** -> An agent-initiated resume is denied when the validator is unavailable; the owner can still use `/goal resume`. A false negative costs an explicit owner action, while a false positive would restart unresolved work.
- **Revision churn weakens periodic audit state** -> The host does not edit on every message; only the agent's semantic scope changes bump the revision. Frequent genuine scope changes remain an accepted edge.
- **Native blocked phase and upstream prompt wording remain visible** -> The setup maps labels and enforces the validator; disabling `plugin-goal-loop` restores stock behavior, so the contract is documented as plugin-owned.
- **False completion is not covered** -> The current gate audits blocked proposals and validated-stop resumes only. This change does not claim completion verification; it is a separate future change.
- **Accepted step aborts during or before request dispatch** -> The `llm/stream` listener checks `options.signal?.aborted` and clears the pending trigger without mutation; turn end clears the pending and evidence buffers. If the `llm/stream` listener itself fails, it logs and still calls `next()`; the user's turn proceeds without a goal for that request.
- **Rulebook text is visible** -> The change updates Client-visible rulebook strings, so the final tree requires a sanitized GIF evidence check rather than an automatic not-applicable waiver.

## Migration Plan

No durable data migration is required. Existing goals and session history remain valid; the hook only creates or arms goals going forward. Release through the normal repository build/gen/release path so generated `lib/**` and vendored setup files match the Host source.

Rollback is a version downgrade or disabling the `dsh-studio-goal-loop` row: the stock `/goal`, Goal Service, goal tools, and goal-round driver remain, and any goals created earlier stay as ordinary durable goals. Prompt terminology changes roll back with the package version. As housekeeping, retire `openspec/specs/goal-continuity/spec.md` after the new `goal-loop` spec is established so active specs no longer describe the removed supervisor.

## Open Questions

None. The user selected the recommended defaults: a goal for every direct message when none exists, explicit pause stays paused, and a validated stop is not reopened by every later message.
