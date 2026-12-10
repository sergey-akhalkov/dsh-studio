# Tasks

## 1. Ship the portable Team mode default

- [ ] 1.1 Add `- id: agent-team` with `config: {defaultEnabled: true, maxTasks: 256}` to `packages/setup/defaults.yml`. Run `pnpm gen` and verify that `packages/setup/cordis.patch.yml` configures the existing shipped row with both values.
- [ ] 1.2 Run `pnpm dogfood` against a copy of the desktop profile. Verify that `checkSetupDefaults` passes for `agent-team`: it compares the composed config with the shipped values when the profile has no override and respects an existing profile override.

## 2. Add conditional task-board guidance

- [ ] 2.1 In `packages/plugin-working-principles/assets/working-principles/contract.md`, replace `One agent is the default A multi-file` with `One agent is the default. A multi-file`. Append `In Team mode, track delegated lane owners and progress on the task board.` to that bullet. Verify that both sentences appear under `## Delegate only to parallelize` and the existing lane and worker instructions remain intact.
- [ ] 2.2 Replace ``Ask a user decision with `ask_user_question`, one question, the recommended option first and labelled `(Recommended)`, each description naming its plus and minus`` with ``For user decisions, use `ask_user_question` with one question, `(Recommended)` first, and each option's plus and minus``. Replace `Instant progress: mark a task done` with `Tick each task`. Verify the two trims save 43 and 20 UTF-8 bytes respectively.
- [ ] 2.3 Replace `` not a menu `complete` `` with `` not a menu. `complete` ``. Verify that the added period ends the blocker instruction and preserves the complete phrase `` `complete` needs current evidence for every requirement ``.
- [ ] 2.4 In `packages/plugin-working-principles/test/budget.test.ts`, assert that the delegation section contains the complete sentence `In Team mode, track delegated lane owners and progress on the task board.` Run `pnpm exec vitest run packages/plugin-working-principles/test/budget.test.ts`. Verify the operational, reversible, and disabled renderings measure 6,293, 6,292, and 6,280 bytes respectively, with a maximum of 1,573.25 estimated tokens.
- [ ] 2.5 Run `pnpm gen` to refresh `packages/setup/node_modules/@dsh-studio/plugin-working-principles/assets/working-principles/contract.md`. Verify the vendored copy matches the source and `pnpm gen:check` passes.

## 3. Verify the integrated change

- [ ] 3.1 Run `pnpm validate:repo` and `pnpm check` on the pinned integration revision. Verify both commands pass.
- [ ] 3.2 Run `pnpm gen` on that clean revision, then verify `git diff --exit-code` reports no changes.

## Workflow follow-up

- After the gate commands finish, use `workflows` to review the checked lanes and close the reviews. Commit a current task-review PASS for every checked task.
- Sync the `portable-setup` and `session-guidance` deltas into their main specs.
- Run `pnpm reviews:check --change enable-agent-teamwork-default` and confirm it passes.
- Obtain the required `integration-review` PASS through `workflows`, then archive `enable-agent-teamwork-default`.
