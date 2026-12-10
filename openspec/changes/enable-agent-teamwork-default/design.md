# Design

## Context

The shipped `agent-team` row in DSH 0.2.2-rc.5 exposes `defaultEnabled`, which defaults to `false`, and `maxTasks`, which defaults to 256. The setup already configures shipped rows through `packages/setup/defaults.yml`. A profile’s own patch has higher precedence.

The `dsh-studio:working-principles` prompt section contains the delegation contract. Its largest rendering is 6,280 UTF-8 bytes, including policy substitution and the footer. That leaves 20 bytes under the 6,300-byte ceiling. The corresponding limit is 1,575 estimated tokens at four bytes per token. The `session-guidance` specification requires delegation guidance to stay in this section. The motivation for changing both the setup default and the contract is recorded in [proposal.md](proposal.md).

## Goals / Non-Goals

**Goals:** Enable Team mode by default on machines that install the setup. When independent lanes are delegated in Team mode, direct the agent to record their owners and progress on the shared task board. Preserve the single-agent default for sequential or shared-context work and fit the instruction within the current prompt budget.

**Non-Goals:** Changing existing session selections, enabling Team mode on resume, creating workers merely because Team mode is on, or changing the task limit, tool schemas, UI, or upstream `team:policy`.

## Decisions

### 1. Configure the shipped row in the setup layer

Add this entry to `packages/setup/defaults.yml` alongside the other shipped-row defaults.

    - id: agent-team
      config:
        defaultEnabled: true
        maxTasks: 256

`agent-team` is the configuration patch ID. `include:agent-team` is the inspection entry. The patch replaces the complete `config` object, so it restates the current 256-task limit. `pnpm gen` uses `renderSetupPatch` in `scripts/lib/generate.ts` to emit the entry after the inserted plugin rows in `packages/setup/cordis.patch.yml` and to refresh the setup’s vendored contract. A machine-local toggle would reach only one profile. An installer hook would duplicate behavior DSH already supplies.

| Session or profile state | Result |
| --- | --- |
| New root, including an ordinary fork, with no saved selection | DSH enables Team mode before the first model step and saves `team/mode`. If the save fails, agent creation fails. |
| A selection already exists | The saved selection wins, including an explicit off selection. |
| Resumed session | DSH never reapplies the creation default, even when the session has no saved selection. |
| Descendant of a live root | The descendant follows the live root’s current mode. |
| Profile overrides `agent-team` | The profile’s `config` replaces the setup value. For example, `defaultEnabled: false` with `maxTasks: 256` restores off-by-default creation for that profile. |

### 2. Add one conditional sentence to the existing delegation bullet

In `packages/plugin-working-principles/assets/working-principles/contract.md`, replace line 13 exactly.

**Old**

    - One agent is the default A multi-file or multi-step task records lanes, owners, and scopes in the written plan before the first edit and updates the plan at each checkpoint. Reserve the lead for at most one runnable lane; start one tagged worker per other independent lane, with one `lane-tag: <change>#<n>` or `checkpoint-lane: <checkpointId>/<laneId>` in its name or description, then verify in a fresh context.

**New**

    - One agent is the default. A multi-file or multi-step task records lanes, owners, and scopes in the written plan before the first edit and updates the plan at each checkpoint. Reserve the lead for at most one runnable lane; start one tagged worker per other independent lane, with one `lane-tag: <change>#<n>` or `checkpoint-lane: <checkpointId>/<laneId>` in its name or description, then verify in a fresh context. In Team mode, track delegated lane owners and progress on the task board.

“In Team mode” conditions the instruction on the live root’s mode. “Delegated lane owners and progress” limits the board work to lanes already delegated. The written plan, checkpoint updates, worker tags, and fresh-context verification still apply. Keep the existing delegation assertions and add one assertion for the complete new sentence under `## Delegate only to parallelize`.

The existing section delivers the instruction wherever working principles are active. An on-demand skill would require invocation. A second always-on section would violate the **Delegation guidance** requirement. DSH’s dynamic `team:policy` already supplies tool-use details when the tools are available.

### 3. Recover 63 bytes from two phrases and fix both sentence boundaries

The following are exact substring replacements in `contract.md`. Each surrounding line keeps its existing text and LF terminator.

