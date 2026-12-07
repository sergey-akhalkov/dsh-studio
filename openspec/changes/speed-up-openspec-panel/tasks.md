# Tasks

## 1. Host snapshot — `packages/plugin-openspec/src/host/index.ts`

- [x] 1.1 Add `SNAPSHOT_TTL_MS` and `SNAPSHOT_MAX_ENTRIES` beside the route handlers, plus the store:
      key (workspace, view, item, archived), value, timestamp, and one in-flight promise per key.
- [x] 1.2 Serve a stored value inside the window, join an in-flight read, honor `fresh=1`, and store
      only a successful response.
- [x] 1.3 Bound the store per workspace: oldest entry out past the limit, entries expire by the
      window, a completed archive drops every entry of the workspace.
- [x] 1.4 Test the route decision in `packages/plugin-openspec/test/`: a warm read runs no second
      reader, `fresh=1` always reads, a concurrent read joins, the entry limit evicts, an archive
      clears the entries, and an active and an archived change with the same name keep their own
      bodies.

## 2. Parallel CLI calls — `packages/plugin-openspec/src/host/change-detail.ts`

- [x] 2.1 In `readWorkspaceChange`, keep the name validation, the family-list membership check, and
      the directory containment check before any named CLI call; then start `show --json --type
      change` and `status --change` together with the remaining reads.
- [x] 2.2 In `readWorkspaceCapability`, keep the inventory membership and the containment check before
      `show --json --type spec`, then start the remaining reads together.
- [x] 2.3 Extend the change-detail tests: an unreported name still answers 400 and runs no named CLI
      call; a failed `status` read still falls back to `tasks.md`; a failed `show` read still fails
      the request as today.

## 3. Client paint — `packages/plugin-openspec/src/client/panel.ts`, `src/client/index.tsx`

- [x] 3.1 Keep the last successful response per request identity without any freshness parameter
      (session, view, item, archived) and seed `useRead`; a seeded read renders ready rows with the
      refreshing flag. The loading line still shows when no snapshot exists for the view.
- [x] 3.2 Send `fresh=1` for the first observation reconcile, a later watched file change, the native
      refresh, the hidden-to-visible read, the post-archive read, the review-settled read, and
      Retry; the mount read and a segment return stay snapshot-allowed.
- [x] 3.3 Test in `packages/plugin-openspec/test/panel.test.ts`: a seeded paint renders before the
      read resolves, the first reconcile and a file change force a fresh read, a review settlement
      forces a fresh read, a forced read replaces the painted row, and a failed read replaces the
      paint with the error state.

## 4. Verification — sequential, after the three groups above

- [ ] 4.1 Measure the same four views on this workspace and record the change-tab result against the
      1.1 s budget.
- [ ] 4.2 Run `pnpm exec vitest run packages/plugin-openspec/test/` and the repository typecheck.
- [x] 4.3 Update the panel documentation if it describes the loading behaviour.
