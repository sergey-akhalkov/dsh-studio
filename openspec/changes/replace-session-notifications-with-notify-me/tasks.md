# Tasks

## 1. Add the default notifier pin

- [ ] 1.1 Add commit `7c76c685f199935f6740e4923e992036bc34a37c` of `chromoany/dsh-notify-me` to `dsh.json` → `installBundles.git` and `install.ps1` → `$GitBundles`; add the matching `dsh-notify-me` commit row to `packages/plugin-dependencies/dependencies.yml`. Verify `pnpm validate:repo` accepts the pin agreement.
- [ ] 1.2 Regenerate the dependency inventory (`pnpm gen`) and verify the generated file lists `dsh-notify-me` at the same commit.
- [ ] 1.3 Document `dsh-notify-me` as the default notifier in `README.md`, `docs/install.md`, and `docs/plugins.md`, including its Settings → Notifications section, the commit pin, the opt-out/removal command, and the manual-install command.

## 2. Remove the in-repo notifications bundle

- [ ] 2.1 Delete `packages/plugin-notifications/**` and its root `tsconfig.json` reference. Verify the package directory is gone.
- [ ] 2.2 Run `pnpm install` to drop the lockfile importer, then `pnpm gen` to regenerate the setup manifest, setup patch, and vendored tree. Verify `packages/setup` has no `plugin-notifications` dependency, row, or vendored copy.
- [ ] 2.3 Update the repository docs (`README.md`, `docs/install.md`, `docs/plugins.md`, `docs/openspec-status.md`) and the `session-notifications` spec removal; verify no live link or migration row still targets the removed bundle.

## 3. Verify

- [ ] 3.1 Run static checks: `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm gen:check`, `pnpm validate:repo`.
- [ ] 3.2 Run the affected script tests for the installer helpers, dependency inventory, generated setup, and dev loop; then run `pnpm verify:changed`.
- [ ] 3.3 Run `openspec validate replace-session-notifications-with-notify-me --strict` and confirm the change and main specs are consistent.