| Line | Old | New | UTF-8 byte delta |
| --- | --- | --- | ---: |
| 10 | ``Ask a user decision with `ask_user_question`, one question, the recommended option first and labelled `(Recommended)`, each description naming its plus and minus`` | ``For user decisions, use `ask_user_question` with one question, `(Recommended)` first, and each option's plus and minus`` | 161 → 118, **−43** |
| 20 | `Instant progress: mark a task done` | `Tick each task` | 34 → 14, **−20** |
| 24 | ``not a menu `complete` `` | ``not a menu. `complete` `` | 21 → 22, **+1** |

The line 10 trim preserves the exact `budget.test.ts` phrases `ask_user_question`, `(Recommended)`, `plus and minus`, `marginal option`, and `if only one operational option is viable, state it and take it`. The line 20 trim preserves the checkbox transition, the same-turn condition, `never batch ticks`, and the `prompt.test.ts` assertion `Name the commit and check in the reply`. The line 24 period preserves `not a menu` and `evidence for every requirement`.

The line 13 period costs **1 byte** and preserves `One agent is the default`. The edit also preserves `records lanes, owners, and scopes in the written plan`, `before the first edit`, `updates the plan at each checkpoint`, `at most one runnable lane`, `one tagged worker per other independent lane`, both tag forms, `in its name or description`, and `verify in a fresh context`. These retain the single-agent, independent-work, and fresh-context conditions of `openspec/specs/session-guidance/spec.md`.

The new board sentence costs **74 bytes** including its leading space. The net change to the source contract is **+13 bytes** (`1 + 74 − 43 − 20 + 1`), from 6,102 to 6,115 bytes. Its generated vendored copy has the same delta. The host footer and policy substitution contribute **0 changed bytes**, so each registered rendering grows by exactly 13 bytes.

| Rendered `goal_default_on_pending` | Current bytes | Proposed bytes | Estimated tokens |
| --- | ---: | ---: | ---: |
| `enabled (operational)` | 6,280 | 6,293 | 1,573.25 |
| `enabled (reversible)` | 6,279 | 6,292 | 1,573 |
| `disabled` | 6,267 | 6,280 | 1,570 |

The test takes the maximum after substitution and footer inclusion. `6,293 / 4 = 1,573.25`, leaving **7 bytes** under the 6,300-byte ceiling and **1.75 estimated tokens** under 1,575. Raising the budget would increase the allowed cost on every model step. The two trims keep the existing ceilings and assertions.

## Risks / Trade-offs

- [Per-request cost] → Every model step in a new Team-enabled session carries the upstream `team:policy` section and four tool schemas, even for single-agent work: `team_task_create`, `team_task_list`, `team_task_get`, and `team_task_update`. This cost is separate from the working-principles budget. The root toggle and profile override remain available.
- [Team mode toggled off] → DSH withdraws the team tools on subsequent model steps. The phrase “In Team mode” makes the board instruction inapplicable while the tools are unavailable.
- [Small prompt margin] → Today’s 20 bytes of headroom fall to 7. Check all three registered renderings, including the footer, so a later wording change cannot pass by measuring only the shortest variant.
- [Release timing] → Installed profiles receive the default and contract when they install or update to the next setup release. Merging this change alone does not update those profiles.

## Migration Plan

1. Apply the source edits and the conditional-clause assertion. Run `pnpm gen`, then `pnpm gen:check` to verify the generated setup patch and vendored asset match their sources.
2. Run `pnpm exec vitest run packages/plugin-working-principles/test/budget.test.ts` for the wording and all three rendered budgets. Run `pnpm validate:repo` and the full `pnpm check` on the integrated revision.
3. Run `pnpm dogfood` against a copy of the desktop profile. Its `checkSetupDefaults` check compares the composed `agent-team` config with the declared default unless the profile overrides that row. This verifies composition without changing live session data.
4. Ship through the next setup release. No data migration is required. For immediate opt-out, the owner can toggle the current root off or set a profile override for future roots. To roll back the distributed default, remove the `agent-team` defaults entry in a later release and regenerate the setup patch. A full rollback also reverts the guidance edit and regenerates its vendored copy. Saved `team/mode` selections remain effective across either rollback.

## Open Questions

None.
