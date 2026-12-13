# Tasks

## 1. Release configuration, scheduling, and Host registration

- [ ] 1.1 Extend `packages/plugin-backlog/src/host/config.ts` with the `release` kind and disabled default entry using `backlog-release`, `cap: 1`, and the exact two-line recurrence. Verify default loading, overrides, and rejection of invalid configurations.
- [ ] 1.2 Integrate the release job with the existing bootstrap and sync behavior in `schedule.ts`. Verify task creation, updates, removal, the automation checkout target, and preservation of the single-monitor constraint.
- [ ] 1.3 Register `backlog_release` with `plan`, `prepare`, `publish`, and `status` in the Host tool registry. Verify action validation and rejection of unsupported actions.
- [ ] 1.4 Add `packages/plugin-backlog/assets/backlog-release/SKILL.md` describing Host-controlled decisions, read-only planning, scheduled execution, and prohibited mutations. Verify skill registration and package inclusion.
- [ ] 1.5 Enforce the release enabled flag at task entry and keep read-only planning available before activation. Verify that disabled scheduling cannot initiate a release.
- [ ] 1.6 Add focused registry, scheduling, tool, and skill tests under `packages/plugin-backlog/test/`. Run the affected Vitest suites and confirm installation creates no scheduled tasks.
- [ ] 1.7 Document the disabled defaults, 06:15 UTC recurrence, designated scheduler, bootstrap, sync, and activation prerequisites in `docs/backlog-automation.md` and `docs/plugins.md`. Run `pnpm exec biome check --write` on the touched Markdown files.

## 2. Release window, semantic versioning, and issue attribution

- [ ] 2.1 Implement the shared release planner in `packages/plugin-backlog/src/host/release.ts` using the previous published stable release and pinned `origin/main` head. Verify tag ancestry, root and setup version consistency, and empty-window behavior.
- [ ] 2.2 Include direct commits, ordinary merged pull requests, and automation changes from the complete release range. Verify unpublished local commits and open implementation pull requests are excluded.
- [ ] 2.3 Refactor `backlog_implementation release` to use the shared planner. Verify both planning actions produce identical results for the same repository state.
- [ ] 2.4 Reject `backlog_implementation open-release` while daily releases are enabled and defer daily initiation for an existing competing release pull request. Verify the existing owner-controlled path remains usable when daily releases are disabled.
- [ ] 2.5 Extract and extend deterministic version classification for patch, minor, and blocked breaking changes. Verify classification precedence, empty templates, explicit feature declarations, compatibility concerns, and documentation-only and internal-test-only patch releases.
- [ ] 2.6 Extract the canonical archived-proposal issue collector into `scripts/lib/` and expose machine-readable release-window output through the repository scripts. Verify deduplication and exclusion of reference-only mentions.
- [ ] 2.7 Reuse the collector in `scripts/release-prepare.ts`, `scripts/close-issues.ts`, and the Host planner. Verify identical issue selection across all consumers and enforce eligibility for `wontfix` and `invalid`.
- [ ] 2.8 Detect known completed implementations missing canonical issue attribution. Verify discrepancies block preparation while changes without associated issues remain releasable.
- [ ] 2.9 Add focused release-planning and issue-attribution fixtures under `packages/plugin-backlog/test/` and `scripts/test/`. Run the affected Vitest suites against mixed contribution histories and inconsistent release baselines.
- [ ] 2.10 Update `assets/backlog-implementation/SKILL.md` within `packages/plugin-backlog`, `docs/backlog-automation.md`, and `docs/releasing.md` with the shared planning contract and version policy. Run the Markdown formatter and verify the documented examples.

## 3. Release notes and prepared repository tree

- [ ] 3.1 Build the structured release evidence supplied to the release skill from archived proposals, merged pull requests, direct commits, changed files, and eligible completed issues. Verify each contribution path is represented.
- [ ] 3.2 Implement preparation of `docs/release-notes/v<V>.md` with an English change summary, verified issue links, and the full comparison link. Verify deterministic link generation and canonical issue coverage.
- [ ] 3.3 Validate proposed summaries against the planned release evidence and enforce the Host-controlled issue set. Verify missing coverage and unexpected issue links are rejected or corrected.
- [ ] 3.4 Treat repository and GitHub content as summary input only. Verify supplied content cannot modify version decisions, publication authority, or the permitted release file set.
- [ ] 3.5 Integrate `pnpm release:prepare --version X.Y.Z` with the pinned automation checkout and notes preparation. Verify one consistent version across the root, packages, and setup.
- [ ] 3.6 Define and validate the approved release output set covering package versions, generated artifacts, and the intended notes file. Verify unexpected tracked and untracked changes prevent acceptance.
- [ ] 3.7 Add focused release-notes and prepared-tree tests under `packages/plugin-backlog/test/` and `scripts/test/`. Run the affected suites with mixed changes, empty issue sets, and unexpected output fixtures.
- [ ] 3.8 Update the release skill and `docs/releasing.md` with the notes structure, issue attribution contract, and prepared-tree rules. Run the Markdown formatter and verify the documented paths.

