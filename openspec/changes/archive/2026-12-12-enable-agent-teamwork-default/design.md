# Design

## Context

The shipped `agent-team` row in DSH 0.2.2-rc.5 exposes `defaultEnabled`, which defaults to `false`, and `maxTasks`, which defaults to 256. The setup already configures shipped rows through `packages/setup/defaults.yml`. A profile’s own patch has higher precedence.

The `dsh-studio:working-principles` prompt section contains the delegation contract. Its largest current rendering is 6,280 UTF-8 bytes, including policy substitution and the footer. That leaves 20 bytes under the 6,300-byte ceiling. The corresponding limit is 1,575 estimated tokens at four bytes per token. The `session-guidance` specification already requires the contract to name two conditions for parallel delegation: the work needs little shared context and returns a compact result. The current contract omits both. The motivation for changing the setup default and the contract is recorded in [proposal.md](proposal.md).

## Goals / Non-Goals

**Goals:** Enable Team mode by default on machines that install the setup. State when an independent lane qualifies for parallel delegation. When such lanes are delegated in Team mode, direct the agent to record their owners and progress on the shared task board. Preserve the single-agent default for sequential or shared-context work and fit the guidance within the current prompt budget.

**Non-Goals:** Changing existing session selections, enabling Team mode on resume, creating workers merely because Team mode is on, or changing the task limit, tool schemas, UI, or upstream `team:policy`.

## Decisions

### 1. Configure the shipped row in the setup layer

Add this entry to `packages/setup/defaults.yml` alongside the other shipped-row defaults.

    - id: agent-team
      config:
        defaultEnabled: true
        maxTasks: 256

`agent-team` is the configuration patch ID. `include:agent-team` is the inspection entry. The patch replaces the complete `config` object, so it restates the current 256-task limit. `pnpm gen` emits the entry after the inserted plugin rows in `packages/setup/cordis.patch.yml` and refreshes the setup’s vendored contract. A machine-local toggle would reach only one profile. An installer hook would duplicate behavior DSH already supplies.

| Session or profile state | Result |
| --- | --- |
| New root, including an ordinary fork, with no saved selection | DSH enables Team mode before the first model step and saves `team/mode`. If the save fails, agent creation fails. |
| A selection already exists | The saved selection wins, including an explicit off selection. |
| Resumed session | DSH never reapplies the creation default, even when the session has no saved selection. |
| Descendant of a live root | The descendant follows the live root’s current mode on its next model step. |
| Profile overrides `agent-team` | The profile’s `config` replaces the setup value. `defaultEnabled: false` with `maxTasks: 256` restores off-by-default creation for that profile. |

`pnpm dogfood` verifies composition. Its `checkSetupDefaults` check compares the composed config and skips rows overridden by the profile. Runtime acceptance therefore uses two independent observations in a throwaway `DSH_HOME`: the saved `team/mode` events in the session JSONL and the presence of `team_task_list` in the active tool schemas for a particular model step. Use a local scripted model to produce one completed step on demand. Identify the step by session ID and request boundary. For a fork, inspect its own first request after the inherited prefix. For a resume or toggle, inspect the first new request after that operation. A missing request fails the check even when the expected tool is absent.

### 2. State the delegation conditions and board direction in the existing bullet

In `packages/plugin-working-principles/assets/working-principles/contract.md`, replace line 13 exactly.

**Old**

    - One agent is the default A multi-file or multi-step task records lanes, owners, and scopes in the written plan before the first edit and updates the plan at each checkpoint. Reserve the lead for at most one runnable lane; start one tagged worker per other independent lane, with one `lane-tag: <change>#<n>` or `checkpoint-lane: <checkpointId>/<laneId>` in its name or description, then verify in a fresh context.

**New**

    - One agent is the default. A multi-file or multi-step task records lanes, owners, and scopes in the written plan before the first edit and updates the plan at each checkpoint. Reserve the lead for at most one runnable lane; start one tagged worker per other independent lane that needs little shared context and returns a compact result, with one `lane-tag: <change>#<n>` or `checkpoint-lane: <checkpointId>/<laneId>` in its name or description, then verify in a fresh context. In Team mode, track delegated lane owners and progress on the task board.

The phrase `independent lane that needs little shared context and returns a compact result` attaches both conditions to the lane being delegated. The existing fresh-context verification instruction remains a separate reason to delegate. `In Team mode` conditions the board direction on the live root’s mode, and `delegated lane owners and progress` limits it to work already delegated.

Keep the existing delegation assertions. Under `## Delegate only to parallelize`, assert the complete qualifying phrase and the complete board sentence. The existing section delivers both wherever working principles are active. An on-demand skill would require invocation, and a second always-on section would violate the **Delegation guidance** requirement. DSH’s dynamic `team:policy` already supplies the tool-use details.

### 3. Recover 125 bytes from four phrases and fix both sentence boundaries

The following are exact substring replacements in `contract.md`. Each surrounding line keeps its LF terminator. The line 13 replacement is shown in full in decision 2.

