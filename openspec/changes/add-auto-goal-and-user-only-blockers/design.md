# Design

## Context

See `proposal.md` for motivation. The installed target is DSH `0.4.0-rc.1`. The setup keeps the stock `/goal` command, Goal Service, goal tools, and `goal-round-driver` enabled. `@dsh-studio/plugin-goal-loop` adds technical re-arm with exponential backoff and an independent read-only validator for model-initiated stops.

Verified contracts in the installed target:

- `@deepseek-ai/dsh-goal` exposes compare-and-set `create`, `edit`, `resume`, `pause`, `complete`, `block`, and `clear`. `create` arms a new goal; `edit` preserves phase and activation; `resume` arms an active, paused, or blocked goal.
- `@deepseek-ai/dsh-goal-round-driver` starts a round only when the agent is idle and the current goal is `active` and `armed`. A completed turn does not itself mean the task is complete.
- `session/event` delivers a committed `user/message`. A direct human message carries `source.kind === 'user'`; goal rounds, notices, subagent traffic, runtime context, and skill invocations carry other sources or are filtered by the root-session check. Native slash commands append `command/run` and `command/done`, not `user/message`.
- `plugin-goal-loop` already subscribes to `session/event -> user/message` in its Host handler. It currently uses that path only to react to a validated stop.
- A tool pre-execute gate in the same plugin already audits `update_goal` with `action: "blocked"` and can commit a user-only stop as `validated-stop` before the model tool runs.

No new goal service, round driver, durable schema, or upstream DSH change is required.

## Goals / Non-Goals

**Goals:**

- Deterministically ensure a direct root user message leaves an active, armed native goal when no explicit owner control forbids it.
- Preserve the user's original objective while allowing the current agent to reconcile genuine scope changes in the same turn.
- Enforce one meaning of "blocker" across goal validation, always-active guidance, OpenSpec guidance, and active prompt assets.
- Keep tests and the required full-lifecycle multi-session load scenario bounded, isolated, and free of live-profile mutations.

**Non-Goals:**

- Replacing the stock goal-round driver, changing Goal Service persistence, or editing DSH packages.
- Validating model-initiated `complete` calls; this change covers `blocked` semantics and goal presence.
- Renaming the native durable `blocked` phase or the upstream goal-tool threshold; compatibility is preserved and presentation is separated.
- Creating a new plugin, a new config surface, or an automatic model classifier for short messages. The plugin row remains the off switch.
- Changing archived OpenSpec changes, historical review records, or the durable session log format.

## Decisions

### D1. Extend `plugin-goal-loop`; do not add a new plugin or call the model

The hook lives in the existing `onSessionEvent` branch of `packages/plugin-goal-loop/src/host/index.ts`, where the plugin already observes direct messages. It reads the exact live root agent and calls the public Goal Service synchronously; it does not start a turn, call a model, or spawn a session.

Alternatives considered:

- A separate plugin would duplicate the lifecycle, discovery, and owner-stop memory already owned by `goal-loop`.
- An `agent/pre-step` guard would duplicate the same hook point and introduce a second mutation timing. The Goal Service mutation is synchronous; a real-DSH integration test will verify that the goal exists before the next model step and at turn settlement.

The host interface gains only the Goal Service methods needed for `create` and `edit`; existing `get`, `resume`, `block`, and `disarm` remain. Failed mutations are contained with a warning so a goal-service error cannot fail the user's turn.

### D2. Direct-message state policy

For a root agent, only `user/message` with `source.kind === 'user'` is eligible. Normalize the message's text blocks. If there is no text but there are attachments, create a neutral objective that refers to the message and its attachments; the agent can refine it in the same turn.

| Current goal | Host action |
| --- | --- |
| None, cleared, or `complete` | `create` with the direct message as the initial objective; the new goal is active and armed |
| `active` and `armed` | No mutation; keep the objective and activation |
| `active` and `disarmed` | `resume`; keep the objective |
| `paused` | No mutation; an explicit owner pause outranks a later message |
| `blocked` with `validated-stop` | Keep waiting; do not resume on every direct message |
| `blocked` with `round-limit` | Keep the policy limit; never present it as a user blocker |
| Other technical block codes | Leave the existing retry or policy handling in place; do not create a second goal |

A validated stop is cleared only by explicit owner confirmation, an explicit `/goal resume`, or an agent-initiated resume supported by a direct human message that actually resolves the dependency. A message such as "I still cannot log in" must not restart the loop. The hook never calls `clear` or `complete` and never overrides a pause.

Native slash commands do not produce a direct `user/message`, so `/goal pause`, `/goal clear`, and `/goal resume` keep their own semantics. A source other than a direct human message never creates a goal. Existing durable goals and round counters are untouched by the hook.

### D3. The host guarantees presence; the agent edits the objective semantically

The hook must not replace the objective with the latest message or concatenate every message into it. A status question ("did you run the review?") must not turn a large task into "answer about the review"; "continue" must not erase the task. Mechanical concatenation also grows the objective repeated in every goal round and increments the revision, resetting diagnostics tied to the revision.

The host therefore handles only mechanical presence and arming. In the same direct-user turn, the current agent uses the existing `update_goal edit` authority when the message refines scope, adds constraints, or explicitly replaces the task. It leaves the objective unchanged for status questions and acknowledgements. If a direct reply fully satisfies an auto-created goal, the agent completes it in that turn. The always-active working contract carries this short rule; the goal validator's continuation plans and existing goal tool guidance remain compatible.

### D4. Blocker means an exhausted user-only dependency

