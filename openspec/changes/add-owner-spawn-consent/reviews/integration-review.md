# Integration Review — `add-owner-spawn-consent`

Integration review verdict (task 3.5): **PASS** — fresh independent read-only Codex review of the final tree `a7b29295f323a0173c43ec720ceefa5d740c3edc` returned PASS with no must-fix findings. The full gate (task 3.4), GIF pass (task 3.6), and PR handoff (task 3.7) are recorded below.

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
- Re-captured on the rc2 build at `b07e5e437` (Client source/bundle unchanged through final tree `950c9a36f`) with the isolated throwaway dev host on DSH `0.4.0-rc.2` (temporary CLI under workspace `.tmp`) and the built local plugin package; live profile untouched. Feature Client source is unchanged since `518fb698d`, where the popover-reset fix was reviewed. Required scenarios covered: pending approval card, rejected, fresh prompt after rejection, allowed chip, details popover, polling failure + Retry, revoke failure + Retry, revoked, expiry, mobile 390, plus dark/light desktop. Preview/sign-in overlays were dismissed before capture so frames show only product surfaces. Capture assertions confirmed popover stays closed on new grants and the 390 px popover stays inside the viewport (`left=77,right=383`; no horizontal overflow).
- `reviews/conformance.md` maps every delta requirement/scenario, proposal goal/change, design decision, frozen contract, and approved prototype state/flow to implementation, tests, and evidence. Gap rows: none.
- One observed UI defect (details popover persisted across grant end) was fixed at `518fb698d` and re-captured; Lane 2 re-review PASS and no other visible defects were found.

## Base sync and final tree (task 3.7 prerequisite)

- Fetched `origin/main` and merged it before final gate/review so the PR targets the current base rather than a stale one. First merge `1cca42100` brought `release: v11.0.0-rc123` and DSH `0.4.0-rc.2` (`origin/main` `15975ef66`); `b07e5e437` brought `origin/main` `eb78eab4d` (TypeScript `7.1.2`, Ponytail `5.4.0`, Hindsight installer runtime `1.4.1`, refreshed git bundles, GitHub Actions updates); final merge `950c9a36f443355399803f3e60071d8a95c01d16` brought `origin/main` `4cabd98a2ac6a3b11fae3e40e6b69bf073842aab` (`release: v11.0.0-rc124`, stable dependency updates including Biome `2.6.12`, Vitest `5.1.2`, Vite `8.4.6`, semver `7.8.6`, Hindsight CLI and package version `11.0.0-rc124`; DSH runtime/packages stay `0.4.0-rc.2`, TypeScript `7.1.2`). The final two merges had no conflicts.
- The only conflict-bearing merge was the first: `packages/plugin-session-tools/package.json`, its generated setup vendor copy, and `pnpm-lock.yaml`; resolved by keeping the branch's client export/files/`dsh.client` and new devDependencies, updating version/engine/devDependency pins to the merged `11.0.0-rc123` / `>=0.4.0-rc.2` / `0.4.0-rc.2`, taking main's lockfile base, running `pnpm install --no-frozen-lockfile`, and regenerating generated outputs (`scripts/build.ts`, `pnpm gen`). `dsh.json`/`install.ps1` pin DSH `0.4.0-rc.2`. The final rc124 sync auto-merged manifests to `11.0.0-rc124` while preserving our client export, `>=0.4.0-rc.2` engine floor, `0.4.0-rc.2` devDependencies, lockfile entries, and vendor outputs.
- Feature source, tests, and README under `packages/plugin-session-tools` and `packages/plugin-remote-agents/test/host/root-session-owner-consent-integration.test.ts` are unchanged since the lane-reviewed commits (`d5d4165b6` Host, `518fb698d` Client), except the formatting-only repair below. The only manifest changes are merged version/engine/devDependency pin updates. Generated outputs and declarations were rebuilt with TypeScript 7.1.2 and DSH rc2.
- The first full-gate run exposed two Biome format errors in `packages/plugin-session-tools/src/host/index.ts` and `src/host/owner-access.ts` (formatting only). Commit `ca8a7dc5b89be1a7afe023c0e6e02bc9eabbe2c3` ran `biome check --write` on those files, rebuilt `lib/index.js`, and refreshed its setup vendor copy; no behavior or Client bundle changed. The full gate was rerun after this commit and passed.
- Verification on the final rc124 tree `950c9a36f`: `DSH_SKIP_UPDATE=1 pnpm install --frozen-lockfile` exit 0; `node scripts/build.ts` exit 0 (27 packages, 11 client bundles, DSH `0.4.0-rc.2`); `pnpm gen` exit 0 (933 files); `pnpm exec biome check . --diagnostic-level=error` exit 0. Earlier targeted owner-consent suite at `b07e5e437` passed 10 files / 120 tests; the full gate below supersedes it with the full suite on the final tree.

