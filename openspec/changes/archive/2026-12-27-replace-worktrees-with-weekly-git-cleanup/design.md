# Design

## Decision

Use a tiny Host-only plugin as a **bootstrap for one Schedule task**, not as a cleanup engine:

- package: `@dsh-studio/plugin-weekly-git-cleanup` under `packages/plugin-weekly-git-cleanup`;
- opt-in worker row: `dsh-studio-weekly-git-cleanup`;
- always-active lifecycle companion row: `dsh-studio-weekly-git-cleanup-lifecycle`, from the same
  package module and fragment, marked `group: true` with `config: []` so the Plugins page omits
  it as a non-group entry; the plugin selects the lifecycle role by that array config;
- entry: `src/host/index.ts` plus `schedule.ts`, `state.ts`, `prompt.ts`, and `config.ts`;
- packaged prompt asset: `assets/weekly-cleanup.md` (the reviewed text is `prompt.md` in this
  change);
- the worker row is opt-in (`disabled: true` in `packages/setup/defaults.yml`) because enabling it
  creates a recurring automated cleanup across every registered Workspace. The companion row is
  active by default so task lifecycle cleanup survives worker disable and Host restart.

The plugin has no Client half, no sidebar, no routes, no tools, no skill, no Git commands, and no
dependency on the removed Worktrees package. Schedule owns the weekly timer, delivery, Session
reuse, task persistence, pause/resume, and delivery history. The lifecycle companion owns only the
short removal grace timer and presence check needed to couple task cleanup to plugin lifetime.

This change implements both the removal and the replacement. Owner-approved implementation tasks
are tracked in `tasks.md`; release waits for independent Codex approval and the release gate.

## Why a plugin at all

An Automation task can also be created by hand. The plugin exists only to make installation and
prompt upgrades reproducible: the task text lives in the shipped package instead of being copied by
the owner, and a fresh installation creates the task once when the row is enabled. The plugin does
not hide cleanup logic; the prompt is the whole product behavior.

## Verified DSH 0.3.0-rc.5 contract

The design uses only public Host APIs present in the installed build:

- `ctx.schedule.create({ title, prompt, timing, target }, actorSessionId?, signal?)` creates durable
  tasks (`@deepseek-ai/dsh-schedule/src/index.ts:424`);
- `ctx.schedule.catalog()` returns every stored task, including paused and ended tasks
  (`index.ts:484`), and `view({ id })` returns one entry or `schedule_not_found`;
- `edit({ id, action: 'update' | 'delete', ... })` supports an `expectedUpdatedAt` compare-and-swap
  (`index.ts:598`, `index.ts:614`);
- `timing: { kind: 'weekly', weekly: { weekdays: [isoDay], time: 'HH:MM:SS', time_zone: 'IANA' } }`
  is a first-class weekly rule. A two-line RRULE is an equivalent fallback;
- `target: { kind: 'new_once', create: { cwd?, agentPreset? } }` reserves a Session id at creation.
  The first delivery creates that Session and changes the target to `{ kind: 'session', sessionId }`
  (`types.ts:361-366`); every later delivery reuses it;
- `ctx.workspaceRegistry.list()` is the authoritative current-Host Workspace registry
  (`@deepseek-ai/dsh-workspace/src/index.ts:395`). It has no model-visible tool. The base JSON
  backend stores the same records in the effective storage root's `workspace.json`.

There is no atomic create-if-absent keyed by an owner id in Schedule: every `create()` generates a
new id. The plugin therefore serializes its own reconciliation and records a durable binding. It
does not promise uniqueness across two independent Host processes sharing one Schedule store;
that unsupported topology is detected as a marker conflict where possible and never auto-deletes a
task.

## Plugin configuration

Only options needed to create the task are accepted. Defaults work without configuration.

| Field | Default | Meaning |
|---|---|---|
| `weekday` | `1` (Monday) | ISO weekday 1-7 of the first weekly rule |
| `time` | `"04:00:00"` | Local wall-clock time in the configured zone |
| `timeZone` | `"Europe/Moscow"` | IANA zone stored in the weekly rule |
| `cwd` | omitted | Directory of the first created Session; omission uses the Host project directory. It must already belong to a registered Workspace if the Session is to appear under one |
| `agentPreset` | omitted | Preset of the first created Session; omission uses the Host default |
| `workspaceRegistryFile` | effective `$DSH_HOME/storages/workspace.json` | Absolute path rendered into the prompt as the Workspace registry source |

Changing these values after creation does **not** rewrite owner-visible task fields. The owner can
edit title, schedule, pause/resume, or delete the task in Automation tasks. Re-applying config to a
live task would fight those edits and, for `target`, could reserve a second Session.

