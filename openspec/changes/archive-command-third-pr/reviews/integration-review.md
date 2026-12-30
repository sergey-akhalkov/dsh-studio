# Integration Review — archive-command-third-pr

- **Reviewer**: pending fresh independent read-only Codex integration review (task 3.6)
- **Final verdict**: pending

## 3.1 Seam pass

- **Scope**: combined implementation diff `origin/main..HEAD` after lane 1 (`da300d475`) and lane 2 (`3395b0ab9`) PASS.
- **Cleanup applied**:
  - Removed the remaining old rulebook UI fixture wording that described Propose/Apply as official-only and Archive as the only panel-initiated project write; the fixture now shows plugin-managed Propose/Apply, the literal Archive draft and the read-only panel note.
  - Renamed the unreachable panel-draft fallback label from `Panel Archive action` to `No panel draft`, with a small official-only workflow rendering test.
  - Confirmed no `requestArchive`, `ARCHIVE_PATH`, `ARCHIVE_ROUTE`, `archiveWorkspaceChange`, archive timeout exports, `onArchived` wiring or archive refusal/busy state remains in `packages/plugin-openspec/src`.
  - Confirmed only the three read routes (`CHANGES_ROUTE`, `CHANGE_DETAIL_ROUTE`, `SPECS_ROUTE`) are registered and the panel's only POST is the existing session review-overlay action, not a project write.
  - Active guidance, rulebook and tests contain no old records-only or manual-Archive rule; remaining mentions are negative assertions or historical statements that the archive PR replaces a records-only PR.
- **Checks**: `DSH_SKIP_UPDATE=1 pnpm exec vitest run budget skill-provider rulebook review-gate panel life-line change-detail change-list` — 8 files, 529 tests passed; `pnpm exec tsc -p tsconfig.check.json` — clean.

## 3.2 Regenerated and built outputs

- `DSH_SKIP_UPDATE=1 pnpm gen` — wrote 999 files for 27 plugins, 1 library, 20 defaults and 970 vendored files.
- `DSH_SKIP_UPDATE=1 pnpm build` — built 27 workspace packages against DSH 0.4.0-rc.2 and wrote 12 client bundles.
- `DSH_SKIP_UPDATE=1 pnpm gen` after build — refreshed the vendored plugin build; `DSH_SKIP_UPDATE=1 pnpm gen:check` — 999 generated files match.
- Committed generated/vendored changes in `4ae970567`; `git diff --exit-code` is clean after staging/commit.
