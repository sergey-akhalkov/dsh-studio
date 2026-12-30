# Lane 3 checks

Scope: tasks 3.1–3.3 only (prompt assets, settings Client, locale, Client/asset tests).
Task 3.4 (real DSH Host screenshots/GIF) is owned by the lead after integration.

## Commands and results

Node 24 runtime in PATH (`...\node\bin`).

- `pnpm exec vitest run packages/plugin-dependencies/test/client packages/plugin-dependencies/test/assets`
  - 5 test files, 42 tests passed (13 asset policy, 6 settings/ops, 5 registration, 4 status, 14 page render/interaction).
- `pnpm exec biome check --write packages/plugin-dependencies/src/client packages/plugin-dependencies/locale packages/plugin-dependencies/test/client packages/plugin-dependencies/test/assets`
  - Checked 11 files, no fixes needed.
- `pnpm exec tsc -p tsconfig.check.json --noEmit --incremental false`
  - No errors in owned paths (`src/client/**`, `test/client/**`, `test/assets/**`).
  - Remaining errors are only in non-owned legacy tests that still import removed Client modules (`test/acceptance.test.ts` → `src/client/plan.ts`; `test/host/check.test.ts` and `test/host/routes.test.ts` → `src/client/wire.ts`); lanes 2/4 own their removal/replacement.

## Implemented files

- `packages/plugin-dependencies/assets/bootstrap.md`: private marker + only the `dependencies_admit` instruction.
- `packages/plugin-dependencies/assets/maintenance.md`: full maintenance policy (checkout/auto-checkout, discovery/native commands, stable-major/DSH-RC version rules, real PRs with adaptation/checks, Renovate/Dependabot reuse, replacement `dependencies` issues, open/closed PR handling, stable publication keys/intent/search/reconcile, no merge/release/GitHub setup, existing local forge access, `dependencies_finish`).
- `packages/plugin-dependencies/assets/escalation.md`: `dsh-studio` `bug` issue policy with incident key/cause/evidence, search/reconcile, best-effort dedupe, never rerunning missed maintenance.
- `packages/plugin-dependencies/src/client/{index.tsx,page.tsx,settings.ts,status.ts}`: new native `plugins.row.config` settings surface for both row keys; locale `dsh-studio-dependencies-settings` en+ru; `GET api/plugins/dsh-studio-dependencies/status` client and strict decoder; approved prototype layout/palette; all required states.
- `packages/plugin-dependencies/locale/{en.json,ru.json}`: updated meta description for maintenance capability.
- `packages/plugin-dependencies/test/{assets,client}/**`: new suites.
- Removed obsolete Client modules/tests: `handoff.ts`, `plan.ts`, `store.ts`, `wire.ts`, old `page.tsx` content, and old `test/client/{handoff,page,plan,registration,store,wire}.test.ts` (registration replaced with new suite).

## Deviations / notes

- The placement payload has no leader name, so the cluster banner shows “Кластер” / “Cluster” without the prototype's illustrative `PC-B` leader label; the approved leader-only + Remote agents filtering copy is kept.
- Standalone confirmation writes only `[{ op: 'set', path: ['standaloneConfirmedFor'], value: confirmationId }]` with the current revision; after a successful save or confirmation the status route is refetched so `nextRunAt` and placement state refresh.
- `repositories` is persisted explicitly on the first save (even when only frequency changes), so a later new Workspace is not enabled silently.
- Escalations card is shown when any non-dismissed escalation exists, with pending/blocked/published status and the issue URL when present; no separate maintenance run is required.
- `assets/maintenance.md` intentionally contains the policy phrase “setup-only inventory” as a prohibition; it is not the removed dashboard/inventory surface.

## Follow-up after real DSH Host inspection

- Removed the duplicate page-mode `<header>` hero (`icon` + `h1` title + lead) from `DependenciesSettingsPage` and its CSS; page content now starts with the placement banner/cards as in other plugins. `title`/`lead` copy keys remain available only for summary-style presentation if needed.
- Shortened `locale/en.json` and `locale/ru.json` meta descriptions to one phrase each (the package description is fixed in the serial tail).
- Added client tests asserting no `<h1>`/`<header>`/hero classes/lead text in page, loading, and error states while the placement banner, repository/frequency cards, note, and locale meta remain present.
