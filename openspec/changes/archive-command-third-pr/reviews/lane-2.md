# Lane Review — Lane 2 (draft-only panel, route removal, external refresh)

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Preferred reviewer**: Codex (`subagent_codex`); **actual reviewer**: Codex (`subagent_codex`); no fallback
- **Session**: fresh subagent sessions per round (no UUID exposed)
- **Scope**: tasks 2.1–2.2 against proposal, design, delta specs, approved prototype and current code
- **Final verdict**: PASS at `3395b0ab98dd5d82dba6f3a05eb1adf45aa0a5e6`
- **Redaction**: reviewed inputs contained source, tests, planning artifacts and prototypes only; no credentials, tokens, keys or secret values were present

## Round history

| Round | Reviewed commit | Verdict | Findings and closure |
| --- | --- | --- | --- |
| 1 | `54dbc06ec` | FINDINGS | 1) A newer workspace version did not refresh already-loaded sibling views; the preloaded Archive and open capability history stayed stale, and the test masked this by manually calling `invalidateWorkspaceReads`/`notifyAdmissionChanged`. Closed in `7581e6296` and subsequent commits: version advance now invalidates workspace snapshots and notifies mounted views, and tests trigger real Refresh/row paths. |
| 2 | `7581e6296` | FINDINGS | 1) Version invalidation called `reload(true)`, which on the real Host (`forcedReadReconciles`) advances the version again and can loop. 2) `requestActiveRow` was excluded from notification, so a row check finding `row:null` did not refresh neighboring views. 3) Skipping invalidation during a partial read could mix an old header with newer parts/rest. Closed in `113217948`: version notices reload with join semantics (`false`), row reads announce version advances with an origin only the originating changes list ignores, and compound reads reload the header when a part/rest is newer. |
| 3 | `113217948` | FINDINGS | 1) Row-removal announced a new version while Host row routing kept stale `producers`/`capabilities` caches under that version. 2) The originating RootBody kept the old Specs total when membership changed and capabilities were not opened. Closed in `cb3dfb658`: the Host row handler invalidates the kept dependencies when a row disappears, and the client marks Specs pending and drops the old capabilities total on row removal. |
| 4 | `cb3dfb658` | FINDINGS | Repeated absence confirmations invalidated fresh dependencies again when `reviewGate` enabled the `bypassCache`/`readStable` path. Closed in `3395b0ab9`: `WorkspaceReads` tracks values carried across an invalidation (`kept`) and clears the marker on a successful read; row removal only invalidates kept dependencies. Added a Host regression with a real `ReviewGate`, warmed Specs, duplicate observation and ordinary join, asserting stable version 2 and unchanged CLI counts. |
| 5 | `3395b0ab9` | PASS | No must-fix findings. Optional: parameterize the Host regression over `ReviewGate` and no-gate variants (not required for closure). |

## Final verification (lead)

- `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-openspec/test/panel.test.ts packages/plugin-openspec/test/life-line.test.ts packages/plugin-openspec/test/change-detail.test.ts packages/plugin-openspec/test/change-list.test.ts` — 453 passed.
- `pnpm exec tsc -p tsconfig.check.json` — clean.
- `packages/plugin-openspec/locale` contains only `en.json`; no `ru.json` exists to update. `en.json` description updated for Archive skill/composer drafts and read-only panel.
- Draft-only panel, neutral Done-Done copy (including historical two-PR schema-1 record), route/CLI removal, external join/version tests and stale-cache fixes are committed in lane 2.

Reviewer checks were read-only and static; the lead ran tests and typecheck. Full typecheck/build/gate and rendered evidence run in the final serial group.
