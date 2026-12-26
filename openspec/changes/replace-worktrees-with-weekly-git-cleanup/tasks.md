# Tasks

## 1. Remove the Worktrees plugin

- [x] 1.1 Delete `packages/plugin-worktrees/**`, its vendored setup copy, root project reference, setup default row, desktop selection snapshot entry, dedicated `docs/DETAIL.md`, current docs references, and the `worktree-cleanup` main spec.
- [x] 1.2 Remove the deleted manifest from the backlog dependency pin list and its fixture, update the dependency inventory command, accept both retired worktrees row ids in dogfood, and update the retired-row test.
- [x] 1.3 Refresh `pnpm-lock.yaml`, run `pnpm gen` and `pnpm build` with `DSH_SKIP_UPDATE=1`, and verify no stale `plugin-worktrees` generated or vendored files remain.
- [x] 1.4 Run the affected removal checks (`pnpm validate:repo`, `pnpm gen:check`, dogfood/dependency tests, and a targeted repository reference scan) and record the passing commands in `verification.md`.

## 2. Design the replacement with Codex

- [x] 2.1 Audit the installed DSH 0.3.0-rc.5 Schedule and Workspace APIs with an independent Codex pass and record the verified contract, idempotency protocol, failure modes, and limits in `design.md`.
- [x] 2.2 Define the Host-only `@dsh-studio/plugin-weekly-git-cleanup` package, its opt-in row, minimal configuration, durable binding, and owner-controlled lifecycle in `design.md` and the `weekly-git-cleanup` delta spec.
- [x] 2.3 Write the Russian Automation-task prompt in `prompt.md`, including current-Host Workspace inventory, stalled/merged/clean criteria, safe automatic deletion, owner escalation in the reused Session, and honest limitations.

## 3. Implement the new weekly cleanup plugin

- [ ] 3.1 Create `packages/plugin-weekly-git-cleanup` as a Host-only bundle with manifest, icon, locale metadata, fragment row `dsh-studio-weekly-git-cleanup`, root TypeScript reference, and the packaged prompt asset derived from `prompt.md`.
- [ ] 3.2 Implement Schedule reconciliation: adopt or create one marked task, store the durable binding, preserve `new_once -> session`, update only an unchanged plugin-owned prompt with compare-and-swap, respect owner pause/edit/delete, and never delete the task on disposal.
- [ ] 3.3 Pass the effective Workspace JSON registry path and supported defaults into the packaged prompt, and fail closed for unsupported storage without adding a model-visible tool or cleanup code.
- [ ] 3.4 Add tests for first creation, adoption, duplicate-marker conflict, owner prompt edits, pause/resume/delete, missing task non-resurrection, template upgrade preserving target/title/timing/status, missing services, and prompt rendering.
- [ ] 3.5 Ship the row opt-in (disabled by default) in the setup defaults, document enabling/stopping and the prompt-only limits in `README.md` and `docs/plugins.md`, and regenerate setup artifacts.

## 4. Verify the new plugin before release

- [ ] 4.1 Run narrow tests, typecheck, lint, build, generation drift, repository validation, and OpenSpec strict validation.
- [ ] 4.2 Verify a throwaway profile in a temporary `DSH_HOME`: enabling creates exactly one weekly `new_once` task; first delivery creates one Session and each later delivery reuses it; deleting the task is not undone by restart; stopping requires pausing/deleting the task.
- [ ] 4.3 Exercise the prompt on throwaway Git repositories covering merged clean stale removal, unmerged escalation, dirty/ignored protection, squash-merge ambiguity, DSH-owned and snapshot protection, missing registry, and owner follow-up; record residual prompt-only risks.
- [ ] 4.4 Amend the active `add-backlog-automation` planning artifacts that still assume the removed Worktrees plugin owns cleanup, before that change is archived.