## 4. Local release gate and guarded release commit

- [ ] 4.1 Integrate release preparation with the existing automation checkout lock and clean-tree preflight. Verify occupied checkouts, unrelated changes, and active reviews defer preparation without modifying the owner's working copy.
- [ ] 4.2 Implement the complete release preparation gate using `pnpm build`, `pnpm validate`, `pnpm reviews:check --all`, `pnpm validate:composition`, `pnpm validate:installer`, `pnpm dogfood`, and `pnpm gen:check`. Verify each failed stage prevents publication.
- [ ] 4.3 Run the issue-close dry run against the planned release range and compare its result with the canonical issue set. Verify a discrepancy prevents commit acceptance.
- [ ] 4.4 Stage only approved release outputs, inspect the staged diff, and verify remaining tracked drift with `git diff --exit-code`. Verify unexpected staged, unstaged, and untracked files are rejected.
- [ ] 4.5 Create one release commit containing the version, release baseline, and planned head metadata. Verify its sole parent and tree match the validated plan.
- [ ] 4.6 Implement the `publish` action using the existing GitHub App installation-token push mechanism. Verify publication accepts only the intended release commit and `refs/heads/main` destination without forced updates or owner credentials.
- [ ] 4.7 Recheck the enabled flag, release availability, validated commit, expected parent, and remote old object ID immediately before publication. Verify disabling the job or changing the prepared tree prevents push.
- [ ] 4.8 Invalidate stale plans when remote main advances and require recalculation and validation before another attempt. Verify concurrent pushes cannot publish the stale release commit.
- [ ] 4.9 Release the checkout lock after reconciling the push outcome. Verify CI observation does not prevent subsequent checkout operations.
- [ ] 4.10 Add focused preparation, gate, publication, authentication-boundary, and kill-switch tests under `packages/plugin-backlog/test/`. Run the affected suites against an isolated Git remote.
- [ ] 4.11 Document the release gate, approved direct-push authority, checkout isolation, and kill switch in `docs/backlog-automation.md` and `docs/releasing.md`. Format and verify the touched documentation.

## 5. CI publication and completed issue closeout

- [ ] 5.1 Extend `.github/workflows/release.yml` to identify automated release commits and validate their version transition, release metadata, intended parent, and notes file. Verify malformed automated release commits cannot publish.
- [ ] 5.2 Consume `docs/release-notes/v<V>.md` through the GitHub release notes-file option for automated releases. Verify the published body matches the prepared notes.
- [ ] 5.3 Preserve the existing generated-notes path for manual releases and the special handling of `v2.0.0`. Verify both paths with workflow contract tests.
- [ ] 5.4 Bind automated publication to the original version-changing SHA and prevent subsequent ordinary pushes from claiming the pending release. Verify competing workflow runs cannot publish the same version on different commits.
- [ ] 5.5 Preserve the existing validation, Pages, release publication, and `close-issues` dependency ordering. Verify failed validation, failed publication, and missing Releases prevent issue closure.
- [ ] 5.6 Use the shared issue collector in CI closeout and retain completed closure, marker deduplication, and exclusions for closed, `wontfix`, and `invalid` issues. Verify each eligibility case.
- [ ] 5.7 Handle interruption between publishing a marked comment and closing an eligible issue. Verify resumed closeout completes the outstanding operation without duplicate comments.
- [ ] 5.8 Add workflow and issue-closeout regression tests under `scripts/test/`. Run the affected suites against normal publication, failed publication, and repeated execution fixtures.
- [ ] 5.9 Update `docs/releasing.md` and `docs/backlog-automation.md` to establish CI ownership of release publication and automated issue closure. Format the documentation and verify the owner-controlled exceptions remain explicit.