The stale threshold is not a plugin option. The prompt uses a deliberately conservative 30 days.
The old plugin's `staleDays: 7` only marked unfinished work as `stalled`; it never authorised
deletion by age. A shorter threshold in a prompt that deletes both checkout and branch should be a
reviewed prompt change, not a quiet config tweak.

## Ownership, binding, and updates

The prompt starts with a stable private marker:

`<!-- dsh-studio:weekly-git-cleanup owner=primary template=1 -->`

The plugin stores a small versioned JSON binding under the machine-local
`~/.dsh-setup/weekly-git-cleanup/<scope>.json` (override the root only in tests through
`DSH_SETUP_WEEKLY_GIT_CLEANUP_STATE_ROOT`). `<scope>` is a hash of the Host profile directory, or
of `DSH_HOME` + `DSH_PROFILE` when no profile context exists. The binding holds `taskId`,
`templateVersion`, `lastAppliedPrompt`, `promptOwned`, an optional `removalPaused`, and a state:
`bound`, `paused-by-plugin`, `removing`, `deleting`, or `absent`. `promptOwned` is true only when
the plugin created that exact prompt or applied it itself; an adopted task with custom text is
bound by id but its prompt is never treated as plugin-owned. It stores no repository data, prompts
delivered to the model, or secrets.

Reconciliation on plugin activation, after `schedule` and the Session creation provider
(`sessionController`) are ready:

1. With no binding, scan the complete Schedule catalog (all statuses). Exactly one task carrying the
   private marker is adopted. None creates one task with `new_once`. More than one marker task is a
   conflict: report it, create nothing, delete nothing.
2. The created task uses the rendered prompt, the configured weekly timing, and the configured
   Session creation values. It records the returned id and prompt in the binding.
3. With a `bound`, `paused-by-plugin`, or `removing` binding, read that task id. A missing task is
   marked `absent` and is **never recreated**; a missing task is indistinguishable from an owner
   deletion and the owner's deletion wins.
4. On activation with `paused-by-plugin`, resume the task with `active: true` and a fresh
   `expectedUpdatedAt` only while it is still paused. If the owner resumed it manually while the
   plugin was off, only mark the binding `bound`. A task the owner deleted becomes `absent`.
5. On activation with `removing`, first cancel the pending removal timer. Resume only when
   `removalPaused` is true and the task is still paused; an owner-paused task stays paused. Then
   mark the binding `bound` and continue with the same task and session.
6. If `promptOwned` is true and the stored prompt still equals `lastAppliedPrompt`, a newer packaged
   template is applied with an update carrying only `prompt` and `expectedUpdatedAt`. On
   `schedule_conflict`, reread and re-evaluate once. The plugin never changes title, timing,
   target, or an owner's paused/ended state during a template upgrade.
7. If the stored prompt differs from `lastAppliedPrompt`, or `promptOwned` is false, the plugin
   leaves the prompt alone. Adoption alone never grants ownership of custom text.
8. After the first delivery the stored target is `session`; the binding keeps using the same task
   id. Updates never send `target` again, so the reused Session cannot be replaced accidentally.
9. A `deleting` binding from an interrupted removal retries deletion before any new creation. A
   confirmed `absent` binding persists until the plugin's own binding state is cleared by a fresh
   installation.

All reconciliation and teardown operations for one binding file serialize through a
process-global scope lock, so concurrent activations in one Host cannot both pass an empty catalog
check and create duplicate tasks. Cross-process atomicity remains outside DSH 0.3.0-rc.5.

## Coupled disable and removal lifecycle

**Requirement:** turning the plugin off MUST stop its Automation task, and removing the bundle MUST
remove that task. The task is not an independent leftover.

The installed DSH 0.3.0-rc.5 lifecycle permits distinguishing the cases at the plugin's final
teardown without deleting the task on every Host shutdown. Plugin Manager updates a bundle live by
removing the installed version and then installing its replacement, so the design separates a
live row disable, a replacement update, and a real bundle removal:

- `Entry.update` writes `options.disabled` before calling `fiber.dispose()` when a live row is
  disabled (`cordis-plugin-loader/src/config/entry.ts:145-152`);
- `EntryGroup.remove` deletes the entry from `tree.store` before calling `fiber.dispose()` when a
  bundle layer is deselected or removed (`cordis-plugin-loader/src/config/group.ts:74-84`);
- during Host/tree shutdown the owning tree context's root fiber has no uid, while an HMR code
  replacement deletes the runtime and leaves the entry registered and enabled
  (`dsh-hmr/src/index.ts:886-893`).

