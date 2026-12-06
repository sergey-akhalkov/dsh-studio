# Design

## Context

See `proposal.md` for the motivation. The current plugin has a Host half (inventory, bounded check, route, presence) and a Client half that registers a root-scoped `settings.section` with a row-card list, groups, an expandable detail, a plan preview, and a confirmation modal that writes an ordered command plan through the composer handoff. The check starts once at client registration; the store is observable; the handoff already resolves the live session and appends to the composer draft.

The Client shells in this profile expose `sidebarRightTabs`, the `sidebar.right.pane.tab` keyed slot, and the right-sidebar guide (the OpenSpec, Worktrees, and Workflows design pages use it). A right-sidebar tab is session-scoped; its body mounts only with a live session. The right panel is user-resizable; its default width in this profile is about 500 px, and the mock review at 430 px is the narrow case.

The owner selected the right-sidebar tab and the "Table + Environment" variant from the mockups. The delta spec in this change is the requirement contract; this design fixes how the plugin satisfies it.

## Goals / Non-Goals

**Goals:**

- Move the page to a session-scoped right-sidebar tab without changing the Host contract or the check budgets.
- Make the four facts (dependency, used by, current, latest stable) scannable in a table at the default panel width, with the Environment as a separate list.
- Generate one `/openspec-explore` prompt for the selected updates and append it to the composer, preserving existing text; remove the confirmation modal and the command plan.
- Make `usedBy` an explicit inventory field and the latest value stable-first, with a marked prerelease fallback.
- Keep the plugin tests, the generated setup tree, the docs, and the delta spec consistent.

**Non-Goals:**

- No change to the sources, the request budgets, the presence locations, the inventory-derived completeness, or the pin-agreement validation.
- No auto-update, pin write, install, restart, notification, per-row ignore, or version editing.
- No new settings page, conversation view, theme, colour, radius, or control style; no new dependency.
- No ambient update count outside the tab header in this change; the tab header carries the count after a check.
- No implementation in this planning phase.

## Decisions

### D1. Register a right-sidebar tab, remove the Settings section

The plugin registers `sidebarRightTabs` with the panel id `@dsh-studio/plugin-dependencies/panel`, the kind `dependencies`, the root address `sidebar://dependencies`, `priority: 'extension'`, an exact `canOpen`, a title, and one guide entry with `commandId: 'dependencies.panel'`. It registers the body under `sidebar.right.pane.tab` keyed by the same id with the locale namespace. The tab type registration and the slot registration are effect-owned; the check still starts once at client registration. The `settings.section` and `settings.section.icon` registrations, the remount-on-label-change effect, the `SECTION_ID`, `DependenciesIcon`, and `navLabel` are removed.

The body takes the framework tab props (`t`, `sessionId`) and closes over the store, handoff, and availability source. It reads the store and availability with `useSyncExternalStore` over the existing `getSnapshot`/`subscribe` seams; `DependenciesView` stays the pure renderer with the existing `snapshot`, `availability`, `handoff`, and `onCheck` inputs. Selection, expanded rows, and the prompt preview are component state, so closing the tab resets them to the default all-updates selection; the completed check is not repeated.

Alternatives: keep the Settings section (wrong mental model, hidden entry, rejected by the owner); use a conversation view (wide but mixes a repository inventory into the conversation views); use a composer button plus modal (heavy for a 23-row table and not persistent). The rightbar cost is the session scope and the lost settings count; the tab header states the count.

### D2. Versioned table plus Environment, with a container query

Only release, commit, and fork rows enter the table: they give a current/target pair. `pnpm` stays in the table as a versioned machine update; `hindsight-embed` stays in the table and reports machine presence in its detail. Range and presence rows are the Environment: DeepSeek Harness, Node.js, uv, nuphus-mcp, rtk, python, playwright, ffmpeg.

The table has a checkbox column, dependency name plus package/repository, used by, current, latest, and status; it groups by decision in the fixed order. The Environment is a two-column list when the panel is wide and one column below the breakpoint; each item is a disclosure button with the same detail fields and no checkbox. A container query on the tab body at 560 px moves used by and status into a second line under the name and keeps the two version columns at the right; the package/repository is available in the detail and as the row title.

Alternatives: one mixed table (presence/range rows would show a fake version or a dash); a card list (the current design, hard to scan); an always-visible prompt sheet (costs about 150 px and is less compact).

### D3. Stable-first latest with a marked prerelease fallback

