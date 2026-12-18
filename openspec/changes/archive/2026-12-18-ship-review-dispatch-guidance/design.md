# Design

## Context

The setup ships `reviewAutostart: false`. A due review ordinarily needs an explicit start.
The `workflows` model tool already selects due units for the calling session in its workspace
and issues every selected start before awaiting any admission. Its batch form reports
started, refused, and already-live units.

The existing tool description documents the `all` parameter. The always-on working contract
does not tell the agent when to use it. The plugin-owned OpenSpec task-lane addendum directs
the agent to start each lane immediately and illustrates the individual selector form.

Two observations establish the cost of the missing guidance.

- Six separately awaited calls admitted reviews serially. Sixteen other runs reached the
  provider queue while the engine admitted each distinct review immediately.
- A review in a workspace receiving merges ended with `ERROR reviewed-inputs-changed` and
  named 37 changed files. A review started in a lane worktree created its run file only in
  that worktree's `.dsh/workflows/runs/`.

`docs/workflows.md` already explains both tactics. The setup must deliver them through the
instructions available to an agent working outside this repository.

## Goals / Non-Goals

**Goals**

- Make both decisions available before the first review start in a newly installed session.
- Keep loaded OpenSpec guidance consistent with the always-on instruction.
- Preserve immediate review at task tick, concurrent dispatch, review freshness, and
  portable approval coverage.
- Stay within the existing prompt and skill-asset budgets.

**Non-Goals**

- Change review selection, scheduling, retries, provider limits, snapshots, or gate ownership.
- Enable automatic review starts or remove targeted review commands.
- Share local run stores between worktrees or make a verdict immune to edits of its own
  reviewed inputs.
- Add a project template, a new prompt section, a skill, or an installer step.

## Decisions

### 1. Put the default in the existing working contract

Use `packages/plugin-working-principles/assets/working-principles/contract.md`, registered
by `registerContract` as `dsh-studio:working-principles` at order 110. This contribution
reaches a session with the default setup before an OpenSpec skill loads or a workflow runs.

The compact instruction should express the following rule.

> Call `workflows(action: "start", all: true)` once per due review wave in this session and
> workspace. Start task or section reviews in the lane's own worktree before merge.

Keep the instruction near the existing lane or review obligations. Preserve the row's
`alwaysOn: false` behavior and suspension instructions.

The contract asset currently occupies 6,115 UTF-8 bytes. The registered section includes its
footer and the rendered assumption policy. Its ceiling is 6,300 bytes, or 1,575 estimated
tokens. Recover space by tightening existing prose without dropping obligations. Measure
every policy rendering and retain the current ceilings.

The workflows plugin's `workflows-active-runs` context cannot carry this default. It is
absent before the first run and has an existing five-line bound. The repository's
`AGENTS.md` has six bytes of headroom and does not travel with an installation.

### 2. Make the shipped apply instructions agree

Update the first-party addendum in
`packages/plugin-openspec/assets/guidance/task-lanes.md`. The plugin appends it to
`openspec-propose`, `openspec-update-change`, and `openspec-apply-change`.

As documented in `docs/openspec.md` under "Provenance and updates", this addendum lives
outside the pinned `assets/openspec/` tree and survives `pnpm openspec:update`. Leave the
upstream skill bodies, license, lock, and loader unchanged. Keep the addendum below its
existing 4,096-byte limit.

The addendum supplies the operational detail that would consume the always-on budget.
The existing `openspec-skills` requirement already defines its delivery and provenance.
Those rules remain unchanged.

### 3. Define a wave by the caller's actual scope

A wave consists of the review units currently due for one calling session in one workspace.
Start it immediately with `workflows(action: "start", all: true)`. Do not wait for another
task to finish simply to make a larger batch.

The batch accepts no `definitionId`, `change`, `task`, or `section`. It can include
whole-scope and task-scope units across changes. Inspect the returned outcomes, leave
already-live units alone, and address refusals through their existing remedies.

Retain the individual selector form for an intentionally targeted review or fresh round.
Separate lane worktrees have separate calling scopes. Each owning session dispatches its
own due wave without waiting for another lane's verdict.

The existing `Batch review start` and `Batch review start report` requirements already
define the implementation. No model-tool schema or dispatch code changes are needed.

### 4. Review the lane before integration

The session rooted in the lane worktree starts its task or section review against that
lane's unmerged inputs. A shell directory change in a session bound to the integration
workspace does not establish a different workflow workspace.

A merge into the integration checkout cannot alter the separate lane checkout's reviewed
inputs. A frozen snapshot also permits independent work to proceed. If snapshot creation
falls back to live inputs, restore snapshot support and rerun or defer writes to those
inputs until settlement. A discarded verdict supplies no approval.

Inspect the run and its local review record in the originating worktree. On a current
task-review `PASS`, commit the engine-produced
`openspec/changes/<change>/reviews/<taskId>.json` approvals with the lane before merging.
The integration checkout receives those tracked approvals through Git. Leave
`.dsh/workflows/runs/` and `.dsh/workflows/records/` local.

The required integration review still evaluates the combined revision in the integration
workspace. A lane approval cannot satisfy that obligation.

### 5. Preserve the existing admission policy

`packages/plugin-workflows/src/host/review-queue.ts` explicitly treats `concurrency`,
`maxQueued`, and `waitTimeoutMs` as retired compatibility fields. Their presence in
`DEFAULT_REVIEW_QUEUE` and configuration validation does not impose an admission bound.

The batch overlaps caller-side admission waits. Provider capacity can still delay reviewer
execution. Keep provider settings, retry behavior, per-unit serialization, and
`reviewAutostart: false` unchanged.

## Risks / Trade-offs

- **Prompt growth.** The current contract nearly fills its budget. Test the assembled prompt
  in operational, reversible, and disabled policy configurations and retain the existing
  assertions for unrelated instructions.
- **Unintended review scope.** `all: true` selects the caller's entire due set. Preserve the
  explicit selector path for deliberate single-unit work.
- **Missing evidence after merge.** Local workflow history stays in the originating checkout.
  Require the portable approval commit before handoff.
- **Overstated isolation.** A write in the lane itself can still invalidate a live-input
  review. Keep the fallback and retry guidance explicit.

## Migration Plan

Regenerate and commit the setup copies with the source assets. The next ordinary setup
release distributes the guidance to new installations and upgraded profiles. Existing
projects need no edits. A rollback restores the previous packaged guidance through the
normal version downgrade.

## Open Questions

None.
