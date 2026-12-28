# weekly-git-cleanup Specification

## Purpose
Keeps one opt-in, plugin-owned weekly Git cleanup Automation task bound to its plugin lifecycle; the
reused owner Session reports stalled worktrees and local branches, removes conservatively confirmed
merged clean candidates, force-removes stale ordinary linked worktrees at the configurable threshold,
and escalates protected or unmerged work to the owner.

## Requirements

### Requirement: One plugin-owned Automation task

When its opt-in Host row is enabled and the Schedule service is ready, the plugin SHALL ensure that
exactly one weekly task owned by this installation exists. The task SHALL use the packaged cleanup
prompt, the configured weekly weekday/time/time zone, the configured `forceWorktreeDays` threshold,
and a `new_once` delivery target. The plugin
SHALL NOT create a second task while the bound task exists, and SHALL NOT add a Client surface,
timer, tool, route, or Git cleanup implementation.

#### Scenario: First enabled activation

- **WHEN** the plugin has no binding and the complete Schedule catalog contains no task with its
  private owner marker
- **THEN** it creates one active task with the rendered prompt, configured weekly timing, and
  `new_once` target, and stores the returned task id in its durable binding

#### Scenario: Existing marker task is adopted

- **WHEN** the plugin has no binding and the catalog contains exactly one task with its marker
- **THEN** it adopts that task id without creating another task or replacing its Session, and
  records prompt ownership only when the text already equals the packaged prompt

#### Scenario: Duplicate marker tasks are not resolved destructively

- **WHEN** the catalog contains more than one task with the plugin's marker
- **THEN** the plugin reports the conflict and creates, updates, and deletes no task

#### Scenario: Concurrent activations share one scope lock

- **WHEN** two reconciliations for the same binding scope run concurrently in one Host
- **THEN** they serialize and create at most one marked task

### Requirement: Reused Session and immutable ownership fields

The task SHALL deliver every occurrence to the Session reserved by its `new_once` target. Plugin
updates SHALL NOT send a new `target`, timing, title, or status merely because a newer package
template is installed. Owner edits to those fields and to pause/resume state SHALL remain in
effect.

#### Scenario: First delivery reserves and later reuses one conversation

- **WHEN** the weekly occurrence first becomes due
- **THEN** Schedule creates one conversation for the reserved Session, and later occurrences are
  delivered to that same conversation

#### Scenario: Template upgrade preserves the conversation

- **WHEN** the packaged prompt changes and the stored binding still owns an unchanged prompt
- **THEN** the plugin updates only the prompt with `expectedUpdatedAt`, without resending
  `new_once` or changing title, timing, target, or paused/ended status

### Requirement: Coupled disable and removal lifecycle

The package SHALL ship an always-active lifecycle companion row that Plugin Manager does not list
as a plugin. Disabling the worker row SHALL pause its bound task. Bundle deselection or removal
SHALL pause immediately and delete after a grace window unless the worker entry returns. Host
shutdown and HMR replacement SHALL leave the task for the next activation.

#### Scenario: Plugins page shows one Git cleanup row

- **WHEN** the setup bundle is installed and the Plugins page lists plugin rows
- **THEN** only the opt-in worker row appears as Git cleanup, and the lifecycle companion
  runs as a group row that the inventory omits from that list

#### Scenario: Plugin row is disabled and re-enabled

- **WHEN** the owner disables the plugin row while the Host runs
- **THEN** the finalizer pauses the bound task, persists `paused-by-plugin`, and re-enabling the
  row resumes that same task and its reused Session

#### Scenario: Bundle is deselected or uninstalled

- **WHEN** the bundle layer is removed from the live composition
- **THEN** the plugin immediately pauses an active task, persists `removing`, and after the grace
  window deletes the task and binding; a later installation creates a fresh task and Session

#### Scenario: Enabled Plugin Manager replacement reattaches within grace

- **WHEN** a live update removes the bundle and installs its replacement before the grace expires
- **THEN** the replacement activation cancels removal and keeps the same task id, reused Session,
  delivery history, and owner settings while applying a newer packaged prompt by compare-and-swap

#### Scenario: Disabled replacement cancels deletion

- **WHEN** a live update installs a replacement worker row that remains disabled
- **THEN** the always-active companion sees that worker entry return, cancels the grace timer,
  changes `removing` back to `paused-by-plugin`, and keeps the same paused task and Session for a
  later row enable

