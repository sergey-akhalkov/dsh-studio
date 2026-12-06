# Proposal

## Why

The Dependencies page is a Settings page for something that is not a setting: it reports the setup's third-party upstream pins and hands an update discussion to the session, but it configures nothing. Its row-card list makes the dependency, the consumer, the current pin, and the newest version hard to scan, and its confirmation modal hands over a long command-by-command plan instead of starting the discussion the owner actually wants. The owner reviewed the mockups in `.dsh/design/dependencies-redesign/mockups.html` and chose a right-sidebar tab with a versioned table plus an Environment section, all available updates selected by default, and one `/openspec-explore` prompt for the selected dependencies. The owner also asked that the result be guaranteed to match the approved mockup; the mockup is now checked into the change with a 1:1 checklist, and the change intake will require that capture for future changes.

## What Changes

- Move the page from a root-scoped `settings.section` to a session-scoped right-sidebar tab, opened like OpenSpec and Worktrees from the right-sidebar guide and the commands palette. **BREAKING**: the Dependencies entry and its navigation count disappear from Settings.
- Replace the row-card list with a versioned table: selection checkbox, dependency name and package/repository, used by, current version/pin, latest stable version, and status. Group rows by decision (Updates available, Up to date, Needs attention, Could not check).
- Add an Environment section for range and presence rows (DeepSeek Harness, Node.js, uv, nuphus-mcp, rtk, python, playwright, ffmpeg) with used by, running/presence, the declared window, and state. It is reported, never selected or updated.
- Select every available update by default; add a header select-all with a mixed state; keep current, decision, could-not-check, installed, not-installed, unpinned, and needs-attention rows unselectable with a stated reason.
- Replace the ordered update plan, the confirmation modal, and the plan preview with one `/openspec-explore` prompt over the selected rows. The prompt names each dependency, current -> target, the latest value when different, and used by, and asks the agent to discuss first and not edit files or create a change. It is appended to the current session's composer, never submitted; Copy works without a session.
- Prefer the newest **stable** release for the latest value and for the update/decision comparison; use a prerelease only when no stable release exists and mark it as one. The admissible target rules, the declared ranges, and the `includePrerelease` row behavior do not change.
- Add a required authored `usedBy` label to every inventory row and carry it into the table, the Environment, the row detail, and the prompt.
- Check the owner-approved mockup into the change and make it the visual contract: a tracked `mockups/dependencies-redesign.html`, a `mockups/README.md` 1:1 checklist, a Visual-contract requirement, and a verification task at 430, 500, and 700 px in both themes.
- Extend the change intake: the interface draft records `mockup: <path>` or `mockup: none`; the spec step copies the mockup into the change, writes the checklist, cites it in the artifacts, and runs `pnpm design:mockups:check <name>`, which passes when no mockup is recorded.
- Remove the settings icon, the navigation count, the modal, and the command plan. Keep the Host route, the once-per-run check, the request budgets, the previous-snapshot behavior, the presence lookup, and the pin-agreement validation.

## Capabilities

### New Capabilities

None. The behavior remains the `dependencies-dashboard` capability; the surface and the handoff change.

### Modified Capabilities

- `dependencies-dashboard`: the page moves to a session-scoped right-sidebar tab; the row list becomes a versioned table plus an Environment section; the selection and default behavior change; the command plan and confirmation modal become one `/openspec-explore` prompt handoff; the latest value and update/decision state use the newest stable release with a marked prerelease fallback; the inventory gains `usedBy`; the keyboard and state requirements follow the table and the prompt; the approved mockup is the tracked visual contract.
- `openspec-workflows`: the change intake records an owner-approved design mockup, copies it into the change with a 1:1 checklist, cites it in the artifacts, and runs `pnpm design:mockups:check`; a change without a mockup passes without a copy.

## Impact

- Plugin code: `packages/plugin-dependencies/src/client/{index.tsx,page.tsx,plan.ts,wire.ts,handoff.ts}`, `src/host/{inventory.ts,inventory.generated.ts,check.ts,routes.ts}`, `dependencies.yml`, `package.json`, `locale/en.json`, tests, fixtures, and the built `lib/**`.
- Generated tree: the embedded inventory and `packages/setup/**` after `pnpm gen`/`pnpm build`.
- Docs: `docs/plugins.md`, `docs/install.md`, `docs/contributing.md`, `docs/workflows.md`, and `README.md` if it names the Settings page.
- Intake tooling: `packages/plugin-openspec/assets/workflows/change-intake.json`, the `scripts/check-design-mockups.ts` command, its package script and tests, and the contributed-definition test.
- Change artifacts: the tracked `mockups/dependencies-redesign.html` and `mockups/README.md`, the `dependencies-dashboard` delta, and the `openspec-workflows` delta.
- Behavior: the Settings entry is removed; the tab requires a live session; the latest stable and `usedBy` change the check/wire and the visible page. There is no installation, pin write, app restart, auto-update, notification, or per-row ignore.
- The check's route and network budgets, the inventory-derived completeness, the prerequisite coverage, and the pin-agreement validation stay as they are.
