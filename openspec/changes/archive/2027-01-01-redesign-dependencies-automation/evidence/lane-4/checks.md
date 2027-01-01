# Lane 4 checks

Worktree `redesign-deps-lane-4`, branch `redesign-deps-lane-4`, base `6afcae0a9`. Node `v24.22.3`,
pnpm `11.28.5`; all commands run from the worktree root with the Node 24 `bin` directory prepended
to `PATH`.

## Task 4.1 — inventory generator/validator removal

Deleted:

- `scripts/lib/dependencies.ts`
- `scripts/test/dependencies.test.ts`

Updated:

- `scripts/generate.ts`: removed dependency-inventory import, `proposedRepo` helper, inventory
  module generation, and `checkDependencies` gate.
- `scripts/validate-repo.ts`: removed inventory import, `checkDependencyInventory`, and its call;
  engine, installer, provenance, manifest, composition, project-reference, and scan checks remain.
- `scripts/lib/dsh-update.ts`: removed `updateInventory` and its call.
- `scripts/test/dsh-update.test.ts`: removed the `dependencies.yml` fixture, expected changed-file
  entry, and inventory assertions.

## Task 4.2 — legacy files and documentation

Deleted:

- `packages/plugin-dependencies/dependencies.yml`
- `packages/plugin-dependencies/test/acceptance.test.ts`
- `packages/plugin-dependencies/test/version.test.ts`
- `packages/plugin-dependencies/test/fixtures/acceptance.json`

Documentation:

- Added `packages/plugin-dependencies/README.md`: local Workspace selection, weekly/every two
  weeks/monthly Monday 09:00 local-PC schedule, update PRs with adaptation, `dependencies`-labeled
  replacement issues, version policy, standalone versus leader-only `automationPlacement`
  placement, admission/journal, missed-run escalation, local forge independence, and removed
  legacy dashboard.
- Updated the `@dsh-studio/plugin-dependencies` row of `README.md` to describe the new capability
  and the removed inventory dashboard.

## Commands and results

1. `pnpm exec vitest run scripts/test/dsh-update.test.ts scripts/test/generate.test.ts scripts/test/openspec.test.ts`

   Result: **3 files passed, 48 tests passed**. `scripts/test/openspec.test.ts` spawns
   `scripts/validate-repo.ts` on a clean temporary copy of the repository and its
   "accepts the clean repository checkout" case passed, covering repository validation without the
   inventory check. There is no `scripts/test/validate-repo.test.ts`.

2. `pnpm exec vitest run scripts/test/dsh-releases.test.ts scripts/test/accept-retro-tool.test.ts scripts/test/affected-tests.test.ts`

   Result: **3 files passed, 14 tests passed**.

3. `pnpm exec tsc -p tsconfig.check.json --noEmit`

   Result: exit code 0 (no output).

4. `pnpm exec biome check --write README.md packages/plugin-dependencies/README.md`

   Result: 2 files checked, 1 file fixed; exits 0.

5. Reference check:

   ```sh
   rg -n "checkInventory|readInventory|dependencies\.yml|inventory\.generated" scripts packages/plugin-dependencies README.md --glob '!**/lib/**' --glob '!**/node_modules/**'
   ```

   - Owned paths: no remaining operational references to inventory scripts or generated modules.
     The only matches are explanatory removal mentions in `README.md` and
     `packages/plugin-dependencies/README.md`.
   - Remaining out-of-lane leftovers (not modified here; owned by lanes 2/5 and serial tail):
     - `packages/plugin-dependencies/package.json` still lists `dependencies.yml` in `files` and
       has the old dashboard description.
     - `packages/plugin-dependencies/src/host/{check.ts,inventory.ts,inventory.generated.ts,routes.ts,index.ts}`
       and `packages/plugin-dependencies/test/host/check-inventory.test.ts` still reference the old
       inventory/check state.
     - `biome.json` still ignores `packages/*/src/host/inventory.generated.ts`.
     - `packages/plugin-coordinator/test/package.test.ts:72-83` reads
       `packages/plugin-dependencies/dependencies.yml` at test time and will fail once the deleted
       file is absent; the owning lane or serial tail must update that test.
   - Historical OpenSpec archive files and unrelated release-note "inventory" wording were left
     untouched.

## Deferred to the serial tail

- `pnpm gen` / `pnpm gen:check` — generated outputs and shared manifests are still at the base
  revision; `packages/setup/node_modules/@dsh-studio/plugin-dependencies/dependencies.yml` and old
  `packages/plugin-dependencies/lib/**` are still present until the serial tail regenerates and
  rebuilds.
- `pnpm build`, full `pnpm validate:repo`, and the full/affected test gate on the final combined
  tree — intentionally not run in this lane.
- Cleanup of the out-of-lane references listed above (package `files`/description, Host/Client
  sources/tests, `biome.json`, and `packages/plugin-coordinator/test/package.test.ts`).
