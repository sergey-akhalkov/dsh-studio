# Proposal

## Why

Opening five active changes currently waits for work on 154 archived changes, and clicking an active row can repeat an archive-inclusive CLI read that took 7.66–8.01 seconds on the measured workspace. A second session and a panel responding to a file save both have enough information to avoid much of that work.

## What Changes

- Show active Changes rows as soon as the active CLI list and their row facts are ready. Fill in Specs and Archive totals independently, using `…` for an unknown count and `0` for a confirmed empty family. Keep the three most recent archived changes in the empty Changes view.
- Share successful CLI and file reads across sessions after the Host confirms they belong to the same workspace. Reuse a current list when opening a detail. Show the requested artifact or accepted spec body before unrelated detail or history reads finish.
- Refresh the affected row and open artifact after a save. Let both views share one read of the new version, including the active CLI read that confirms task progress. Use native directory events, where available, to discover additions, renames and archive moves.
- Keep the last successful content visible during background verification and recoverable failures. Show the cause and Retry, preserve the filter and scroll position, and keep the displayed modification time with its file version. Clear content immediately when the session loses access or changes root.
- Preserve the active-only `/openspec-apply` picker and the authorized archive POST. A successful archive invalidates related data for every session of that workspace.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-panel` — Changes loading and totals, live row and artifact updates, recovery states, modification times, and snapshot reuse across confirmed sessions of one workspace.

## Impact

Paths below are relative to `packages/plugin-openspec/` unless otherwise indicated.

- `src/host/index.ts:261–274, 442, 445, 463–465, 485–524, 545–734` contains the `/api` route contracts, snapshot lifetime and keys, shared reads, and archive invalidation at line 703.
- `src/host/change-list.ts:97–98, 655–666, 790–821, 1012–1056` covers CLI family reads, archive producer discovery, file enrichment, and totals.
- `src/host/change-detail.ts:254–271, 365–371, 602–687, 690–728, 731–745` covers change membership, artifact and task inputs, capability rows, and the CLI purpose fallback.
- `src/client/index.tsx:588–634, 640–649, 652, 667–708, 724–756, 787–806, 808–874, 900–926, 937–944, 950–985, 1101–1107, 1220–1288` covers requests, snapshot paint, observation, refresh, and view lifetime. `src/client/panel.ts:380–430, 1314–1341, 1374–1437, 1444–1458` covers the corresponding panel states and rendering.
- Regression coverage includes `test/change-list.test.ts`, `test/change-detail.test.ts:1955–2062`, `test/panel.test.ts:2773, 2819–2932`, `test/apply-picker.test.ts`, and `test/archive-route.test.ts`. `test/budget.test.ts` covers the existing guidance-size budget. Panel latency needs separate end-to-end measurements.
- Update the OpenSpec panel section of `docs/plugins.md`. Use the shipped Host observation services and existing panel components and tokens.
