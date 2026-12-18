# Proposal

## Why

The setup already supports concurrent review starts and worktree-local review snapshots.
The agent still has to know how to use them. Six individually awaited starts admitted six
reviews serially, and a review in a shared workspace lost its verdict when concurrent merges
changed 37 reviewed files.

Commit `d2ea312e2` documents both remedies in `docs/workflows.md`. An installed session in
another project does not receive that page. The shipped OpenSpec task-lane guidance still
illustrates a separate start for each lane.

The owner wants both tactics to survive installation, upgrades, and a change of project.

## What Changes

- Add a compact review-dispatch rule to the existing always-on `dsh-studio:working-principles`
  section. Issue one `workflows(action: "start", all: true)` call per wave of due reviews in
  the calling session and workspace. Start a lane's task or section review from that lane's
  own worktree before merging it.
- Align the plugin-owned OpenSpec task-lane addendum with that rule. Explain batch scope,
  targeted starts, snapshot fallback, and the distinction between local run records and
  portable approvals.
- Keep the existing prompt budgets, review gates, explicit-start default, admission behavior,
  and provider configuration.
- Regenerate the setup's packaged copies so the rules reach other projects without any
  project-local instructions.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-guidance` gains an always-on review-dispatch requirement in the existing bounded
  working contract.
- `workflows` extends "Review overlap in the apply loop" with the batch invocation, the
  calling worktree rule, and the approval handoff between worktrees.

## Impact

- `packages/plugin-working-principles/assets/working-principles/contract.md` and its prompt
  and budget tests.
- `packages/plugin-openspec/assets/guidance/task-lanes.md` and its skill-provider tests.
- `docs/principles.md` for the working contract description and measured prompt cost.
- Generated copies under `packages/setup/node_modules/@dsh-studio/` through `pnpm gen`.

The change uses the review functionality already shipped in 6.1.0. It has no dependency
on another active change, adds no configuration or dependency, and requires no engine,
installer, profile, or project migration.