| Line | Old | New | UTF-8 byte delta |
| --- | --- | --- | ---: |
| 7 | `A "Create", "continue", or "speed up" request approves no hidden additions; name the need, simpler route, and extra work before an unrequested feature, lifecycle behavior, or acceptance scenario, then ask; tests needed for the agreed result stay in the agent's discretion.` | `"Create", "continue", and "speed up" authorize no extras. For an unrequested feature, lifecycle behavior, or acceptance scenario, name the need, simpler route and extra work, then ask. Choose tests needed for the agreed result.` | 272 → 227, **−45** |
| 10 | ``Ask a user decision with `ask_user_question`, one question, the recommended option first and labelled `(Recommended)`, each description naming its plus and minus`` | ``For user decisions, use `ask_user_question` with one question, `(Recommended)` first, and each option's plus and minus`` | 161 → 118, **−43** |
| 18 | `A PASS proves only its scope: a skipped check or a stale trigger is not a fix.` | `A PASS covers what ran. Skips or stale triggers prove no fix.` | 78 → 61, **−17** |
| 20 | `Instant progress: mark a task done` | `Tick each task` | 34 → 14, **−20** |
| 24 | `` not a menu `complete` `` | `` not a menu. `complete` `` | 21 → 22, **+1** |

The trims preserve the text and behavior covered by the existing checks.

- Line 7 retains `lifecycle behavior, or acceptance scenario` and `tests needed for the agreed result`. It still requires the agent to explain the need, simpler route, and extra work before asking. The following sentences retain `is a means`, `test-only activation`, `production behavior change`, and `scope decision`.
- Line 10 retains `ask_user_question`, `(Recommended)`, `plus and minus`, `marginal option`, and `if only one operational option is viable, state it and take it`.
- Line 18 retains the scope of a PASS and the skipped-check and stale-trigger qualifications. The surrounding assertions still match `the workflow owns the review close`, `tools and records remain`, `Run what the user runs and observe it`, and `then leave nothing of yours running`.
- Line 20 retains the checkbox transition, the same-turn condition, `never batch ticks`, and `Name the commit and check in the reply`. The line 24 period retains `not a menu` and `evidence for every requirement`.
- Line 13 retains `One agent is the default`, the written-plan and checkpoint instructions, `at most one runnable lane`, `one tagged worker per other independent lane`, both tag forms, `in its name or description`, and `verify in a fresh context`.

The delegation qualifier costs **62 bytes** including its leading space. The additional line 7 and line 18 trims recover exactly those 62 bytes. The board sentence costs **74 bytes** including its leading space. The periods on lines 13 and 24 cost **1 byte each**. The net delta is `62 + 74 + 1 + 1 − 45 − 43 − 17 − 20 = +13` bytes. The source contract grows from **6,102 to 6,115 bytes**, and its generated vendored copy has the same delta. The footer and policy substitution each contribute zero changed bytes.

| Rendered `goal_default_on_pending` | Current bytes | Proposed bytes | Estimated tokens |
| --- | ---: | ---: | ---: |
| `enabled (operational)` | 6,280 | 6,293 | 1,573.25 |
| `enabled (reversible)` | 6,279 | 6,292 | 1,573 |
| `disabled` | 6,267 | 6,280 | 1,570 |

The largest complete rendering uses `6,293 / 4 = 1,573.25` estimated tokens. It leaves **7 bytes** under 6,300 and **1.75 estimated tokens** under 1,575. These are measurements of the proposed text. The regression test continues to enforce the documented ceilings.

## Risks / Trade-offs

- [Per-request cost] → Every model step in a new Team-enabled session carries the upstream `team:policy` section and four tool schemas: `team_task_create`, `team_task_list`, `team_task_get`, and `team_task_update`. This cost also applies to single-agent work and is separate from the working-principles budget. The root toggle and profile override remain available.
- [Team mode toggled off] → DSH withdraws the team tools on subsequent steps. The phrase `In Team mode` makes the board direction inapplicable. The descendant acceptance case checks the next step after each live toggle.
- [Small prompt margin] → Today’s 20 bytes of headroom fall to 7. Check all three registered renderings with the footer included.
- [Release timing] → Installed profiles receive the default and contract when they install or update to the next setup release. Merging this change alone does not update those profiles.

## Migration Plan

1. Land the defaults source and disposable acceptance driver in the first lane. Land the contract and its assertions in the second lane. Run `pnpm exec vitest run packages/plugin-working-principles/test/budget.test.ts` for the wording and all three rendered budgets.
2. After both source lanes hand off, the serial integration lane runs `pnpm gen` and owns both shared generated outputs. Run `pnpm dogfood` against a profile copy and `node scripts/manual/accept-agent-teamwork.mjs` against the generated setup in a fresh throwaway home. The driver creates a fake change and checks the session cases in `tasks.md` without owner interaction.
3. Run `pnpm validate:repo` and `pnpm check` on the integrated revision. Verify a repeat `pnpm gen` leaves no diff and run the final `pnpm gen:check`. Start reviews after the gates finish so a build cannot interrupt a live review.
4. Ship through the next setup release. No data migration is required. The owner can toggle the current root off or set a profile override for future roots. To roll back the distributed default, remove the `agent-team` defaults entry in a later release and regenerate the setup patch. A full rollback also reverts the guidance edit and regenerates its vendored copy. Saved `team/mode` selections remain effective across either rollback.

## Open Questions

None.
