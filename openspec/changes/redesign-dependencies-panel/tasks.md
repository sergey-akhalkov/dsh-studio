# Tasks

## 1. Shared contracts and inventory

- [x] 1.1 Add the required `usedBy` string to `InventoryRow`, `readRow`, and all 23 `dependencies.yml` rows; regenerate `inventory.generated.ts` and verify `pnpm gen` succeeds and `pnpm exec vitest run scripts/test/dependencies.test.ts` rejects a row with a blank `usedBy`.
- [x] 1.2 Add `usedBy` to `WireRow` and `decodeRow`, rejecting a missing or empty value; verify the client wire test decodes a row with the label and rejects one without it.
- [x] 1.3 Add `latestPrerelease` to `CheckRow`, the route payload, and the wire decoder; verify the wire and route tests decode the flag and reject a missing one.
- [x] 1.4 Replace `updatePlan` with `explorePrompt(rows, selection)` in `plan.ts`; verify the plan test covers the selected order, `current -> target`, the short commit form, the latest suffix, the used-by label, and the fixed discuss-first sentence.
- [x] 1.5 Update the acceptance fixture and every hand-built `WireRow` with `usedBy` and `latestPrerelease`; verify `pnpm exec vitest run packages/plugin-dependencies` compiles and the existing client/host tests pass.
- [x] 1.6 Document the new inventory field in `docs/contributing.md` and verify the row-field paragraph names `usedBy` as display metadata, not part of the pin agreement.

## 2. Stable-latest check

- [x] 2.1 Make `newestFrom` stable-first (highest release without a prerelease identifier, otherwise the highest prerelease with the flag) and use it in the release, range, fork, and commit evaluators; verify new check tests for stable, only-prerelease, and both-value cases.
- [x] 2.2 Use the chosen newest value for the update/decision comparison while keeping `newestAdmissible` and the `includePrerelease` target rules unchanged; verify the update-state tests, the outside-range decision, and the DSH include-prerelease row.
- [x] 2.3 Pass `latestPrerelease` through the route and mark it in the page contract; verify the route test and the over-long-latest path.
- [x] 2.4 Run `pnpm exec vitest run packages/plugin-dependencies/test/host` and verify every existing check, presence, and route scenario still passes.

## 3. Right-sidebar registration

- [x] 3.1 Register the `sidebarRightTabs` type (panel id, kind, root address, `canOpen`, title, guide entry and command id) and the `sidebar.right.pane.tab` body keyed by the panel id; verify the registration test asserts the tab type, the guide, the slot key, and the locale namespace.
- [x] 3.2 Remove the `settings.section` and `settings.section.icon` registrations, the remount-on-label effect, `SECTION_ID`, `DependenciesIcon`, and `navLabel`; verify the registration test finds no Settings registration and the plugin stays inert when the rightbar services are absent.
- [x] 3.3 Add the tab body wrapper over the store and availability with `useSyncExternalStore` and the optional request seam; verify the client test renders a ready snapshot, a no-session reason, and a check action.
- [x] 3.4 Update `package.json` client injection, the description, and `locale/en.json`; add the guide, table, Environment, prompt, and state keys and remove the plan/confirmation keys; verify `pnpm build` and the locale-key test.

## 4. Table, Environment, and prompt

- [x] 4.1 Rebuild `DependenciesView` as the versioned table with group rows, the header select-all (checked/mixed), row checkboxes, default all-updates selection, per-row status word, and the row disclosure; verify the page test covers row anatomy, the default count, the unselectable reasons, and the group order.
- [x] 4.2 Add the Environment section for range/presence rows with used-by, state, running/window or presence subline, two-column wide and one-column narrow layout, and the disclosure detail; verify the page test covers each Environment state and the no-checkbox rule.
- [x] 4.3 Replace the plan preview and confirmation modal with the prompt preview, Copy, and the direct `begin`/`write` handoff; verify the page and handoff tests cover the appended text, an occupied composer, a zero selection, a missing session, and the decision-row assessment.
- [x] 4.4 Add the container query and narrow row layout at 560 px, the sticky footer, the prompt preview disclosure, the `role="status"` messages, and the focus/aria contract; verify the page test renders the narrow class, the mixed header state, and the keyboard targets.
- [x] 4.5 Verify the built client contains no `Modal`, no `updatePlan`, and no Settings section by running `pnpm build` and searching the emitted client for the removed symbols.
- [ ] 4.6 Compare the implementation with `mockups/dependencies-redesign.html` at 430, 500, and 700 px in both themes; verify every item in `mockups/README.md` and record each deliberate difference in `design.md`.

## 5. Documentation

- [x] 5.1 Update `docs/plugins.md`: the right-sidebar tab, the guide/command, the versioned table, the Environment, the default selection, the prompt handoff, the stable latest, and `usedBy`; verify the section names the tab and has no Settings-page claim.
- [x] 5.2 Update `docs/install.md` (the Settings-page references and the prerequisite notes), `docs/contributing.md` if the inventory row fields moved, and `README.md` if it repeats the Settings placement; verify `rg` finds no stale "Dependencies page in Settings" sentence.

## 6. Change-intake mockup capture

- [x] 6.1 Add `scripts/check-design-mockups.ts` and the `design:mockups:check` package script; verify the new script tests pass for a recorded mockup, no mockup, a missing copy, and a missing citation or visual verification task.
- [x] 6.2 Update the `change-intake` interface prompt to record `mockup: <path>` or `mockup: none`, the spec prompt to copy the mockup, write the checklist, cite it, and run the check, and the spec evidence to include `pnpm design:mockups:check {name}`; verify the OpenSpec workflow contribution test still sees the seven steps and the owned spec-review step.
- [x] 6.3 Update `docs/workflows.md` (Intake flow) and `docs/plugins.md` (change-intake contribution); verify the docs name the mockup record, copy, checklist, citation, and check.

## 7. Generated tree and integration

- [ ] 7.1 Run `pnpm gen` and `pnpm build`; verify `pnpm gen:check` passes and `git diff --exit-code` after the build shows only the intended generated outputs.
- [ ] 7.2 Run `pnpm validate:repo`, `pnpm validate:composition`, `pnpm design:mockups:check redesign-dependencies-panel`, and `openspec validate redesign-dependencies-panel --strict`; verify all exit zero.
- [ ] 7.3 Run `pnpm exec vitest run packages/plugin-dependencies`, the typecheck, and lint for the touched packages; verify the plugin suite, the typecheck, and Biome pass.
- [ ] 7.4 In the Web dev host, verify the guide card and command open the tab, the default selection, the Environment disclosure, the prompt append and Copy at 430 and 700 px, the no-session reason, and keyboard-only operation; verify the 1:1 checklist in `mockups/README.md`.
- [ ] 7.5 Run the full `pnpm check` and `git diff --exit-code` after the build; verify the gate is green or triage every failure as a flake or an owned defect.

## Workflow follow-up

- Keep `mockups/dependencies-redesign.html` and `mockups/README.md` as the 1:1 reference with the change; the archive preserves the copy.
- Run the task reviews per section and the integration review during apply; a checked task needs a committed `reviews/<taskId>.json` PASS.
- Sync the delta into `openspec/specs/dependencies-dashboard/spec.md` and `openspec/specs/openspec-workflows/spec.md` and archive after the reviews; `pnpm reviews:check --change redesign-dependencies-panel` before archiving.
- Release only when the owner asks; batch the release with the other verified changes.