A `blocker` exists only when no authorized agent-executable path remains and the next step needs the user's direct physical action (for example login, MFA, payment, or device access) or knowledge or authority only the user has (a secret, private data, or authority beyond a standing grant). If independent work remains, there is no goal-level blocker yet. The agent must name the exact user action and what it already checked.

Non-blockers are review findings, FAIL verdicts, missing tests or scenarios, red CI, build failures, unclear plans, uncertainty, context limits, rate limits, network/provider/tool errors, agent or task dependencies, explicit owner pause/Stop/clear, and round limits. They are recorded as findings, work, dependencies, technical waits, policy limits, or owner controls.

The native Goal Service phase `blocked` stays for compatibility. Only a validated user-only stop uses code `validated-stop` and is shown as "Waiting for you: `<action>`". `round-limit` is presented as a round limit, and `queue-failed` / `prompt-rejected` remain technical retries. The pre-execute validator already defaults to continuing when a non-user route exists; its prompt and tests gain explicit non-blocker examples. The validator remains independent and read-only; an unavailable validator never authorizes a stop.

The installed `dsh-tool-goal` prompt describes a round threshold and broad blocked wording. It is outside this repository. The always-active rule and the pre-execute gate enforce the user-only meaning in this setup; upstream files are not modified.

### D5. One terminology across active guidance

- `packages/plugin-working-principles/assets/working-principles/contract.md` gets a compact blocker definition and the direct-message goal rule. The contract currently measures 1,184 bytes against the plugin test's 1,200-byte budget, so the edit compresses existing fallback prose rather than appending unbudgeted text.
- `packages/plugin-openspec/assets/guidance/delivery-guidance.md` uses must-fix findings, findings, and failed repair rounds; a repeated finding class returns to design and involves the user only if the decision is genuinely user-only.
- `packages/plugin-openspec/assets/guidance/explore-context.md` calls an unverified or unavailable mechanism a non-selectable or unverified variant with a named prerequisite, not a blocker.
- `packages/plugin-openspec/assets/guidance/update-polish.md` and the rulebook wording use `unresolved` for a gap rather than `blocked` where no owner dependency exists.
- `packages/plugin-refactoring`, `packages/plugin-exploratory-testing`, and `packages/plugin-issue-triage` prompt assets replace non-user blocker labels with precise work, finding, or defect terms.
- Reviewer prompts require "PASS or findings", not "PASS or BLOCKERS". Historical archives and existing review records stay unchanged.

### D6. Full-lifecycle verification boundary

Unit tests in `packages/plugin-goal-loop/test/runtime.test.ts` use the existing fake Goal Service harness. They cover every state row, source filtering, root/subagent separation, message normalization, attachments-only input, failed mutations, owner pause/Stop preservation, validated-stop waiting, and technical retry. Prompt-budget and string tests cover the working contract, OpenSpec guidance, and domain prompt asset edits.

A bounded integration scenario runs against a real isolated DSH `0.4.0-rc.1` Host and the stock goal-round driver with a throwaway home. It uses two root sessions and one subagent/side session sharing a workspace, drives a direct user message to a completed turn with unfinished work, checks that the next native goal round starts, then covers technical failure, concurrent traffic, explicit pause, validated-stop, a non-user block proposal, and restart. It asserts independent per-session goals, no cross-session mutation, no duplicate round, and no new driver. No live profile or Desktop process is touched.

## Risks / Trade-offs

- **Trivial messages can create a goal** -> If the agent fails to complete a fully answered auto-created goal, the stock driver starts one extra round. The always-active rule requires immediate completion for a fully satisfied reply; the worst case is one corrective round, not an infinite loop unless the model keeps failing to complete.
- **Agent forgets semantic objective edit** -> The host still guarantees a goal and the original objective is preserved. The agent continues to receive the new message in session context and can edit or complete the goal with existing tools; a test covers the prompt rule and the known risk stays visible.
- **No automatic resume after a validated stop** -> A genuine resolution message may require an explicit `/goal resume` or an agent confirmation. This is deliberate owner control; blindly resuming on every message can restart work while the dependency is still unresolved.
- **Revision churn weakens periodic audit state** -> The host does not edit on every message; only the agent's semantic scope changes bump the revision. Frequent genuine scope changes remain an accepted edge.
- **Native blocked phase and upstream prompt wording remain visible** -> The setup maps labels and enforces the validator; disabling `plugin-goal-loop` restores stock behavior, so the contract is documented as plugin-owned.
- **False completion is not covered** -> The current gate audits blocked proposals only. This change does not claim completion verification; it is a separate future change.
- **Hook timing depends on event delivery** -> The mutation is synchronous in the existing listener, and a real-DSH integration test fails if a goal is absent at turn settlement or the next model step.

## Migration Plan

No durable data migration is required. Existing goals and session history remain valid; the hook only creates or arms goals going forward. Release through the normal repository build/gen/release path so generated `lib/**` and vendored setup files match the Host source.

Rollback is a version downgrade or disabling the `dsh-studio-goal-loop` row: the stock `/goal`, Goal Service, goal tools, and goal-round driver remain, and any goals created earlier stay as ordinary durable goals. Prompt terminology changes roll back with the package version. As housekeeping, retire `openspec/specs/goal-continuity/spec.md` after the new `goal-loop` spec is established so active specs no longer describe the removed supervisor.

## Open Questions

None. The user selected the recommended defaults: a goal for every direct message when none exists, explicit pause stays paused, and a validated stop is not reopened by every later message.
