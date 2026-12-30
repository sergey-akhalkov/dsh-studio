# Proposal

## Why

Work can end after a normal `completed` turn while nobody created a goal, so the native goal-round driver has nothing to continue. In the observed session the agent also treated review findings and missing integration tests as "blockers" and stopped waiting even though the work was actionable. This change prevents the goal gap and reserves the word blocker for a dependency only the user can resolve.

## What Changes

- Extend the existing `@dsh-studio/plugin-goal-loop` Host plugin with a direct-user-message hook on its existing `session/event -> user/message` path. For a root agent's direct human message (`source.kind === 'user'`), create or arm the native goal so the stock goal-round driver can continue after the turn settles.
- Preserve owner control: leave an explicit pause untouched, keep a validated user-only block waiting instead of resuming it on every later message, and keep technical round limits or queue failures separate from user blockers.
- Do not rewrite the objective from the host for every message. The current agent reconciles the objective in the same direct-user turn with the existing goal tool only when the message changes scope; status questions and acknowledgements preserve the goal. A fully satisfied auto-created goal must be completed in that turn.
- Define blocker consistently in the always-active working contract: no authorized agent route remains and the next step needs the user's direct physical action or unique user knowledge/authority. Review findings, missing tests, FAIL, red CI, agent dependencies, rate limits, pauses, and round limits are not blockers.
- Update the goal validator prompt, notifications, and README; replace blocker wording in active OpenSpec delivery/Explore/update guidance and domain skill prompts; require reviewers to return PASS or findings instead of PASS or BLOCKERS.
- Retire the stale `goal-continuity` main spec during implementation housekeeping so active specs do not describe the removed supervisor.

**Full-lifecycle multi-session load scenario.** With an isolated DSH 0.4.0-rc.1 Host, two root sessions and one subagent/side session sharing a workspace, direct user messages, automatic goal rounds, completed and failed turns, a technical abort, an explicit pause, a validated user-only block, a non-user block proposal, concurrent session events, and a Host restart: verify only direct root human messages create or arm goals; each session keeps its own goal and round history; a completed turn with unfinished work starts the next native round; a paused goal stays paused; a validated stop stays waiting until explicit confirmation or `/goal resume`; a non-user block is denied with a continuation plan; technical failures rearm without a new driver; and no duplicate goal, round, or cross-session mutation occurs.

## Capabilities

### New Capabilities

- `goal-loop`: automatic goal creation and arming from direct user messages, owner-control preservation, user-only blocker validation, and goal-loop notices.

### Modified Capabilities

- `session-guidance`: the always-on working contract carries the user-only blocker definition and the direct-message goal reconciliation/completion rule.
- `openspec-delivery-flow`: review verdicts and repair guidance use findings and must-fix language instead of blocker language; repeated finding classes return to design and involve the user only for a user-only decision.

## Impact

- `packages/plugin-goal-loop` Host implementation, tests, README, and eventually its generated `lib/**` and setup vendored output.
- `packages/plugin-working-principles/assets/working-principles/contract.md` and its prompt-budget tests.
- OpenSpec guidance assets and rulebook wording under `packages/plugin-openspec`; domain prompt wording under `packages/plugin-refactoring`, `packages/plugin-exploratory-testing`, and `packages/plugin-issue-triage`.
- No new plugin, no new goal-round driver, and no change to DSH upstream packages, native slash-command grammar, or the durable Goal Service schema. No new OS-level dependency.
