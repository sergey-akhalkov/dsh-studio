# Integration Review — `add-owner-spawn-consent`

Integration review verdict (task 3.5): **pending** — fresh independent read-only Codex review of the final merged tree is required before this section is filled. The full gate (task 3.4), GIF pass (task 3.6), and PR handoff (task 3.7) are recorded below as they complete.

## Seam pass (task 3.1)

- Inspected the combined reviewed diff across `packages/plugin-session-tools/src/host/**`, `src/client/**`, Host/Client tests, the paired-Host integration test, `package.json`, `README.md`, and generated setup outputs (`9fbdf41f2..518fb698d`).
- `git diff --check` exited 0; a scan for debug leftovers (`debugger`, `console.log/debug`, `TODO`, `FIXME`) in the touched source/tests found none.
- No safe duplication/merge was found that would not change frozen contracts or approved behavior: `SessionToolsHost` stays grant-only, consent-only prevalidation stays a separate Host method, durable provenance is independent of memory grants, the owner-access routes stay on the shared Connection Fetch channel, and the Client poller is independently testable from the dock. No Host seam code changes were required.
- The rendered-evidence pass (task 3.3) found one real Client defect: `open` persisted across grant end, so details reopened without a click on a later grant. Fixed at `518fb698d8a2be503fa4fc4daffcd80ead720d78` inside the poller `onChange` callback (`if (state.grant === null) setOpen(false)`); fresh read-only Lane 2 re-review `lane2-owner-consent-r3` returned PASS at that commit (11/11 Client tests) and the rendered journey was re-captured with assertions. No other seam findings.

## Generated outputs (task 3.2)

Commands on the reviewed lane tree before the `origin/main` sync:

- `DSH_SKIP_UPDATE=1 node scripts/build.ts` → 27 workspace packages, 11 client bundles written, exit 0.
- `DSH_SKIP_UPDATE=1 pnpm gen` → wrote 933 files for 27 plugins, 1 library, 20 defaults, 904 vendored files, exit 0.
- `DSH_SKIP_UPDATE=1 pnpm gen:check` → 933 generated files match, exit 0.
- `DSH_SKIP_UPDATE=1 pnpm validate:repo` → 2247 files scanned, 27 plugin packages, AGENTS.md 13275 bytes, no problems, exit 0.
- Committed as `9053cdb1e617bf9e76941ab319d36c8d4c3c311e`. Vendored `packages/setup/node_modules/@dsh-studio/plugin-session-tools/lib/client.js` SHA-256 matches `packages/plugin-session-tools/lib/client.js`; vendored manifest includes `./client`, `lib/client.js`, pinned devDependencies, and `dsh.client`; owner-access/owner-consent declarations and JS are present; plugin-admin-indicator/observability compatibility declarations updated. Setup manifest version stayed `11.0.0-rc121` before the main sync; no unrelated version moved.

## Rendered evidence and conformance (task 3.3)

- Final frames are tracked under `reviews/ui/` with the scenario/viewport/theme table, observed defect/fix, and approved-prototype comparison in `reviews/ui/README.md`.
- Re-captured on the final merged tree `b07e5e437` with the isolated throwaway dev host on DSH `0.4.0-rc.2` (temporary CLI under workspace `.tmp`) and the built local plugin package; live profile untouched. Feature Client source is unchanged since `518fb698d`, where the popover-reset fix was reviewed. Required scenarios covered: pending approval card, rejected, fresh prompt after rejection, allowed chip, details popover, polling failure + Retry, revoke failure + Retry, revoked, expiry, mobile 390, plus dark/light desktop. Preview/sign-in overlays were dismissed before capture so frames show only product surfaces. Capture assertions confirmed popover stays closed on new grants and the 390 px popover stays inside the viewport (`left=77,right=383`; no horizontal overflow).
- `reviews/conformance.md` maps every delta requirement/scenario, proposal goal/change, design decision, frozen contract, and approved prototype state/flow to implementation, tests, and evidence. Gap rows: none.
- One observed UI defect (details popover persisted across grant end) was fixed at `518fb698d` and re-captured; Lane 2 re-review PASS and no other visible defects were found.

## Base sync and final tree (task 3.7 prerequisite)

- Fetched `origin/main` and merged it before final gate/review so the PR targets the current base rather than a stale one. First merge `1cca42100` brought `release: v11.0.0-rc123` and DSH `0.4.0-rc.2` (`origin/main` `15975ef66`); final merge `b07e5e437e10734240287c108e56e2f687fac388` brought the latest `origin/main` `eb78eab4d` (TypeScript `7.1.2`, Ponytail `5.4.0`, Hindsight installer runtime `1.4.1`, refreshed git bundles, GitHub Actions updates). Final merge had no conflicts.
- The only first-merge conflicts were `packages/plugin-session-tools/package.json`, its generated setup vendor copy, and `pnpm-lock.yaml`; resolved by keeping the branch's client export/files/`dsh.client` and new devDependencies, updating version/engine/devDependency pins to merged `11.0.0-rc123` / `>=0.4.0-rc.2` / `0.4.0-rc.2`, taking main's lockfile base, running `pnpm install --no-frozen-lockfile`, and regenerating generated outputs (`scripts/build.ts`, `pnpm gen`). `dsh.json`/`install.ps1` now pin DSH `0.4.0-rc.2`.
- Feature source, tests, and README under `packages/plugin-session-tools` and `packages/plugin-remote-agents/test/host/root-session-owner-consent-integration.test.ts` are unchanged since the lane-reviewed commits (`d5d4165b6` Host, `518fb698d` Client); the only manifest change is the merged version/engine/devDependency pin update. Generated outputs and declarations were rebuilt with TypeScript 7.1.2 and DSH rc2.
- Targeted verification on the final merged tree: `DSH_SKIP_UPDATE=1 pnpm install --no-frozen-lockfile` exit 0; `node scripts/build.ts` exit 0 (27 packages, 11 client bundles, DSH `0.4.0-rc.2`); `pnpm gen` exit 0 (933 files); `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-session-tools/test packages/plugin-remote-agents/test/host/root-session-owner-consent-integration.test.ts packages/plugin-remote-agents/test/host/root-session-tools-integration.test.ts --testTimeout=90000 --hookTimeout=30000 --retry=0` → 10 files / 120 tests passed; `pnpm typecheck` exit 0.

## Full gate (task 3.4)

Pending: syncing the latest `origin/main` first (task 3.7) and running the full gate on the merged pinned tree. This section will record exact commands and results.

## Independent integration review (task 3.5)

Pending fresh read-only Codex integration review after the full gate, rendered evidence, conformance matrix, and final merged tree. It will check the combined tree, security boundaries (write-ahead provenance and recovery, consent prevalidation, owner-only connection Fetch admission and owner-wide selection, no model bypass), approved-prototype comparison, and gate evidence. A PASS is recorded only after that review returns no must-fix findings.

## GIF pass (task 3.6)

Pending sanitized final-tree GIF capture and inspection; recorded here and in `reviews/ui/README.md` after the integration review.

## PR handoff (task 3.7)

Pending `origin/main` merge, push, PR creation, and mergeability verification. No merge, auto-merge, release, or deploy.