## Full gate (task 3.4)

Run on final code tree `950c9a36f443355399803f3e60071d8a95c01d16` with `DSH_SKIP_UPDATE=1`; DSH pin from `dsh.json`: runtime `0.4.0-rc.2`, `enginesDsh` `>=0.4.0-rc.2`; repository version `11.0.0-rc124`; TypeScript `7.1.2`. Each command ran against the merged tree:

| Command | Result | Observed output |
| --- | --- | --- |
| `pnpm check` | exit 0 | typecheck (tsc) passed; lint: 871 files checked, 0 errors; build: 27 packages, 11 client bundles on DSH `0.4.0-rc.2`; tests: 301 files passed / 1 skipped (302), 3864 tests passed / 5 skipped (3869). |
| `pnpm gen:check` | exit 0 | `gen:check: 933 generated files match (27 plugin(s), 1 library(ies))`. |
| `pnpm validate:repo` | exit 0 | `validate-repo: 2247 file(s) scanned, 27 plugin package(s), AGENTS.md 13275 bytes (budget 16000), no problems`. |
| `pnpm verify:changed` | exit 0 | static checks + changed-module Vitest: 301 files passed / 1 skipped, 3864 tests passed / 5 skipped. |
| `git diff --exit-code` | exit 0 | working tree clean after build/gen/checks; repeated after installer validation, still exit 0. |
| `pnpm validate:composition` | exit 0 | `validate-composition: setup bundle composes on DSH pnpm dlx @deepseek-ai/dsh@0.4.0-rc.2`. |
| `pnpm validate:installer` | exit 0 | `validate-installer: install.ps1 enables the setup on DSH 0.4.0-rc.2`; every installer check `ok`. The installed Desktop CLI on this machine is still `0.4.0-rc.1`, below the merged `>=0.4.0-rc.2` floor, so this run supplied a temporary DSH `0.4.0-rc.2` CLI through `DSH_CLI` (temporary CLI under workspace `.tmp`; no repository or live-profile files changed by the override). |

## Independent integration review (task 3.5)

Round 1 (`integration-owner-consent`, fresh read-only Codex, commit `a648f5a29768e25e1451124ca206a4dc4b3f91a0`) returned **FINDINGS** with two P2 documentation issues and no product code or security blockers:

- Unsupported conformance/evidence claims: the pending-approval descriptions claimed a composer remained visible below the card (the card replaces the composer input surface), matrix rows attributed subagent and concurrent-pending checks to the paired integration test instead of their Host unit tests, and the corrupt-provenance row needed the writable-provenance qualification for new spawns while existing active grants remain stored.
- `design.md` reconciliation: request abort wording vs response invalidation and stopped timers, projected-question reconnect wording vs pending Gateway remote-event delivery, and rc1 vs rc2 dependency pins.
- Optional note (deferred, not required): explicit focus restoration after closing the details popover would improve accessibility.

