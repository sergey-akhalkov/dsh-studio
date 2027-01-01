# Integration review record

- Change: `redesign-dependencies-automation`
- Branch: `redesign-dependencies-automation`
- Final code tree: `a244c1033` (later commits: gate/review records and sanitized approved prototype `ff7308ad5`)
- Final reviewed HEAD: `ff7308ad5`
- Reviewer: independent read-only Codex session `codex-integration-review-5`, none of whose authors wrote the plan or implementation. Earlier rounds: `codex-integration-review` at `6b9b40fba` (BLOCKED), `codex-integration-review-2` at `ed7850914` (BLOCKED), `codex-integration-review-3` at `65e51a9e3` (BLOCKED), `codex-integration-review-4` at `ddb69f976` (BLOCKED on prototype paths only).
- Redaction: requests contained only repository paths, commits, and planning text; no secrets, tokens, keys, or credentials.

## Verdict

PASS at `ff7308ad5` — blocking findings: none.

## Blocking findings and closure

1. **Transient repository unavailability deleted owned tasks.** Registry failures, Git probe failures, missing checkouts, and unresolved Workspace directories no longer prune bindings/tasks; `status()` reports registry errors instead of an empty repository list. Explicit deselection, removed Workspaces, and confirmed identity changes still delete the owned task, binding, and mark, including while placement is blocked. Closed in `9d30c311e`, `fb1c14f4c`, `2aaae51df`; regression tests cover transient registry/Git/Workspace failures, recovery without duplicate intent tasks, identity change under an explicit old selection, blocked-placement cleanup, and explicit intent deselection while Git is unavailable.
2. **Custom Remote agents `stateDir` allowed a false standalone mode.** Dependencies resolves the durable setup directory from the active `automationPlacement` service (`stateDir`), then an explicit `remoteAgentsStateDir`, then the `dsh-studio-remote-agents` Loader row configuration, then the default `<DSH_HOME>/remote-agents`; `reconcile`, `status`, and `admit` use that resolution. Closed in `9d30c311e`; tests cover custom `stateDir` through both the active service and a disabled Loader row.
3. **Legacy dashboard build artifacts remained in the package and setup vendor.** Removed `check`, `inventory`, `inventory.generated`, `presence`, `routes`, `sources`, and `version` outputs from `packages/plugin-dependencies/lib` and the vendored setup package; `generate.ts --check` passes and `host-cleanup.test.ts` guards the shipped `lib` directories. Closed in `9d30c311e`.
4. **Intent-only task was not paused under blocked placement when Git was unavailable.** Recognized deferred intent candidates are tracked and paused through `updateTask({ active: false })` in the blocked branch; they remain recoverable upon adoption without creating duplicates. Closed in `a244c1033` with regression test `pauses an intent-only task under blocked placement when Git is unavailable`; prior blocked-placement pruning and explicit-deselection fixes confirmed in `2aaae51df`.
5. **Approved prototype contained absolute machine paths.** `design/approved/index.html` now uses neutral fixture paths (`X:\repos\...`) and `design/approved/preview.png` was re-rendered from it (1280×914). Closed in `ff7308ad5`.

## Verified evidence

- Reviewer independently ran: `pnpm exec tsc -p tsconfig.check.json --noEmit` — exit 0; `pnpm exec vitest run packages/plugin-dependencies/test packages/mesh-core/test packages/plugin-remote-agents/test/host/automation-placement.test.ts packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts` — 28 files, 326 tests passed (including full-lifecycle placement); `node scripts/generate.ts --check` — 909 generated files match; `node scripts/validate-repo.ts` — 2176 files, no problems; `git diff --check` — clean; `git diff a244c1033..HEAD -- packages scripts` — empty.
- Lead's final sequential gate on code tree `a244c1033` (`evidence/final/gate.md`): tsc, biome, generate-check, validate-repo, validate-composition against published `0.4.0-rc.2`, full Vitest (`288 passed | 1 skipped` files, `3701 passed | 5 skipped` tests), `build.ts && git diff --exit-code`, and `DSH_VERSION=0.4.0-rc.1 validate-installer.ts` — all exit 0. Installer validation is limited local evidence on the declared rc1 runtime; an rc2 installer run is not claimed (composition passes on rc2).
- Conformance matrix reviewed: all delta requirements/scenarios, design D1–D7, migration/rollback (disable pauses owned tasks; bundle removal deletes them), full-lifecycle placement, UI evidence and GIF.
- UI evidence reviewed: 13 PNG states and 7 GIF frames; final evidence uses neutral fixture paths, matches the approved form, and contains no secrets or previous machine paths. Approved prototype HTML/preview reviewed after sanitization.
- `.github/**` unchanged; no GitHub App/workflow/CI/secret or repository-specific configuration added for Dependencies. No prohibited machine paths or secrets found in change text artifacts.

## Non-blocking limitations

- Unavailable checkout is still shown as an ordinary Git row rather than a distinct diagnostic state.
- `scripts/manual/**` retains stale synthetic fixture names outside the gate.
- Installer validation was run on pinned `DSH_VERSION=0.4.0-rc.1`; rc2 installer behavior is not verified locally.
- Live Desktop interaction and real service outages were not re-executed by the reviewer; regression tests and code inspection cover the behavior.