`newestFrom` becomes stable-first: the highest release without prerelease identifiers, otherwise the highest release with `latestPrerelease: true`. The chosen value supplies the latest, the update/decision comparison, and the wire flag. `newestAdmissible` stays as it is: the update target remains the highest release satisfying the declared range (or the pinned major series), with the existing prerelease boundary and the `includePrerelease` row behavior. A row that publishes only prereleases keeps working through the fallback.

The page shows the latest stable in the Latest cell, adds a `Pre` marker when the flag is true, and states the fallback in the detail. The table cannot show a stable latest while offering a prerelease update because the same chosen value drives both.

Alternatives: display-only stable filtering (would contradict the update state); filtering prereleases out entirely (breaks the fork whose upstream publishes only prereleases and removes the `includePrerelease` semantics). Tests cover the stable/only-prerelease/both cases, the fork, the commit tags, and the `includePrerelease` row.

### D4. Authored `usedBy`

`usedBy` is a required non-empty string on every inventory row; `readInventory` validates it; the embedded inventory and the wire carry it; the table, the Environment, the detail, and the prompt display it. It is display metadata: the owning document remains the pin authority, and `validate:repo` still derives the required upstreams and checks the pin agreement without using `usedBy`.

Alternatives: derive the consumer from the owning document (wrong for docs-owned prerequisites such as uv, python, playwright, ffmpeg, and rtk); infer it from package imports (brittle and blind to vendored assets and runtime commands). The authored label is one short line per row and can be maintained with the risk note.

### D5. Direct explore prompt, no modal

`plan.ts` exposes `explorePrompt(rows, selection)`; the primary calls `handoff.begin()` and `handoff.write(prompt, token)` immediately. The prompt is one string with the `/openspec-explore` command line, one line per selected update in snapshot order (`current -> target`, `(latest X)` when different, `used by X`, short commits), and the fixed discuss-first instruction. The handoff's existing append behavior preserves the composer text and reference chips. The footer preview shows the same string; Copy writes it to the clipboard or selects it with a stated next action. The decision row's assessment uses the same direct handoff.

The plan preview, the `Modal`, the confirmation state, the `updatePlan`, and the `PlanLine` type are removed. The row detail keeps the refresh command, the follow-up steps, the risk, and the release link; the plan no longer assembles them.

Alternatives: keep the confirmation modal (the owner asked for the OpenSpec Explore/Propose analogy); keep the command plan and add a prompt (two handoffs for one action); a new composer API (the existing handoff already appends safely).

### D6. Registration, package, and locale changes

`package.json` drops the settings-general client injection and uses the commands client injection like the other rightbar tabs; the primitives stay external. The package description and `locale/en.json` describe a right-sidebar tab. New locale keys cover the guide, table headers, `Pre` marker, groups, Environment, prompt preview/copy, and states; the old plan/confirmation/select-all keys are removed. `apply` keeps the optional request seam for tests and remains inert when the slots, locale, or rightbar services are absent; the check still starts.

### D7. States, accessibility, and responsive rules

The tab is a full-height flex column: header, scrollable table plus Environment, optional prompt preview, sticky footer. The table header is sticky; the group rows are static. Every checkbox has a row-specific label; the header select-all exposes checked/mixed; the row and Environment disclosures use `aria-expanded`/`aria-controls`; the status is a word plus a dot; the footer messages are `role="status"`; the prompt preview is a disclosure with a Copy action. The loading, rechecking, partial, degraded, error, empty, no-selection, no-session, copied, and inserted states state the next action. The footer never hides the reason when the primary is disabled.

### D8. Test and documentation strategy

Host tests cover the stable-first selection, the fallback, the update/decision states, the fork and commit variants, the `includePrerelease` row, the over-long value, and the `usedBy` validation/generation. Client tests cover the rightbar registration and guide, the settings absence, the table rows and groups, the default selection, the header mixed state, the Environment, the prompt text, the direct handoff, the copy fallback, the states, and the aria attributes. Scripts cover the inventory and generated setup. Docs update `docs/plugins.md`, `docs/install.md`, `docs/contributing.md`, `docs/workflows.md`, and `README.md` if it names the Settings page. The full release gate is `pnpm check`; the change's own gate is `pnpm exec vitest run packages/plugin-dependencies`, `pnpm gen:check`, `pnpm validate:repo`, `pnpm build`, and `openspec validate redesign-dependencies-panel --strict`.

### D9. Tracked mockup as the visual contract

The owner-approved mockup is copied into `mockups/dependencies-redesign.html`; `mockups/README.md` records the contract (right-panel placement, variant B) and the deliberate differences; the delta spec's Visual contract cites it and adds the Mockup match scenario; the tasks include side-by-side verification at 430, 500, and 700 px and in both themes. The sample data, the review page chrome, and the A/C variants are not the contract.

