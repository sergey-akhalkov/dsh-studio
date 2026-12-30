# Lane 4 Review

- **Change**: `rework-hindsight-cluster-memory`
- **Lane**: 4 — installer, setup, migration, manual restore and documentation
- **Tasks covered**: 4.1–4.4
- **Reviewer/session**: `lane-4-reviewer-installer-5` (fresh read-only subagent, final round)
- **Reviewed commit**: `4adcc2e7e`
- **Base**: `c4e3b4306`
- **Verdict**: PASS

## Scope and evidence

The final fresh reviewer inspected tasks 4.1–4.4 in `tasks.md`, the complete Lane 4 diff and all
repair commits from the base to `4adcc2e7e`, the installer/migration/restore delta specs, proposal
and design sections, `install.ps1`, `migrate-hindsight.ps1`, `restore-hindsight.ps1`,
`packages/setup/defaults.yml` and generated setup artifacts, the plugin dependency inventory,
locales, README files, `scripts/test/**` changes, and the generated vendored copies. The reviewer
confirmed closure of every finding from the prior review rounds. HEAD later advanced to
`ef2012a8b` only for Lane 3 source and OpenSpec review records; no Lane 4 files changed after the
reviewed commit.

Independent checks reported by the reviewer after the final repair: 42 tests across the three Lane 4
test files passed under `pwsh 7`; `scripts/test/hindsight-migration.test.ts` passed 17/17 under
Windows PowerShell 5.1 with its native module path; `pnpm validate:installer` exited 0;
`pnpm gen:check` matched 957 generated files; `pnpm validate:repo` scanned 2343 files with no
problems.

## Findings and closure

The first fresh review returned four findings: migration could stop a new plugin runtime matched
only by process name; backup skipped configured non-standard `pg0` databases while still claiming a
verified manifest and allowing a stop; restore did not verify operations/history counts; and
`operation-history.json` validation accepted malformed entry structures. Those were repaired in
`9e6421994`.

A second review returned five findings: new runtime with a custom `dataDir`/`hindsightPort`
reusing the legacy port could pass identity checks; an explicitly configured `data_dir` that was
missing or empty did not block a stop when another instance directory was non-empty; migration
failure diagnostics could leak a password from an unsupported database URL; the operations check
incorrectly expected pending legacy operations to be imported; and inert-history validation was
case-insensitive compared with the TypeScript parser. Those were repaired in `2517084ab`.

A third review returned two partial-closure findings: a shared launcher `bin` directory was trusted
as a legacy root, letting a sibling new runtime pass ownership; and drive-relative/root-relative
Windows paths passed the absolute `data_dir` check. Those were repaired in `55483a4ff`.

A fourth review returned two remaining findings: an arbitrary command-line argument mentioning a
legacy directory was still accepted as positive runtime ownership, and valid UNC paths using
forward slashes (`//server/share/db`) were rejected. Those were repaired in `5883e1817` (merged at
`4adcc2e7e`). The final reviewer confirmed that positive ownership now depends only on the
resolved executable path under a specific legacy installation, command-line arguments are used only
to exclude new runtime roots, reparse/junction/symlink targets are resolved or rejected safely before
stopping, UNC forward-slash paths are accepted while malformed/relative forms are refused, and all
earlier findings remain closed. No blocking findings remained.

## Coverage confirmation

- **4.1**: the Hindsight provisioning phase, Hindsight-only mode, related installer
  options/prompts and logon-task creation are removed from `install.ps1`; `setup-hindsight.ps1` is
  retired; fresh, rerun and dry-run paths perform no Hindsight work, no `uv` call, no key prompt and
  no logon-task creation; installer help and docs are updated; DSH profile/setup installation still
  succeeds and `validate:installer` passes — met.
- **4.2**: `migrate-hindsight.ps1` non-destructively backs up legacy Hindsight data, configuration,
  export files and isolated `pg0` databases (including explicitly configured `data_dir` and
  non-standard `pg0` names), verifies a SHA-256 manifest, stops a confirmed legacy daemon and
  removes a confirmed legacy logon task only after a verified backup, rejects incomplete or
  unverifiable legacy state before backup/stop, leaks no URL credentials into diagnostics, and
  performs no automatic bank merge; migration is documented — met.
- **4.3**: `packages/setup/defaults.yml`, generated setup artifacts, plugin dependency inventory,
  locales and Hindsight/Telegram docs reflect the new defaults (`autoStartRuntime`, gateway port
  43110, Hindsight port 43111), full backup scope, large-blob guard, Telegram upload limit,
  network-partition limitation, Telegram emergency ownership at every voter count, emergency file
  sharing and event/receipt recovery; generated artifacts match (`pnpm gen:check`) — met.
- **4.4**: `restore-hindsight.ps1` remains an operator fallback compatible with full generation
  transfer archives (`generation.json`, snapshot metadata/checksums, `operation-history.json`,
  banks, history and attachments) and legacy JSON trees; it validates metadata, checksums and inert
  operation-history structure with exact case-sensitive fields/statuses before contacting
  Hindsight, verifies total versus terminal operations and history counts, ignores `.git`/scratch
  metadata, supports private bare remotes, and updates its help text — met.

## Bounded simplification outcome

The final repair removed the shared-directory and command-line ownership shortcuts rather than
adding new mechanisms, normalizes UNC paths within the existing validation helper, and keeps the
existing backup/restore flow. The reviewer found no remaining duplicate or removable paths.

## Boundaries

This record covers implementation tasks 4.1–4.4 and the reviewed Lane 4 commit only. It is written
by the lead after the fresh reviewer returned PASS and does not review or mark its own task 4.5
checkbox.