## 6. Recovery, monitoring, and escalation

- [ ] 6.1 Implement durable release state at `.dsh/backlog/release/state.json` and per-run reports under `.dsh/backlog/release/reports/`. Verify atomic replacement, concurrent state access, and exclusion of authentication material.
- [ ] 6.2 Persist release identity, scheduled occurrence, intended mutations, prepared commit, workflow reference, issue set, and current phase. Verify repeated execution cannot initiate a second release for the same occurrence.
- [ ] 6.3 Implement `backlog_release status` reconciliation against remote branch history, release commit metadata, tags, GitHub Releases, workflow runs, and issue states. Verify recovery after a lost push response or missing local state.
- [ ] 6.4 Extend CI recovery to resume missing publication work when the expected tag already points to the verified release SHA. Verify conflicting tag targets block recovery without tag modification.
- [ ] 6.5 Support recovery of incomplete CI issue closeout without another version bump, release publication, or duplicate comment. Verify already completed stages remain unchanged.
- [ ] 6.6 Integrate unfinished release observation into the existing monitor and `packages/plugin-backlog/assets/backlog-monitor/SKILL.md`. Verify monitor checks do not build, push, initiate releases, or merge release pull requests.
- [ ] 6.7 Detect explicit failures, compatibility blocks, inconsistent remote state, and publication pending for two hours. Verify transient in-progress runs remain under observation without premature escalation.
- [ ] 6.8 Create one GitHub App escalation per unresolved incident using a stable hidden marker. Verify repeated checks, uncertain API responses, restarts, and temporary GitHub outages do not create duplicate incidents.
- [ ] 6.9 Verify disabling the release job prevents new initiation while preserving reconciliation of previously accepted release commits.
- [ ] 6.10 Add release-state, failure-injection, monitor, and escalation tests under `packages/plugin-backlog/test/` and `scripts/test/`. Run the affected suites across each interrupted release phase.
- [ ] 6.11 Document recovery procedures, incident escalation, the two-hour threshold, single-machine activation, and rollback in `docs/backlog-automation.md` and `docs/releasing.md`. Format the documentation and verify each recovery path has an actionable procedure.

## 7. Integration verification

- [ ] 7.1 Validate the OpenSpec change and confirm the `daily-release` delta contains only added requirements with complete scenarios and no dependency on an unarchived main specification.
- [ ] 7.2 Verify the integrated plugin against the completed `add-backlog-automation` contracts, including registry compatibility, checkout locking, GitHub App identity, and existing monitor behavior.
- [ ] 7.3 Run the repository generation and build checks on the integrated revision and verify committed generated outputs match their sources without unrelated drift.
- [ ] 7.4 Run one full `pnpm check` on the pinned integration revision with the configured worker pool, followed by `pnpm gen:check`, repository validation, review checks, composition validation, and installer validation. Verify every gate passes.
- [ ] 7.5 Run an isolated end-to-end acceptance using a throwaway Harness home and automation checkout. Verify installation remains inactive, explicit bootstrap creates one release task, and the read-only plan performs no publication.
- [ ] 7.6 Exercise the complete release pipeline in an isolated test repository with GitHub App authentication. Verify one prepared fast-forward commit, the intended release SHA, published notes, Pages completion, and eligible issue closure.
- [ ] 7.7 Exercise documentation-only patch, compatible feature minor, breaking-change block, empty window, open implementation pull request, and competing release pull request scenarios. Verify each expected decision.
- [ ] 7.8 Exercise concurrent main updates, interrupted push, failed CI, partial publication, incomplete closeout, repeated monitoring, and scheduler restart. Verify recovery preserves release identity and produces at most one escalation per incident.
- [ ] 7.9 Verify the release kill switch before and after push, confirm rollback preserves release history, and confirm the owner's working copy and live Desktop profile remain unchanged.
- [ ] 7.10 Verify the first-run activation procedure through a read-only plan on the designated environment and confirm no automatic release is initiated during acceptance.

## Workflow follow-up

- Complete the required lane reviews and integration review, synchronize the accepted specifications, and archive this change after the review and archive gates pass.
- Keep the plugin row and daily release job disabled until issue #55 is resolved and the prerequisite backlog automation has been verified.
- Activate daily releases only on the owner's designated single machine after a successful preliminary plan and confirmation that no competing or unfinished release remains.
- Observe the first eligible production release through GitHub Actions publication and completed issue closeout.
