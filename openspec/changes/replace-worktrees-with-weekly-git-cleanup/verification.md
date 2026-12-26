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
`packages/plugin-weekly-git-cleanup`:

| Command | Result |
|---|---|
| `pnpm install --offline` | lockfile includes the new workspace package |
| `pnpm build` | `26` workspace packages built against DSH `0.3.0-rc.5` |
| `pnpm gen:check` | `1091` generated files match, `26` plugins |
| `pnpm validate:repo` | `2727` files scanned, `26` plugin packages, no problems |
| `pnpm typecheck` | passed |
| `pnpm lint` | no errors; repository warnings/infos remain |
| `pnpm exec vitest run packages/plugin-weekly-git-cleanup/test` | `39` passed across config/prompt, reconciliation, and lifecycle suites |
| `openspec validate replace-worktrees-with-weekly-git-cleanup --strict` | valid |

The tests cover task creation, adoption, duplicate-marker conflict, owner prompt edits,
independent owner pause, missing-task non-resurrection, prompt upgrade preserving target/title/
timing/status, row disable pausing and re-enable resuming the same task and reused Session, owner
manual resume, bundle removal deleting task and binding, failed-delete retry, Host shutdown/HMR
classification, missing Schedule service, config validation, binding scope/path, and packaged
prompt rendering.

### Throwaway DSH Host verification

A temporary `DSH_HOME` under the worktree `.tmp/` was booted with the installed DSH `0.3.0-rc.5`
Web host (`--profile wgc-test --no-open --port 0`) and the linked new plugin bundle. The live
Desktop profile and its data were not touched; the plugin binding root was redirected under the
temporary home.

- Enabling the bundle created exactly one active weekly task (`kind: weekly`, `04:00:00`,
  `Europe/Moscow`, Monday, `new_once`) with the rendered prompt containing the effective
  Workspace registry path and a durable `bound` binding.
- Writing `disabled: true` for the row in the temp profile patch applied through HMR: the task
  became `paused` and the binding became `paused-by-plugin`.
- Writing `disabled: false`: the same task id and same reserved Session id became `active` again,
  with binding `bound`.
- Removing the bundle from `dsh.profile.bundles`: the task and binding were both deleted.
- Re-adding the bundle: a new task id and new reserved Session id were created.
- Making the task overdue and restarting the Host: Schedule delivered it, changed the target from
  `new_once` to `session` with the same reserved Session id, saved one delivery receipt, and
  created one Session file. A second forced overdue occurrence was not delivered while that
  throwaway Session's first model turn had no configured model credentials and held the reused
  execution slot; later-delivery reuse follows Schedule's stored `session` target, and the unit
  tests assert that plugin updates never resend `target`.
- Stopping and restarting the Host left the single active task and its `bound` binding unchanged;
  no duplicate task was created.

### Residual limits

The new plugin is implemented and its lifecycle verified for the live HMR profile. Prompt-driven
cleanup remains best-effort model behavior, not a deterministic safety gate; the full Russian
prompt is not executed against live repositories during this verification. Startup-only profiles
edited or uninstalled while no Host runs cannot run the plugin finalizer and may leave a task for
manual cleanup.
