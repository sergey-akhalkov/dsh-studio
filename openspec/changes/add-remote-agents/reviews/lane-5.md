# Lane 5 Review — delivery, setup, generation and documentation

- Change: `add-remote-agents`
- Worktree: repository worktree `add-remote-agents`
- Branch: `add-remote-agents`
- Reviewed commit: `5851c2a42`
- Reviewer: `lane5-rereviewer` (fresh independent read-only Codex reviewer; the plan and lane author is `lead`). The first lane-5 reviewer returned blockers; because that backend cannot accept follow-up messages, this fresh reviewer checked the repair round.
- Scope: group 5 tasks 5.1–5.5 in `packages/setup/**`, `packages/mesh-core/**`, `scripts/**`, `remote-agents.md`, root/package READMEs, generated plugin output and setup vendor.

## Verdict

**PASS.** The group 5 implementation meets the delta specs and design, and the previous blockers are closed:

1. The installed restore CLI now canonicalizes both paths with `realpathSync`, so invocation through a package-manager link runs instead of exiting silently. `packages/mesh-core/test/state-store.test.ts` launches the built CLI through a directory link and passes; the old URL-only comparison fails on that path, so the regression test detects the defect.
2. `remote-agents.md` now states that every state-writing DSH process must stop before restore, that restore replaces the state file with the selected pre-compaction backup, and that changes committed after that backup are discarded rather than merged. The broken package link was corrected.
3. Absolute machine paths were removed from the tracked `reviews/lane-2.md`, `reviews/lane-3.md` and `reviews/spec-review.md` headers.
4. Current-tree evidence was supplied and independently checked for the clean commit: build and generation from source produce no diff; composition, installer, generated-file and repository validators pass; an isolated copy of the generated setup resolves mesh-core from both vendored plugins, imports the library, and restores a migrated state through a linked restore CLI.

## Reviewer checks and evidence

The reviewer independently ran or inspected:

- `node scripts/generate.ts --check` — 888 generated files match (26 plugins, 1 library).
- `node scripts/validate-repo.ts` — 2068 files scanned, 26 plugin packages, no problems.
- Linked CLI invocation (`packages/plugin-telegram/node_modules/@dsh-studio/mesh-core/lib/restore-cli.js`): `--help` exits 0 with usage; missing arguments exit 1 with the required-state-path error. The old URL comparison returns false for this linked path.
- Vendored CLI and `scripts/restore-mesh-state.ts --help` both work.
- Both vendored plugins resolve and import `@dsh-studio/mesh-core` from the setup vendor; all package versions are `11.0.0-rc77`; only one canonical mesh-core copy is vendored; mesh-core has no setup row or bundle selection; the remote-agents row is disabled by default; `bin`, exports and `files` declarations are present.
- Documentation, relative Markdown links, and changed OpenSpec/review Markdown were checked: no absolute machine paths or missing link targets; the rollback warning is accurate.
- Final `git status --porcelain`, `git diff --exit-code` and staged diff were clean.

Lead-run evidence on the same clean commit, accepted by the independent reviewer:

- `node scripts/build.ts` and `node scripts/generate.ts` followed by `git diff --exit-code` — exit 0, no output drift.
- `node scripts/validate-composition.ts` — setup bundle composes on DSH `0.4.0-rc.1`, exit 0.
- `node scripts/validate-installer.ts` — installer enables the setup on DSH `0.4.0-rc.1`, exit 0.
- Isolated temporary copy of the generated setup: module resolution from both plugins, library import, linked restore CLI `--help`, migration backup creation, and state restore all succeeded (`verify_exit=0`).
- Full repository Vitest on the parent commit before the docs/restore repair: 3570 passed, 5 skipped, 268 files reported (267 passed, 1 skipped). The repair's focused suites (`state-store`, `restore-mesh-state`, `standalone-mesh-core`) passed 33 tests afterward.

## Task results

- 5.1–5.5: implementation, generation, vendoring, restore tooling, docs and validator evidence are present and consistent with the reviewed commit.
- 5.6: **PASS**, no remaining blockers.

## Post-adapter recheck at rc107

- Reviewer `lane5-recheck` rechecked group 5 at `0f92a84a0` (`v11.0.0-rc107`):
  generated artifacts (`893` files match) and repository validation (`2132` files,
  no problems) pass; all manifests share `11.0.0-rc107`; setup remains a pure
  meta-bundle with the remote-agents row disabled by default and single shared
  vendored mesh-core; no untracked or missing tracked artifacts were found.
- One documentation blocker was found: `remote-agents.md` still claimed PC-group
  presentation order and cross-boundary anchors were not persisted, contradicting
  the vendored Workspaces adapter. The lead updated both passages; fresh
  read-only check `lane5-doc-check` returned **PASS** on the corrected wording
  (persisted anchors with fallback, no Host workspace reorder, no workspace
  movement between PCs, remote session reorder to owning Host).
- 5.6 remains **PASS** for the lane 5 delivery boundary at this tree.