Alternatives: rely on the prose Visual contract (the gap this change fixes); link only the gitignored `.dsh` mockup (not reviewable after a clone); copy the whole review page as the product (it is not an implementation). The cost is a duplicated HTML asset in the change; the benefit is a reviewable reference that survives the archive and a checklist the implementation can be held to.

### D10. Change-intake mockup capture

The intake records the owner-approved mockup in the interface draft as `mockup: <path>` or `mockup: none`; the spec step copies it into `openspec/changes/<name>/mockups/`, writes the README checklist, cites it in the proposal, design, delta spec, and tasks, and runs `pnpm design:mockups:check <name>`. The check passes when no mockup is recorded and refuses a recorded mockup without the copy, checklist, citations, or visual verification task. The definition keeps its seven steps and its owned spec-review step.

Alternatives: rely on the agent's prompt only (the current gap); require a mockup on every change (breaks changes without one); put the copy into the spec review (the reviewer cannot create the copy). The check is a small conditional script; it adds one command to the intake evidence and one test surface.

## Risks / Trade-offs

- **Narrow right panel** -> the container query and the two-line row; test 430, 500, and 700 px; keep the status in words.
- **Session-scoped page; the settings count is lost** -> the tab header shows the count and check time; the check still starts at registration; an ambient count is a later change.
- **Stable-latest behavior changes an update state** -> a newer prerelease no longer creates an update/decision while a stable exists; the fallback keeps only-prerelease upstreams; tests pin both.
- **`usedBy` drift** -> required non-empty validation; the docs list the field; the pin agreement remains the authority.
- **Rightbar services absent in another host** -> the plugin registers no tab, keeps the check, and states that the tab is unavailable in that host; the service probe mirrors the Worktrees/OpenSpec pattern.
- **Generated tree drift** -> `pnpm gen`, `pnpm build`, `pnpm gen:check`, `pnpm validate:repo` in the same commit.
- **The prompt is not an executable plan** -> the prompt asks to discuss first; the owner chose this; the Copy fallback and the row detail keep the facts available.
- **The rightbar tab unmounts on close, losing the selection** -> the default is all updates, so reopening is safe; the check and its result are not repeated.
- **The tracked mockup drifts from the implementation** -> the mockup is the review reference; the visual verification task, the Mockup match scenario, and the recorded differences make drift a defect.
- **The intake check is bypassed by an omitted `mockup:` line** -> the interface prompt requires the line; the spec review reads the mockup and README; the check enforces the record when present.
- **The new script adds a maintenance surface** -> a small conditional check with focused tests; changes without mockups are unaffected.

## Migration Plan

1. Land the contract layer first: the `usedBy` inventory field and values, the `latestPrerelease` check/wire field, the fixtures, and the pure prompt helper. Commit the change directory and the shared contracts before any lane starts.
2. Land the Host stable-first check and the rightbar registration with the settings removal; rebuild the embedded inventory and the client bundle.
3. Land the table, Environment, prompt preview, and footer; update the tests and the docs.
4. Run the narrow, full gate and generation checks; run the change's acceptance in the Web dev host with the right panel at 430 and 700 px.
5. Rollback is a version downgrade to the last release carrying the Settings page; the change writes no persisted data, so there is no data migration.

## Envelope

The change claims the Dependencies tab in the Web and desktop shells that provide the right-sidebar tab services and the existing list route, at right-panel widths from roughly 430 to 700 px, with one live session for the handoff. It also claims the change-intake check for a recorded owner-approved mockup. It does not claim a new theme, a new Host source, a change to the request budgets, a cross-session tab, an ambient count, an auto-update, a notification, automatic visual-diff tooling, or any implementation during the planning phase. The check remains bounded by four requests in flight, ten seconds per request, and twenty seconds total; a failed later check keeps the previous snapshot.

Severity contract for the change's reviews: the happy path is an update row selected by default, a `/openspec-explore` prompt appended to the composer, and no installed state changed. The acceptance scenario is the right-panel tab at 430 px showing the four facts, opening the Environment, and copying or appending the prompt. The change does not claim upgrade of an installed profile, cross-session persistence of the selection, a guarantee that the explorer prompt succeeds, or a migration of persisted data. A P0 blocks only with a reproduction of lost/corrupted persisted state, a gate or security bypass, a stop contradiction, or a main-path crash; other findings are P1/P2.

## Open Questions

None that change the specs, the approach, or the task breakdown. A later change may add an ambient update count outside the tab if the owner wants one.