The finalizer runs while the Host is still running and classifies its disposal from the owning
Loader entry and tree:

| Observation during disposal | Meaning | Action |
|---|---|---|
| Tree root fiber is disposed | Host shutdown or restart | Leave the task unchanged; the next Host start reconciles it. |
| Entry is still registered and enabled | HMR/code replacement or ordinary config restart | Leave the task for the replacement instance. |
| Entry is still registered and disabled | Owner disabled the plugin row while the Host runs | Pause the task with `edit({ patch: { active: false } })`, persist `paused-by-plugin`, then let disposal finish. |
| Entry is no longer registered while the tree is active | Bundle was deselected, removed, uninstalled, or temporarily removed for an update | Immediately pause an active task, persist `removing` with `removalPaused`, start a five-minute grace timer, and let the always-active lifecycle companion handle later removal even if the worker fiber was already disabled. |

These two owner-visible outcomes are intentional:

- **Disable row:** the task is paused, not destroyed. Re-enabling the row resumes the same task
  and its reused Session. If the owner paused it independently, re-enable leaves it paused.
- **Plugin Manager update (remove, then install), row enabled:** the removed version pauses and
  marks the task `removing`. The replacement activation inside the grace window cancels the timer,
  resumes the same task and Session, and applies any newer packaged prompt through its
  compare-and-swap. Task id, Session id, delivery history, and independent owner edits/settings
  are preserved.
- **Plugin Manager update, row disabled:** the replacement entry exists but has no fiber and never
  calls `apply()`. The lifecycle companion sees the worker entry return in Loader (config event or
  its short pending-removal poll), cancels the timer and changes `removing` back to
  `paused-by-plugin`. The task stays paused with the same id and Session; a later row enable runs
  the worker and resumes it.
- **Remove/deselect the bundle without a return:** the task is paused immediately, then after the
  grace window deleted together with its binding and delivery history. Reinstalling after that
  creates a fresh task and a fresh Session. Tests can shorten the grace through
  `DSH_SETUP_WEEKLY_GIT_CLEANUP_REMOVAL_GRACE_MS`.

The always-active lifecycle companion registers one root-scoped Loader observer per Host. It is a
separate group Loader row, which DSH plugin inventory omits from the Plugins page and keeps
always enabled, so it also runs after a Host restart that starts with the worker row already
disabled. On `loader/partial-dispose` (active=false) for the worker row id it starts the
idempotent grace path; this works for active removal and for **disable row, then remove bundle**,
where the disposed worker fiber receives no second finalizer call. The worker finalizer also calls
the same grace path for an active bundle removal. While a removal is pending, the companion checks
Loader for the worker entry again (on config/plugin-manager/HMR events and a 50 ms poll) so a
disabled replacement cancels deletion. At Host shutdown the root effect stops polling and flushes
pending removals. A real uninstall is therefore paused immediately and deleted after at most the
grace window.

Pause and Schedule edits await inside the finalizer/observer path. If the final deletion fails, the
binding stays `deleting` and the failure is logged; the next activation retries deletion. An owner
deletion is still honored: the plugin never recreates a missing bound task.

Startup-only profiles have an inherent limit: if a profile is edited or a package is removed while
no Host is running, no plugin code executes to clean up. With HMR enabled (Desktop/Web and the
live Plugin Manager path), disable and remove are applied and cleaned up in the running Host.
If the process crashes while a removal is pending and the bundle is already absent on restart, no
companion runs; the paused task remains for manual cleanup. An update whose install phase outlasts
the five-minute grace loses the old task and creates a fresh one when it finally activates. These
cases are documented rather than hidden.

## Prompt contract

The exact prompt source is [prompt.md](prompt.md), copied into the package as
`assets/weekly-cleanup.md`. The plugin replaces its `{{WORKSPACE_REGISTRY_FILE}}` placeholder with
the effective registry path. It is written in Russian because the owner talks to the reused
Session in Russian. It does not create other tasks or Sessions.

### Scope and inventory

- Scope is the current DSH Host only, not every profile, remote Host, or every directory on disk.
- Read the effective Workspace registry JSON rendered from the plugin's `workspaceRegistryFile`
  option (default `$DSH_HOME/storages/workspace.json`). A missing or unexpected file stops deletion.
- Validate `unit.name = workspace`, version, initialization, absence of `pendingMutation`, and that
  `global.workspaceIds` agrees with `tables.workspaces[id].path`. Inconsistent or incomplete data
  forbids deletion for the run.
- Group Workspace directories by canonical Git common directory; skip and report non-Git or missing
  directories. Do not scan arbitrary directories for repositories.
