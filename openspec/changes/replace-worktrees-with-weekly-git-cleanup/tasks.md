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

- [x] 3.1 Create `packages/plugin-weekly-git-cleanup` as a Host-only bundle with manifest, icon, locale metadata, opt-in worker row, always-active lifecycle companion row, root TypeScript reference, and packaged prompt asset.
- [x] 3.2 Implement Schedule reconciliation and lifecycle teardown: adopt or create one marked task, store the durable binding, preserve `new_once -> session`, update only an unchanged plugin-owned prompt with compare-and-swap, respect owner pause/edit/delete, pause on live row disable, resume on re-enable, pause-then-delete after grace on live bundle removal, keep the same task/Session across enabled or disabled Plugin Manager updates, clean up after prior disable and restart, and leave the task untouched on Host shutdown or HMR replacement.
- [x] 3.3 Render the effective Workspace JSON registry path into the prompt and fail closed for unsupported storage without adding a model-visible tool or Git cleanup code.
- [x] 3.4 Add and pass tests for creation, adoption prompt ownership, duplicate conflict, owner edits, independent pause, missing-task non-resurrection, template upgrade, CAS conflict retry, concurrent serialization, row disable/resume, grace removal, enabled and disabled update reattach, disable-then-remove in one Host and after restart, Host shutdown/HMR preservation, failed-delete retry, missing services, packaging import, and prompt rendering.
- [x] 3.5 Ship the worker row opt-in in setup defaults with the lifecycle companion active, document ownership, grace, update/removal behavior, startup-only offline edits, and prompt-only limits in `README.md` and `docs/plugins.md`, and regenerate setup artifacts.

## 4. Verify the new plugin before release

- [x] 4.1 Run narrow tests, typecheck, lint, build, generation drift, repository validation, OpenSpec strict validation, and independent Codex review rounds until `APPROVE`.
- [x] 4.2 Verify real throwaway Host behavior: one weekly `new_once` task, first-delivery target conversion and Session file, row disable/resume, bundle removal deletion after grace, enabled and disabled update reattach, removal after restart with disabled worker, and Host restart persistence (recorded in `verification.md`).
- [x] 4.3 Audit the prompt rules against the designed throwaway repository scenarios and record residual prompt-only risks; destructive model execution against live repositories is intentionally not run in this release.
- [x] 4.4 Record the follow-up that the active `add-backlog-automation` planning artifacts still describe the removed Worktrees sweep and must be amended by that change's owner before archive.
- [x] 4.5 Hide the lifecycle companion row from the Plugins page by shipping it as an always-active Cordis group row with an empty entry list; update the fragment parser, plugin role selection, packaging test, spec, design, and docs, then regenerate.
