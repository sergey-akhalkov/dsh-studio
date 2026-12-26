# Verification

## Removal checks

Run in the `replace-worktrees-janitor` worktree on 2026-12-26 with `DSH_SKIP_UPDATE=1`:

| Command | Result |
|---|---|
| `pnpm install --offline` | lockfile importer for `plugin-worktrees` removed |
| `pnpm gen` | `1078` files for `25` plugins, `16` defaults, `1050` vendored files |
| `pnpm build` | `25` workspace packages built against DSH `0.3.0-rc.5` |
| `pnpm gen:check` | `1078` generated files match, `25` plugins |
| `pnpm validate:repo` | `2689` files scanned, `25` plugin packages, no problems |
| `pnpm typecheck` | passed |
| `pnpm lint` | completed with the repository's existing warnings/infos and no errors |
| `openspec validate replace-worktrees-with-weekly-git-cleanup --strict` | valid |
| `pnpm exec vitest run scripts/test/dogfood.test.ts` | `73` passed |
| `pnpm exec vitest run packages/plugin-backlog/test/dependency.test.ts -t "updates only the owning document, the inventory, and the lockfile for schemastery"` | passed |

`packages/plugin-backlog/test/dependency.test.ts` also has one pre-existing failure:
`covers every committed inventory row with one Host-owned procedure` reports the `dsh-notify-me`
row, which has no procedure in the baseline source. The same test fails on the untouched main
checkout at `45786f13a`; it is unrelated to the Worktrees removal.

## Reference scan

Current source, generated setup files, lockfile, active docs, and the desktop selection snapshot no
longer reference `@dsh-studio/plugin-worktrees` except the explicit retired-row migration notes,
tests for those retired rows, and archived/historical documents. No old plugin tests are run by the
workspace. Existing sweep reports and the old plugin's archived change are left intact.

## Not yet verified

## New plugin implementation checks

Run in the same worktree with `DSH_SKIP_UPDATE=1` after implementing
`packages/plugin-weekly-git-cleanup` and the first Codex review repairs:

| Command | Result |
|---|---|
| `pnpm install --offline` | lockfile includes the new workspace package |
| `pnpm build` | `26` workspace packages built against DSH `0.3.0-rc.5` |
| `pnpm gen` / `pnpm gen:check` | `1095` generated files match, `26` plugins |
| `pnpm validate:repo` | `2732` files scanned, `26` plugin packages, no problems |
| `pnpm typecheck` | passed |
| `pnpm lint` | no errors; repository warnings/infos remain |
| `pnpm exec vitest run packages/plugin-weekly-git-cleanup/test` | `50` passed across config/prompt, packaging, reconciliation, and lifecycle suites |
| `openspec validate replace-worktrees-with-weekly-git-cleanup --strict` | valid |

The tests cover task creation, adoption without claiming custom-prompt ownership, duplicate-marker
conflict, owner prompt edits, independent owner pause, missing-task non-resurrection, prompt upgrade
preserving target/title/timing/status, compare-and-swap conflict retry, concurrent reconciliation
serialization, row disable pausing and re-enable resuming the same task and reused Session, owner
manual resume, immediate pause and delayed removal on bundle removal, Plugin Manager update
reattach, removal after a prior row disable via the root Loader observer, failed-delete retry, Host
shutdown flush and preservation, HMR replacement preservation, missing Schedule service, config
validation, binding scope/path, packaged prompt rendering, and import of the vendored setup copy.

### Throwaway DSH Host verification

A fresh temporary `DSH_HOME` under the worktree `.tmp/` was booted with the installed DSH
`0.3.0-rc.5` Web host (`--profile wgc-test --no-open --port 0`) and the linked rebuilt plugin
bundle. The live Desktop profile and its data were not touched. The binding root used
`DSH_SETUP_WEEKLY_GIT_CLEANUP_STATE_ROOT` and the grace used
`DSH_SETUP_WEEKLY_GIT_CLEANUP_REMOVAL_GRACE_MS=5000` inside that throwaway environment.

- Enabling the bundle created exactly one active weekly task (`kind: weekly`, `04:00:00`,
  `Europe/Moscow`, Monday, `new_once`) with the rendered prompt containing the effective
  Workspace registry path and a durable `bound` binding with `promptOwned: true`.
- Writing `disabled: true` for the row in the temp profile patch applied through HMR: the task
  became `paused` and the binding became `paused-by-plugin`.
- Removing the bundle from `dsh.profile.bundles` after that row disable: the root-scoped Loader
  observer moved the binding to `removing`, kept the task paused, and after the grace window the
  task and binding were both deleted. This exercises the case where the disposed plugin fiber gets
  no second finalizer call.
- Re-enabling the row and re-adding the bundle created one fresh active task with `promptOwned:
  true`; its task id and reserved Session id differed from the deleted one.
- Simulating a live Plugin Manager update by removing the bundle and re-adding it inside the grace
  window: the task went `paused` + binding `removing`, then reattached to `active` + `bound` with
  the same task id and same reserved Session id. After waiting past the original grace window the
  same single task remained active, so the pending delete was cancelled.
- Making the task overdue and restarting the Host: Schedule delivered it, changed the target from
  `new_once` to `session` with the same reserved Session id, saved one delivery receipt, and left
  the binding `bound`. A second forced overdue occurrence was not delivered while that throwaway
  Session's first model turn had no configured model credentials and held the reused execution
  slot; later-delivery reuse follows Schedule's stored `session` target, and the tests assert that
  plugin updates never resend `target`.
- Stopping and restarting the Host left the single active task and its binding unchanged; no
  duplicate task was created.

### Residual limits

The new plugin is implemented and its lifecycle verified for the live HMR profile. Prompt-driven
cleanup remains best-effort model behavior, not a deterministic safety gate; the full Russian prompt
is not executed against live repositories during this verification. Startup-only profiles edited or
uninstalled while no Host runs cannot run the plugin finalizer and may leave a task for manual
cleanup. A live update whose network install phase outlasts the five-minute grace deletes the old
task and creates a fresh one when the replacement finally activates. A hard process crash during a
pending removal can lose its timer; the paused task then awaits the next activation or manual
cleanup.
