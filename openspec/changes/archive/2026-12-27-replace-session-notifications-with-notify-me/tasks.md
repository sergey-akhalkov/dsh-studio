# Tasks

## 1. Add the default notifier pin

- [x] 1.1 Add commit `7c76c685f199935f6740e4923e992036bc34a37c` of `chromoany/dsh-notify-me` to `dsh.json` → `installBundles.git` and `install.ps1` → `$GitBundles`; add the matching `dsh-notify-me` commit row to `packages/plugin-dependencies/dependencies.yml`. Verify `pnpm validate:repo` accepts the pin agreement.
- [x] 1.2 Regenerate the dependency inventory (`pnpm gen`) and verify the generated file lists `dsh-notify-me` at the same commit.
- [x] 1.3 Document `dsh-notify-me` as the default notifier in `README.md`, `docs/install.md`, and `docs/plugins.md`, including its Settings → Notifications section, the commit pin, the opt-out/removal command, and the manual-install command.

## 2. Remove the in-repo notifications bundle

- [x] 2.1 Delete `packages/plugin-notifications/**` and its root `tsconfig.json` reference. Verify the package directory is gone.
- [x] 2.2 Run `pnpm install` to drop the lockfile importer, then `pnpm gen` to regenerate the setup manifest, setup patch, and vendored tree. Verify `packages/setup` has no `plugin-notifications` dependency, row, or vendored copy.
- [x] 2.3 Update the repository docs (`README.md`, `docs/install.md`, `docs/plugins.md`, `docs/openspec-status.md`) and the `session-notifications` spec removal; verify no live link or migration row still targets the removed bundle.
- [x] 2.4 Teach dogfood to accept the retired `dsh-studio-notifications` and `dsh-setup-notifications` owner-patch rows and cover both ids in `scripts/test/dogfood.test.ts`.

## 3. Verify

- [x] 3.1 Run static checks: `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm gen:check`, `pnpm validate:repo`.
- [x] 3.2 Run the affected script tests for the installer helpers, dependency inventory, generated setup, and dev loop; the rc release gate uses `pnpm verify:changed:static`.
- [x] 3.3 Run `openspec validate replace-session-notifications-with-notify-me --strict` and confirm the change and main specs are consistent.
- [x] 3.4 Run `pnpm validate:composition`, `pnpm validate:installer` on pinned DSH 0.3.0-rc.5, and `pnpm dogfood`; verify the default `dsh-notify-me` install, retired-row acceptance, and untouched live profile.
