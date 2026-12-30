# Proposal

## Why

A plan created from Explore followed its own `references/create-change.md` path, which never loaded the Propose delivery guidance or ran spec review, and then reported the work as ready for implementation. The existing policy is only text: the panel derives `ready-to-apply` from task counts, and no Host state prevents an unreviewed plan from being shown or implemented. The user requires one invariant across every surface: without a current independent spec-review PASS there is no plan handoff and no implementation; an independent reviewer selected by the existing fallback routing is acceptable, every change is a full plan, and an unavailable reviewer leaves an honest review-incomplete state while draft discussion remains possible.

## What Changes

- Add a Host-owned spec-review admission for each change revision. It derives the full plan input digest from proposal, design, delta specs, tasks and tracked approved references, parses the independent review record, and exposes one state for all consumers: incomplete, pending, reviewing, findings, stale, PASS or unavailable.
- Gate publication before the first visible fragment. A session that creates or edits a change without current PASS has text and reasoning withheld from model output; tool-call steps needed to run the independent reviewer still run. A deterministic notice plus a turn-stopping steer directs the session to review instead of showing the plan. A passed change streams normally.
- Keep unavailable honest. When no reviewer route is callable or all routes fail before a verdict, no PASS is invented; the session may discuss the draft but the state remains review incomplete and plan handoff and Apply remain closed.
- Enforce the same admission on managed surfaces: panel change phase and Apply are not ready until current PASS; managed file mutations outside the change's planning directory are denied before PASS; work performed by delegated sessions in the same change worktree inherits the guard.
- Add a persistent OpenSpec life line in the chat dock above the composer and timeline. It appears as soon as a session enters Explore or another OpenSpec workflow, shows the six key phases, current status and next action, and uses the same admission as the panel and Apply; before PASS it never reveals plan content or enables implementation.
- Use the official OpenSpec stage names on the life line: Explore, Propose, Review, Apply, Verify, Complete and Archive. The line shows all seven stages, with Complete active after all tasks and the integration review pass, and Archive completed only when the change is archived.
- Split PR delivery into two separate human-owned merges: a plan PR opened after Propose and current independent spec-review PASS, containing only planning artifacts and review records, and an implementation PR opened after Apply, Verify, conformance, the full gate, integration review and GIF evidence. Apply starts from the target branch after the plan PR is merged; Archive stays human-owned after the implementation PR is merged. Agents never merge either PR.
- Route change capture from Explore into `openspec-propose`; every capture produces a complete plan, and the delivered Explore guidance stops treating `create-change.md` as a terminal plan path. Delivery guidance and reviewer routing remain reviewer-neutral with the existing fallback order.
- Full-lifecycle multi-session load scenario: in one workspace with two concurrent authoring sessions and one unrelated session, create and edit separate changes, run a reviewer child while its parent waits, stale one PASS by editing its plan from another session, unload and reload the plugin mid-review, archive a completed change, and verify that gating, attribution, staleness, tool execution and buffered streams never cross sessions or deadlock, and that unloading releases every listener and pending buffer.

## Capabilities

### New Capabilities

- `openspec-review-admission`: Host-owned spec-review admission by exact plan revision, controlled publication before first visible output, implementation guard, unavailable state, and multi-session lifecycle.
- `openspec-life-line`: session-scoped OpenSpec life line in the chat dock, its phases, status, next actions and approved visible journey.

### Modified Capabilities

- `openspec-delivery-flow`: reviewer-neutral fallback, full-plan capture, the single no-handoff/no-implementation-before-PASS invariant, stale PASS and unavailable-review behavior.
- `openspec-explore`: change capture from Explore hands off to Propose and does not terminate on the create-change reference.
- `openspec-panel`: change readiness and Apply follow spec-review admission rather than task counts alone.

## Impact

- `packages/plugin-openspec` Host modules, Client panel, guidance assets, rulebook and tests.
- The existing `conversation.input.dock` client slot for the life line and existing OpenSpec panel surfaces; no new screen or route.
- Generated `lib/**` output and the vendored `packages/setup/node_modules/@dsh-studio/plugin-openspec/**` copy, regenerated with `pnpm build`/`pnpm gen`.
- No new package, dependency, OpenSpec CLI change, upstream skill edit or Workflows service. The runtime gate uses the DSH `llm/stream`, `agent/pre-step`, `agent/turn-stopping`, `tools/result` and `tools/pre-execute` seams plus the existing reviewer routing; arbitrary shell writes and forged review records are outside the integrity boundary.
