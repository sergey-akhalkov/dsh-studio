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

The new `@dsh-studio/plugin-weekly-git-cleanup` package and prompt are design-only in this change.
No runtime package, task creation, Session reuse, or prompt execution has been implemented or
tested yet.