#### Scenario: Removed bundle was already disabled

- **WHEN** the row was disabled first, including across a Host restart, and the bundle is removed
  afterwards in the running Host
- **THEN** the companion's root-scoped Loader removal observer, not the disposed worker fiber,
  starts the grace removal so the paused task and binding are still deleted

#### Scenario: Host shutdown or HMR replacement

- **WHEN** the tree is stopping or the plugin code is replaced while its entry stays enabled
- **THEN** the task is left unchanged for the next activation or replacement instance

### Requirement: Owner deletion and edits stay authoritative

The plugin SHALL record a durable binding before treating a task as its own. If the bound task
disappears, the plugin SHALL mark it `absent` and SHALL NOT recreate it. The plugin SHALL NOT
overwrite an owner-edited prompt, a prompt adopted without proof of plugin authorship, or an
independent owner pause.

#### Scenario: Owner deletes the task

- **WHEN** the bound task is missing from Schedule after the owner deletes it
- **THEN** the plugin records it as absent and creates no replacement on this or later activations

#### Scenario: Owner edits the prompt

- **WHEN** the stored prompt differs from the last prompt the plugin applied
- **THEN** a template upgrade leaves the owner's prompt unchanged

#### Scenario: Adopted custom prompt survives later activations

- **WHEN** the plugin adopts a marked task whose prompt differs from the packaged prompt
- **THEN** later activations keep that custom prompt unchanged because adoption alone does not
  mark the text as plugin-owned

#### Scenario: Owner paused the task independently

- **WHEN** the task is paused but the binding is not marked `paused-by-plugin`
- **THEN** the plugin leaves it paused on activation and during template updates

### Requirement: Current-Host Workspace inventory

The packaged prompt SHALL enumerate only Workspaces registered in the current DSH Host. It SHALL
use the effective JSON Workspace registry and validate its identity, initialization, pending
mutation state, and ordered-id agreement before any deletion.

The Session SHALL group repositories by canonical Git common directory and inspect every
registered worktree and local branch, including branches without a checkout. It SHALL report
non-Git and unavailable Workspaces.

#### Scenario: Missing or inconsistent registry

- **WHEN** the registry file is missing, has an unexpected backend or format, has a pending
  mutation, or its ordered ids disagree with its workspace records
- **THEN** the Session stops without deleting any worktree or branch and reports the failure

#### Scenario: Several Workspaces share one repository

- **WHEN** two registered Workspace directories resolve to the same Git common directory
- **THEN** the report counts one repository and inspects each registered worktree and local branch
  once

### Requirement: Configurable worktree force threshold

The plugin SHALL expose a volatile `forceWorktreeDays` setting (default 28 days, integer 1-365) in
the Plugins settings form, render its value into the packaged cleanup prompt, and update the owned
task prompt when the setting changes without replacing the task, reused Session, timing, or
owner-owned fields.

#### Scenario: Setting change updates the prompt

- **WHEN** the owner changes `forceWorktreeDays` in the Plugins settings form
- **THEN** the plugin updates the owned task prompt with the new threshold while keeping the task
  id, reused Session, timing, and owner-owned fields

#### Scenario: Invalid or omitted threshold

- **WHEN** the setting is omitted or outside the integer range 1-365
- **THEN** an omitted value uses the default 28 days and an invalid value is rejected before it can
  change the task prompt

### Requirement: Forced removal of stale worktrees

The prompt SHALL authorize one `git worktree remove --force -- <path>` only for ordinary linked
worktrees idle for at least the configured threshold, even when dirty, ignored, detached, or
unmerged. Primary, current, nested, `.agents/worktrees/`, locked, in-progress, and in-use worktrees
MUST stay protected. Branch deletion MUST stay `git branch -d` only, and an unmerged branch MUST
survive a forced worktree removal.

#### Scenario: Stale ordinary worktree is force-removed

- **WHEN** an unprotected ordinary linked worktree has no confirmed activity for at least the
  configured threshold, including when it has ignored/untracked/modified files or an
  unmerged/detached checkout
- **THEN** the Session removes that checkout with a single `git worktree remove --force -- <path>`,
  reports discarded data, and keeps an unmerged branch for owner review

#### Scenario: Protected worktree stays

