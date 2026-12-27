# Post-merge integration review — managed runtime plus delivered skills

- Post-merge reviewer: Codex agent-27, fresh read-only session
- Focused re-reviewer: Codex agent-28, fresh read-only session
- Merge commit: `fd044d7dde367381fe17b904a765ae5352a0b8b3`
- Final reviewed commit: `63001228e3410cca6786a8d36f47a3cd9a5ae6b9`
- Verdict: PASS after fixes
- Date: 2026-12-28

## Scope and preserved behavior

The merged tree retains main's managed OpenSpec runtime (download, SHA-256 verification, versioned
cache, automatic refresh, PATH exposure), Explore context synchronization and redesigned panel. It
also retains the branch's business logic:

- `plugin-backlog` is deleted fully, including setup/vendored/docs/scripts/inventory surfaces.
- `plugin-working-principles` is reduced to the short fallback contract plus `verify-change`.
- Workflows review services, states and archive gate are removed from the panel and active code;
  remaining consumers (dev-loop, issue-triage, session-retro) are adapted.
- The plugin-owned delivery guidance and change-delegation pointer are retained.
- `plugin-openspec` materializes the six official workflow skills from the selected managed CLI in
  private cache staging with an isolated home environment, serves them through its bundled-rank
  provider, refreshes them on runtime selection changes, and appends the delivery guidance
  (including the PR branch-freshness and mergeability rule) to propose/update-change/apply-change.
  It never writes user or project skill files.

## Findings and closure

1. Concurrent `OpenSpecSkills.sync()` calls could publish a stale version's catalog over a newer
   selection, including when switching back to an already cached version. Fixed by tracking the
   latest requested selection and publishing only its result; errors are logged only for the current
   request. Regression tests cover out-of-order concurrent materialization and cached-selection
   switching.
2. The rulebook still promised review and whole-spec PASS checks for Archive after those checks were
   removed from the archive handler. The Archive and Apply notes now describe the actual
   completion/user-click safeguards and explicitly state that review records and whole-spec PASS are
   not required. Tests assert the wording.

Focused re-review (agent-28) returned PASS on `63001228e`; no blocking findings remain.

## Verification

- Full integrated gate on `63001228e` with `DSH_SKIP_UPDATE=1`: `gen:check` 803 files; `build`
  25 packages and 8 client bundles; `verify:changed` 225 files / 3225 passed / 3 skipped;
  `validate:composition` all ok; `validate:installer` all ok.
- `pnpm typecheck`, `pnpm validate:repo`, and `openspec validate add-openspec-delivery-flow --strict`
  pass.
- PR #78 merged the current `origin/main` (`03f187267`) into the branch, and GitHub reports no merge
  conflicts (`mergeable: MERGEABLE`).

## Deferred notes

- Earlier review records and the original conformance matrix describe the pre-merge branch
  architecture; they remain as history, while this post-merge review and the updated delta specs
  describe the delivered merged behavior.
- `openspec/specs/goal-continuity/spec.md` remains pre-existing stale text and was not edited here.