The documentation findings were repaired in `708b33d3bec4c21948220e886f3f42fb95c23d81` (docs-only; no code change), with `reviews/conformance.md`, `reviews/ui/README.md`, and `design.md` corrected.

Round 2 (`integration-owner-consent-final`: fresh independent Codex CLI `0.164.0` session `01a2c77e-c1c7-7c03-bd3e-0a2ffd01c9b6`, model `gpt-6.1-terra`, inspecting a disposable read-only snapshot of commit `a7b29295f323a0173c43ec720ceefa5d740c3edc`; snapshot and main worktree both remained clean, no files edited) returned **PASS**:

- Both round-1 documentation findings are closed: pending-card descriptions now match the frames (approval card replaces the composer input surface while pending); subagent and concurrent-pending checks are attributed to their Host unit tests; corrupt-provenance row qualifies active grants vs new spawns; `design.md` now states stopped timers/response invalidation, pending Gateway remote-event delivery, and merged rc2 dependency pins.
- Integration/task records are honest for final code tree `950c9a36f`: full gate recorded (including 301 files / 3864 tests passed, 933 generated matches, 2247-file repo validation, composition and rc2 installer override), 3.4/3.6 checked, 3.5 pending until this record. The reviewer verified records by inspection and did not rerun the gate/installer/tests.
- Spot-checks found version `11.0.0-rc124`, engine `>=0.4.0-rc.2`, rc2 devDependency/lockfile pins and `dsh.json` runtime rc2 consistent; package and vendored `lib/client.js` hashes match; 18 PNGs and the GIF are present with matching GIF SHA-256; clean tree and `git diff --check`; no rc124 merge conflict with the change.
- Remaining must-fix findings: **none**. Optional notes: the reviewer lacked Pillow so did not independently count GIF frames (author's Pillow inspection recorded 5 frames / 9.6 s / SHA-256 match); earlier subagent-based re-review attempts were interrupted by harness restarts and the final verdict came from the fresh Codex CLI session above.

## GIF pass (task 3.6)

- Captured and inspected the sanitized journey GIF from the final rc2 frames; recorded at `openspec/changes/add-owner-spawn-consent/reviews/ui/owner-consent-journey.gif` and in `reviews/ui/README.md`.
- Properties: 1280×800, 5 frames, loop forever, 2200/1400/2200/2200/1600 ms, 245,960 bytes, SHA-256 `DB9CA6169A7D3D18DA3E932579E702A2877B082325A399EAD0CFC10B541D339D`. Sequence: pending warning card → active chip → details popover → revoke error with Retry → revoked (chip gone).
- Inspection of alignment, spacing, typography, copy, feedback, waits, and recovery found no defects and no secrets/unrelated data; the error/Retry state is readable and does not falsely claim revocation. No code changed after the rendered pass, and the Client bundle and DSH rc2 UI surfaces are unchanged through the final rc124 sync, so the rendered frames/GIF remain representative of the final tree; no repeat gate/review was triggered by the GIF.

## PR handoff (task 3.7)

- Final base sync: `origin/main` `4cabd98a2ac6a3b11fae3e40e6b69bf073842aab` is an ancestor of the branch head; verified with `git merge-base --is-ancestor origin/main HEAD` immediately before pushing.
- Branch `add-owner-spawn-consent` pushed to `origin`; PR [#114](https://github.com/sergey-akhalkov/dsh-studio/pull/114) opened against `main` with the change links, lane/integration review records, full-gate results, rendered UI frames and approved journey GIF, and deferred findings in the PR body.
- `gh pr view 114 --json mergeable,mergeStateStatus,state,autoMergeRequest` reported `state: OPEN`, `mergeable: MERGEABLE`, `autoMergeRequest: null` at handoff (no merge conflicts). The first query before the final docs push reported `mergeStateStatus: CLEAN`; after the final docs push it was `UNSTABLE` while the GitHub Actions `versions` check was still `IN_PROGRESS`. No merge, auto-merge, release, or deploy was performed.