- **WHEN** a stale worktree is a primary checkout, contains the current session or another
  registered worktree, is under `.agents/worktrees/`, is locked, has an active Git operation, or has
  a concrete sign of use
- **THEN** the Session preserves it and states the protection

#### Scenario: Unmerged branch survives forced worktree removal

- **WHEN** a stale ordinary worktree is force-removed while its branch tip is not an ancestor of the
  integration branch
- **THEN** the Session keeps that branch and lists its unique commits for owner review

### Requirement: Conservative automatic cleanup

For branches and ordinary cleanup without forced removal, the prompt SHALL permit automatic removal
only when the candidate is confirmed stalled for at least 30 days (or the configured worktree
threshold for worktrees), its tip is an ancestor of a confirmed integration branch, a worktree is
clean including no ignored files or populated submodules, and the candidate is unprotected and not
in use.

#### Scenario: Merged clean stalled ordinary worktree

- **WHEN** an ordinary linked worktree is confirmed stale, merged and clean, its branch is not
  checked out elsewhere, and no protection or concrete sign of use applies
- **THEN** the Session removes only that checkout without force and, after rechecking the branch,
  deletes the merged local branch with the safe delete command

#### Scenario: Uncertain or protected candidate

- **WHEN** merged status, stale age, cleanliness, publication, or use cannot be established, or the
  candidate is a DSH-owned or review-snapshot checkout
- **THEN** outside the forced stale-worktree rule, the Session preserves it, states the reason, and
  lists it for the owner instead of using a force option or bypassing the protection

#### Scenario: Squash-merged or dirty work

- **WHEN** a branch's changes may have been squash- or rebase-merged but its tip is not an ancestor
  of the integration branch, or a dirty worktree does not qualify for configured forced removal
- **THEN** no automatic deletion occurs and the item is escalated with evidence

### Requirement: Safe deletion commands and protected checkouts

Ordinary automatic removal SHALL use `git worktree remove` without `--force`, then `git branch -d`
without `-D`; a single `git worktree remove --force` is permitted only for the configurable
stale-worktree path, never `--force --force`, `branch -D`, `git clean`, `reset --hard`, unlock, or
prune. Primary, current, locked, DSH-owned, and integration-branch candidates MUST be protected.

#### Scenario: Protected checkout remains untouched

- **WHEN** a candidate is a DSH-owned `.agents/worktrees/` checkout or a review snapshot
- **THEN** the Session does not remove it and reports the protection

### Requirement: Owner escalation in the reused Session

The weekly report SHALL list every stalled item not removed automatically with evidence and one
primary recommendation: finish it or consider deleting it, ending with a numbered owner question.

A later reply SHALL authorize action only for explicitly named items after a fresh state check.
Deleting an unmerged branch requires a new explicit loss confirmation. A later reply SHALL NOT
extend forced removal to dirty worktrees outside the configured stale-worktree rule.

#### Scenario: Stalled unmerged work is found

- **WHEN** a stalled local branch or worktree is not merged into the confirmed integration branch
- **THEN** the Session keeps it, recommends «доделать» or «рассмотреть удаление» with a short
  rationale, and asks the owner which items to finish, delete, or keep

#### Scenario: Owner confirms deletion of an unmerged branch

- **WHEN** the owner explicitly selects a previously numbered unmerged branch for deletion
- **THEN** the Session rechecks its state, lists the commits and changes that will be lost, and
  only after a new explicit confirmation deletes that exact branch without touching other items

### Requirement: Honest prompt-only limitations

The plugin design and documentation SHALL state that prompt-driven cleanup, including forced removal
of stale worktrees that may discard uncommitted or ignored data, is best-effort model behavior, not
a deterministic safety guarantee.

#### Scenario: Unsupported cases are documented

- **WHEN** the plugin design and documentation describe cleanup guarantees
- **THEN** they identify non-JSON Workspace storage, other Hosts or profiles, unavailable
  current-Session occupancy, races with other processes, prompt injection from repository text,
  at-least-once Schedule delivery, and the absence of atomic create-if-absent or automatic uninstall
  cleanup in DSH 0.3.0-rc.5

#### Scenario: Checks are incomplete

- **WHEN** any required inventory, registry, age, merge, cleanliness, or availability evidence is
  unavailable
- **THEN** the weekly report states that cleanup is incomplete and makes no claim of guaranteed
  safety