- Enumerate every registered worktree and every local branch, including branches without a
  checkout. Remote-tracking branches are never deleted.

### Automatic removal criteria

The prompt permits removal only when every condition is established:

- **Stalled**: last confirmed activity is at least 30 days ago. The agent considers the tip commit
  date, branch and worktree reflogs, checkout creation/first observation, working-file times, and
  known Session activity. A fresh worktree created on an old commit is not stale. Missing or
  unreliable age evidence is `unknown`, not stale.
- **Merged**: the candidate tip is an ancestor of a confirmed local integration branch. Prefer
  `main`, then `master`, then a valid `origin/HEAD` target that exists locally, and otherwise ask
  the owner. A closed PR, a similar diff, or a vanished remote branch does not prove merge.
  Squash/rebase merges that fail the ancestry check stay for owner review.
- **Clean**: no staged, unstaged, untracked, or ignored files; no populated submodule, nested
  repository, or flagged hidden change; no in-progress Git operation. Ignored files are owner data.
- **Unprotected**: never the primary checkout, the Session's own directory, a locked worktree, a
  detached HEAD, a workflow review snapshot under `.dsh/workflows/snapshots/`, or a DSH-owned
  checkout under `.agents/worktrees/`. DSH-owned worktrees belong to the native worktree runtime's
  Session-archive lifecycle and are reported, not removed by this prompt.
- **Not in use**: no concrete sign of use, including a running process in the directory, a Git lock,
  or known unarchived Session membership. DSH-owned checkouts and review snapshots stay protected
  when Session activity cannot be established. An ordinary linked worktree outside those paths may
  be removed only after the accessible checks find no sign of use and its confirmed age is at least
  30 days. This remains a best-effort check and can race a process that starts later.

Removal order is `git worktree remove <path>` without `--force` from a retained checkout, then a
fresh branch/OID/checkout check, then `git branch -d <branch>`. The prompt forbids `--force`,
`branch -D`, `clean`, `reset --hard`, recursive directory deletion, unlock, prune, fetch, and
changing upstream refs to make deletion pass. Worktree and branch removal are separate operations;
a failure leaves an explicit partial result.

### Escalation in the reused Session

Every stalled item that is not auto-removed is listed with repository, path/branch, tip, age,
unique commits, dirty/ignored state, publication evidence, and a recommendation.

- Recommend **доделать** when the work is unfinished or still needed (open work, meaningful unique
  changes, dirty files).
- Recommend **рассмотреть удаление** when it appears abandoned or superseded.
- The weekly report ends with one compact question asking which items to finish, delete, or keep.

An owner's later reply is scoped only to the named items. Deleting an unmerged or dirty item needs
a fresh state check and a new explicit loss warning; the weekly prompt never authorises
force-deletion. Silence is not consent. Unresolved items keep their identifiers next week, with
their changes marked.

## Workspace discovery without a helper

The prompt uses the JSON Workspace registry because it needs no new model-visible tool and keeps
the plugin within the requested "only creates a task" boundary. This supports the installed
Desktop/Web JSON storage, not an arbitrary remote Host or a non-JSON backend. An implementation
should pass the effective path into the prompt template rather than silently falling back to a
different home.

The model has no confirmed tool for current Session occupancy across all Workspaces. The prompt
therefore protects DSH-owned paths whenever occupation is unknown, and allows ordinary linked
worktrees only on the absence of concrete evidence of use. A race can still occur between a check
and a deletion. A future read-only helper over `workspaceRegistry.list()` plus
`workspace/session-activity` would improve coverage, but it is intentionally outside this minimal
design.

## Truthful limits

This design can create the task and deliver the instruction with one reused Session. It cannot
give a deterministic guarantee that a non-deterministic model performs every Git check correctly or
that no concurrent process starts work between check and removal. Prompt injection from
repository-controlled text is a residual risk; the prompt treats names, messages, and file contents
as data and passes paths as separate arguments. Schedule delivery is at-least-once and records
inbox delivery, not successful cleanup. The latest missed weekly occurrence is delivered after
downtime; the Host must be running.

Lifecycle teardown is reliable only while a Host is running to apply the change and execute the
finalizer. A startup-only profile edited or uninstalled while no Host runs cannot pause or delete
the task automatically. If the final Schedule delete fails and the plugin never activates again,
the task stays until a retry or manual removal. The teardown classification uses the installed
Cordis Loader entry/tree shape, so a DSH upgrade must re-run the lifecycle tests.

If hard safety guarantees and automatic cleanup coverage become required, the next step is a
read-only activity/registry helper or a deterministic programmatic executor, not a larger prompt.
