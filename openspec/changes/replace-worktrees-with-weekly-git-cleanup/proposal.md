# Proposal

## Why

The owner judged the in-repo Worktrees plugin too large for the actual need and asked to remove it
as it is. The replacement is a deliberately small plugin whose only job is to create one weekly
Automation task for the DSH Schedule service. The task's reused session audits every Workspace
registered in the current DSH Host, removes stalled worktrees and local branches that are already
merged, and escalates unmerged work with a recommendation to finish or delete it.

The owner also asked whether this can work as a prompt-only Automation task. It can: DSH 0.3.0-rc.5
lets a third-party Host plugin create a `new_once` Schedule task, and Schedule reuses the Session
created by its first delivery. The design also records what a prompt cannot guarantee. Cleanup is
best-effort model work, not a deterministic Git safety gate.

## What Changes

- Delete `packages/plugin-worktrees/**`, its root project reference, setup dependency, configured
  defaults, setup row, vendored copy, lockfile importer, dedicated `docs/DETAIL.md`, current docs,
  and the `worktree-cleanup` main spec. Existing sweep reports and archived history stay untouched.
- Accept the retired `dsh-setup-worktrees` and `dsh-studio-worktrees` profile rows as inert in
  dogfood instead of reporting them as disappeared active rows.
- Update the dependency inventory and backlog dependency pin list so neither targets the removed
  manifest.
- Design a new Host-only package, `@dsh-studio/plugin-weekly-git-cleanup`, with no Client half,
  no own timer, no tool, and no Git cleanup code. It only ensures one owned Automation task exists
  and keeps its packaged prompt current without recreating an owner-deleted task or changing the
  reused Session.
- Couple the task to the plugin lifecycle: disabling its row pauses the task and re-enabling
  resumes the same reused Session. Deselecting, removing, or uninstalling the bundle pauses the
  task immediately and deletes it after a grace window unless the bundle returns; a live Plugin
  Manager update reattaches to the same task, Session, history, and owner settings. Host shutdown
  and HMR code replacement keep the task for the next activation.
- Ship an always-active lifecycle companion row from the same package. It owns the root-scoped
  Loader observer and grace timer, so removal still cleans up after the worker row was disabled
  or after a Host restart with that row disabled, and an update that installs a disabled
  replacement keeps the paused task for the later enable.
- Add the Russian Automation-task prompt `prompt.md`. It enumerates all Workspaces registered in the
  current Host, removes only confirmed stale, merged, clean, unprotected worktrees/branches without
  force, and asks the owner to finish or delete unmerged stalled work in the same reused session.
- The new plugin implementation is designed here and remains unchecked work; this change ships the
  removal and the reviewed design/prompt, not a new runtime package yet.

## Capabilities

### New Capabilities

- `weekly-git-cleanup`: one plugin-owned weekly Automation task, reused Session, packaged prompt,
  and owner escalation in that Session.

### Modified Capabilities

- `worktree-cleanup`: removed. The old panel, sweep, reports, protection policy, and route contract
  no longer ship.

## Impact

- Removed package and generated references: `packages/plugin-worktrees/**`,
  `packages/setup/node_modules/@dsh-studio/plugin-worktrees/**`, `packages/setup/package.json`,
  `packages/setup/cordis.patch.yml`, `packages/setup/defaults.yml`, `tsconfig.json`, and
  `pnpm-lock.yaml`.
- Current docs and specs: `README.md`, `docs/plugins.md`, `docs/DETAIL.md`, `docs/install.md`,
  `docs/contributing.md`, `docs/backlog-automation.md`, and
  `openspec/specs/worktree-cleanup/spec.md`. Archived changes, review records, release notes, and
  historical status entries are not rewritten.
- A profile that selected the standalone `@dsh-studio/plugin-worktrees` bundle removes that
  selection itself; a leftover row override is inert. Existing sweep reports under
  `~/.dsh-setup/worktree-reports/` remain read-only history.
- The replacement plugin owns task teardown for live profile operations: its finalizer pauses on
  row disable and deletes on bundle removal. Edits or package removal performed while no Host is
  running cannot run plugin code and are outside that guarantee.
- No DSH core change is required for the weekly `new_once` task. The design intentionally adds no
  read-only Workspace/activity helper, so some candidates are kept or escalated when activity
  cannot be established.
