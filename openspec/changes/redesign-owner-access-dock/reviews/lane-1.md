# Lane 1 Review — redesign-owner-access-dock

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Session**: `/root` (round 1 and round 2; no UUID exposed)
- **Reviewed Commit**: 507642662f552290a5ff255887fefaf0f2874f56
- **Verdict**: PASS
- **Findings**: none (round 1 PASS with one optional cosmetic note; round 2 confirmed it closed)
- **Preferred reviewer**: Codex; **actual reviewer**: Codex; no fallback

## Review history and closure

| Round | Reviewed commit | Verdict | Findings and closure |
| --- | --- | --- | --- |
| 1 | `94bafe33033a9556d3e72a9d85af48a3fd73eb1b` | PASS | No must-fix findings. Optional: plain-text fallback for a local spawned session without navigation rendered a trailing `·` because `nodeLabel` was undefined (`src/client/index.tsx`). Closed in `507642662f552290a5ff255887fefaf0f2874f56`: local fallback renders only `entry.label`; entries with a node label keep `label · nodeLabel`; rebuilt `lib/client.js` and setup copy updated; rebuild/gen/narrow tests rerun by author (59 tests passed). |
| 2 | `507642662f552290a5ff255887fefaf0f2874f56` | PASS | Fresh Codex reviewer verified the only source change is the fallback separator fix; both `lib/client.js` copies are byte-identical (Git blob `609f6f4fd1e8ec1c5995f3899c11c3ad034e7967`); compiled fallback matches source; no other source/test/README/tasks changes. Previous PASS remains valid for all other code. Lane 1 ready for tasks 2.1+. |

Post-lane type-only repair `4fa920181989e619226784b46de0d5ae4cb28137`: `src/client/index.tsx`
drops the React `KeyboardEvent` type import so the document listener uses the DOM
`KeyboardEvent` (fixing `tsconfig.check`), and `test/client/client.test.ts` widens the test
`PollerState.grant` type with `spawnedSessions`. Runtime output is unchanged: rebuilding produced
the identical `lib/client.js` SHA-256 `7525809588C6DAFA209FCD70BA1C0485D62C11782292EF62B3527076A93BFC76`
before and after the repair, so both lane round-2 reviewed bundles remain byte-identical.

## Scope verified

- Task 1.1: approved variant C implemented in `packages/plugin-session-tools/src/client/index.tsx`: full-width composer-dock geometry via `--dsh-composer-side-clearance` / four `--dsh-composer-dock-inset` / `--dsh-composer-card-max-width`, elevated menu surface with `::before`, compact header with dot/title/remaining/usage/Details-Collapse toggle and chevron (`aria-expanded`, `aria-controls`, disabled while revoking), inline body with target/expires/used/limits grid (two columns desktop, single column ≤720px), spawned-session entries (local buttons through optional `ctx.get('uiWorkspace').openSession`, plain-text when navigation is unavailable, untitled fallback with last four id characters, remote children non-clickable with node label, section hidden when empty), descendant note, Revoke inside the panel; error alert + Retry outside the collapsible body; auto-expand only on new poll/revoke failure or revocation start; collapse allowed during stale/revoke-error; Escape collapses and returns focus to toggle unless revoking; old chip/popover/close markup and CSS removed.
- Helpers are used by the component and covered by tests: `ownerAccessSessionEntries`, `shouldAutoExpandOwnerAccess`, `shouldCloseOwnerAccessOnEscape`; `parseOwnerAccessGrant` validates `spawnedSessions` and defaults absent field to `[]`; `apply` injects navigation only when `uiWorkspace.openSession` exists and resolves titles from `ctx.get('sessions')`.
- Host: `OwnerAccessView.spawnedSessions` from direct `authority.lineageChildren(grant.sessionId)` filtered to `campaign === 'owner-consent'`, projecting only `sessionId`, `nodeId`, `workspaceId`, `createdAt`; route keeps existing path/auth/method; tests exclude legacy automation-campaign child, grandchild, other session's child, and cover remote node child.
- Task 1.2: built `lib/client.js`, `lib/owner-consent.js`, `lib/types.d.ts` match sources; setup-vendored copies match (verified byte-identical by reviewer); README updated; `pnpm gen:check` 998 match, `validate:repo` 2461 files no problems, `openspec validate redesign-owner-access-dock` valid.
- `git diff --check` passed; poller, grant mutations, slot id/order unchanged.

Author checks on the final commit: `DSH_SKIP_UPDATE=1 node scripts/build.ts` exit 0 (27 packages, 12 client bundles); `DSH_SKIP_UPDATE=1 pnpm gen` exit 0; `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-session-tools/test/client/client.test.ts packages/plugin-session-tools/test/host/owner-access.test.ts packages/plugin-session-tools/test/host/owner-consent.test.ts --retry=0` exit 0, 3 files / 59 tests passed. Reviewers inspected statically and did not run build/tests/network or edit files.
