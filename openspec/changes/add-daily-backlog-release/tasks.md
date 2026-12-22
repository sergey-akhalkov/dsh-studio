# Tasks

## 1. Release configuration, scheduling, and Host registration

- [x] 1.1 Extend `packages/plugin-backlog/src/host/config.ts` with the `release` kind and disabled default entry using `backlog-release`, `cap: 1`, and the exact two-line recurrence. Verify default loading, overrides, and rejection of invalid configurations.
- [x] 1.2 Integrate the release job with the existing bootstrap and sync behavior in `schedule.ts`. Verify task creation, updates, removal, the automation checkout target, and preservation of the single-monitor constraint.
- [x] 1.3 Register `backlog_release` with `plan`, `prepare`, `publish`, and `status` in the Host tool registry. Verify action validation and rejection of unsupported actions.
- [x] 1.4 Add `packages/plugin-backlog/assets/backlog-release/SKILL.md` describing Host-controlled decisions, read-only planning, scheduled execution, and prohibited mutations. Verify skill registration and package inclusion.
- [x] 1.5 Enforce the release enabled flag at task entry and keep read-only planning available before activation. Verify that disabled scheduling cannot initiate a release.
- [x] 1.6 Add focused registry, scheduling, tool, and skill tests under `packages/plugin-backlog/test/`. Run the affected Vitest suites and confirm installation creates no scheduled tasks.
- [x] 1.7 Document the disabled defaults, 06:15 UTC recurrence, designated scheduler, bootstrap, sync, and activation prerequisites in `docs/backlog-automation.md` and `docs/plugins.md`. Run `pnpm exec biome check --write` on the touched Markdown files.

## 2. Release window, semantic versioning, and issue attribution

- [x] 2.1 Implement the shared release planner in `packages/plugin-backlog/src/host/release.ts` using the previous published stable release and pinned `origin/main` head. Verify tag ancestry, root and setup version consistency, and empty-window behavior.
- [x] 2.2 Include direct commits, ordinary merged pull requests, and automation changes from the complete release range. Verify unpublished local commits and open implementation pull requests are excluded.
- [x] 2.3 Refactor `backlog_implementation release` to use the shared planner. Verify both planning actions produce identical results for the same repository state.
- [x] 2.4 Reject `backlog_implementation open-release` while daily releases are enabled and defer daily initiation for an existing competing release pull request, including on an empty window where the decision remains `no_changes`. Verify the existing owner-controlled path remains usable when daily releases are disabled.
- [x] 2.5 Extract and extend deterministic version classification for patch, minor, and blocked breaking changes. Verify classification precedence, empty templates, explicit feature declarations, compatibility concerns, and documentation-only and internal-test-only patch releases.
- [x] 2.6 Extract the canonical archived-proposal issue collector into `scripts/lib/` and expose machine-readable release-window output through the repository scripts. Verify deduplication and exclusion of reference-only mentions.
- [x] 2.7 Reuse the collector in `scripts/release-prepare.ts`, `scripts/close-issues.ts`, and the Host planner. Verify identical issue selection across all consumers and enforce eligibility for `wontfix` and `invalid`.
- [x] 2.8 Detect known completed implementations missing canonical issue attribution. Verify discrepancies block preparation while changes without associated issues remain releasable.
- [x] 2.9 Add focused release-planning and issue-attribution fixtures under `packages/plugin-backlog/test/` and `scripts/test/`. Run the affected Vitest suites against mixed contribution histories and inconsistent release baselines.
- [x] 2.10 Update `assets/backlog-implementation/SKILL.md` within `packages/plugin-backlog`, `docs/backlog-automation.md`, and `docs/releasing.md` with the shared planning contract and version policy. Run the Markdown formatter and verify the documented examples.

## 3. Release notes and prepared repository tree

- [x] 3.1 Build the structured release evidence supplied to the release skill from archived proposals, merged pull requests, direct commits, changed files, and eligible completed issues. Verify each contribution path is represented.
- [x] 3.2 Implement preparation of `docs/release-notes/v<V>.md` with an English change summary, verified issue links, the change and pull-request inventory, direct commits, and the full comparison link, with the Host as the sole generator of the notes structure and links and the skill supplying only plain-text summary text. Strip summary headings and setext underlines, thematic breaks, lists, quotes, code, HTML, and automatic links or URLs before rendering. Verify deterministic link generation, plain-text output, and canonical issue coverage, including deterministic bare entries when URL-only pull-request titles or commit subjects sanitize to nothing.
- [x] 3.3 Validate the entire proposed notes document against the Host-canonical rendering for the planned release evidence and enforce the Host-controlled issue set; reject raw HTML, pre-heading content, duplicate sections, Markdown structure including setext/thematic rules, lists, quotes, and code blocks, and links, autolinks, URLs, or `www.` hosts in the summary, and foreign or absent issue links. Require substantive visible English prose rather than only HTML entities including unresolved named entities, invisible text, or product names; reject a single common English word beside product names while accepting full English sentences naming products. Verify missing coverage and unexpected issue links are rejected or corrected, URL-only inventory entries are accepted deterministically, and CI derives the canonical issue set from the shared release range minus pinned exclusions and enforces the same canonical structure, summary restrictions, English-prose requirement, and exact allowed issue links for publication and recovery.
- [x] 3.4 Treat repository and GitHub content as summary input only. Verify supplied content cannot modify version decisions, publication authority, or the permitted release file set.
- [x] 3.5 Integrate `pnpm release:prepare --version X.Y.Z` with the pinned automation checkout and notes preparation. Verify one consistent version across the root, packages, and setup.
- [x] 3.6 Define and validate the approved release output set covering package versions, generated artifacts, vendored runtime dependency outputs derived from the installed dependency composition and content, and the intended notes file. Verify unexpected tracked and untracked changes, including foreign dependency files, prevent acceptance, unconfirmed paths never enter owned content, and failed-cleanup ownership is proven only from deterministic transforms of the planned head, Host-written notes, or verified generated content so unproven generated edits are refused and preserved.
- [x] 3.7 Add focused release-notes and prepared-tree tests under `packages/plugin-backlog/test/` and `scripts/test/`. Run the affected suites with mixed changes, empty issue sets, and unexpected output fixtures.
- [x] 3.8 Update the release skill and `docs/releasing.md` with the notes structure, issue attribution contract, and prepared-tree rules. Run the Markdown formatter and verify the documented paths.

## 4. Local release gate and guarded release commit

- [x] 4.1 Integrate release preparation with the existing automation checkout lock and clean-tree preflight. Verify occupied checkouts, unrelated changes, and active reviews defer preparation without modifying the owner's working copy, and that an existing or altered notes file is never overwritten and is preserved on refusal.
- [x] 4.2 Implement the complete release preparation gate using `pnpm build`, `pnpm validate`, `pnpm reviews:check --all`, `pnpm validate:composition`, `pnpm validate:installer`, `pnpm dogfood`, and `pnpm gen:check` under the long release command timeout bound that covers a full validation pass while preserving cancellation and lock heartbeat. Verify each failed or timed-out stage prevents publication.
- [x] 4.3 Run the issue-close dry run against the planned release range and compare its result with the canonical issue set. Verify a discrepancy prevents commit acceptance.
- [x] 4.4 Stage only approved release outputs, inspect the staged diff, and verify remaining tracked drift with `git diff --exit-code`. Verify unexpected staged, unstaged, and untracked files are rejected, and failed preparation preserves foreign lockfile and generated-output edits while cleaning confirmed own manifests, lockfile transforms, generated manifests, and notes.
- [x] 4.5 Create one release commit containing the version, release baseline, planned head, and optional occurrence and pinned `Release-Excluded-Issues` metadata. Verify its sole parent and tree match the validated plan.
- [x] 4.6 Implement the `publish` action using the existing GitHub App installation-token push mechanism. Verify publication accepts only the intended release commit and `refs/heads/main` destination without forced updates or owner credentials.
- [x] 4.7 Recheck the enabled flag, target GitHub Release availability (including drafts) from the complete paginated Releases list for the confirmed repository, validated commit, expected parent, and remote old object ID immediately before publication. Verify disabling the job, changing the prepared tree, an existing published Release or draft, or any failed, timed-out, incomplete, or malformed lookup prevents push without changing the recorded phase.
- [x] 4.8 Invalidate stale plans when remote main advances and require recalculation and validation before another attempt. Verify concurrent pushes cannot publish the stale release commit.
- [x] 4.9 Release the checkout lock after reconciling the push outcome. Verify CI observation does not prevent subsequent checkout operations.
- [x] 4.10 Add focused preparation, gate, publication (including ambiguous `release not found` output and exact draft visibility), authentication-boundary, and kill-switch tests under `packages/plugin-backlog/test/`, including foreign notes drafts, changed notes bytes, foreign and legitimate dependency outputs. Run the affected suites against an isolated Git remote.
- [x] 4.11 Document the release gate, approved direct-push authority, checkout isolation, and kill switch in `docs/backlog-automation.md` and `docs/releasing.md`. Format and verify the touched documentation.

## 5. CI publication and completed issue closeout

- [x] 5.1 Extend `.github/workflows/release.yml` to identify automated release commits and validate their version transition, release metadata, intended parent, notes file, and exact canonical issue links derived from the shared release range minus pinned exclusions. Verify malformed automated release commits, omitted or substituted issue links, and foreign issue links cannot publish.
- [x] 5.2 Consume `docs/release-notes/v<V>.md` through the GitHub release notes-file option for automated releases. Verify the published body matches the prepared notes.
- [x] 5.3 Preserve the existing generated-notes path for manual releases and the special handling of `v2.0.0`. Verify both paths with workflow contract tests.
- [x] 5.4 Bind automated publication to the original version-changing SHA and prevent subsequent ordinary pushes from claiming the pending release. Verify competing workflow runs cannot publish the same version on different commits.
- [x] 5.5 Preserve the existing validation, Pages, release publication, and `close-issues` dependency ordering. Verify failed validation, failed publication, and missing Releases prevent issue closure.
- [x] 5.6 Use the shared issue collector in CI closeout and retain completed closure, marker deduplication, and exclusions for closed, `wontfix`, and `invalid` issues. Verify each eligibility case.
- [x] 5.7 Handle interruption between publishing a marked comment and closing an eligible issue. Verify resumed closeout completes the outstanding operation without duplicate comments.
- [x] 5.8 Add workflow and issue-closeout regression tests under `scripts/test/`. Run the affected suites against normal publication, failed publication, and repeated execution fixtures.
- [x] 5.9 Update `docs/releasing.md` and `docs/backlog-automation.md` to establish CI ownership of release publication and automated issue closure. Format the documentation and verify the owner-controlled exceptions remain explicit.

## 6. Recovery, monitoring, and escalation

- [x] 6.1 Implement durable release state at `.dsh/backlog/release/state.json` and per-run reports under `.dsh/backlog/release/reports/`. Verify atomic replacement, concurrent state access, and exclusion of authentication material including structured JSON diagnostics.
- [x] 6.2 Persist release identity, scheduled occurrence, intended mutations, prepared commit, workflow reference, issue set, and current phase. Verify repeated execution cannot initiate a second release for the same occurrence.
- [x] 6.3 Implement `backlog_release status` reconciliation against remote branch history, release commit metadata, tags, GitHub Releases, workflow runs, and issue states. Verify recovery after a lost push response or missing local state, including distinguishing a reopened issue from unfinished closeout from confirmed successful workflow or recovery evidence, and verify an ordinary validation-only dispatch cannot clear an original push failure while a later confirmed recovery dispatch for the original release SHA and stage can.
- [x] 6.4 Extend CI recovery to resume missing publication work when the expected tag already points to the verified release SHA, using the same canonical notes and exact issue link validation as normal publication. Verify conflicting tag targets and missing, substituted, or foreign issue links block recovery without tag modification.
- [x] 6.5 Support recovery of incomplete CI issue closeout without another version bump, release publication, or duplicate comment. Verify already completed stages remain unchanged, including a completed closeout reconstructed from remote workflow evidence after local state is lost and a released issue is reopened.
- [x] 6.6 Integrate unfinished release observation into the existing monitor and `packages/plugin-backlog/assets/backlog-monitor/SKILL.md`. Verify monitor checks do not build, push, initiate releases, or merge release pull requests.
- [x] 6.7 Detect explicit failures, compatibility blocks, inconsistent remote state, and publication pending for two hours. Verify transient in-progress runs remain under observation without premature escalation, including after a pre-push cancellation.
- [x] 6.8 Create one GitHub App escalation per unresolved incident using a stable hidden marker. Verify repeated checks, uncertain API responses, restarts, temporary GitHub outages, and concurrent observations behind a slow response do not create duplicate incidents.
- [x] 6.9 Verify disabling the release job prevents new initiation while preserving reconciliation of previously accepted release commits.
- [x] 6.10 Add release-state, failure-injection, monitor, and escalation tests under `packages/plugin-backlog/test/` and `scripts/test/`. Run the affected suites across each interrupted release phase.
- [x] 6.11 Document recovery procedures, incident escalation, the two-hour threshold, single-machine activation, and rollback in `docs/backlog-automation.md` and `docs/releasing.md`. Format the documentation and verify each recovery path has an actionable procedure.

## 7. Integration verification

- [x] 7.1 Validate the OpenSpec change and confirm the `daily-release` delta contains complete added requirements and the `plugin-market` delta updates only the GitHub Release publication requirement for prepared automated notes, with no dependency on an unarchived main specification.
- [x] 7.2 Verify the integrated plugin against the completed `add-backlog-automation` contracts, including registry compatibility, checkout locking, GitHub App identity, and existing monitor behavior.
- [x] 7.3 Run the repository generation and build checks on the integrated revision and verify committed generated outputs match their sources without unrelated drift.
- [x] 7.4 Run one full `pnpm check` on the pinned integration revision with the configured worker pool, followed by `pnpm gen:check`, repository validation, review checks, composition validation, and installer validation. Verify every gate passes.
- [x] 7.5 Run an isolated end-to-end acceptance using a throwaway Harness home and automation checkout. Verify installation remains inactive, explicit bootstrap creates one release task, and the read-only plan performs no publication.
- [x] 7.6 Exercise the complete release pipeline in an isolated test repository with GitHub App authentication. Verify one prepared fast-forward commit, the intended release SHA, published notes, Pages completion, eligible issue closure, and that preparation and full validation are launched with the long release timeout bound.
- [x] 7.7 Exercise documentation-only patch, compatible feature minor, breaking-change block, empty window, open implementation pull request, and competing release pull request scenarios. Verify each expected decision.
- [x] 7.8 Exercise concurrent main updates, interrupted push, failed CI, partial publication, incomplete closeout, repeated monitoring, ordinary same-SHA re-validation, and scheduler restart. Verify recovery preserves release identity, produces at most one escalation per incident, and does not let an ordinary validation-only success hide an unconfirmed publish failure.
- [x] 7.9 Verify the release kill switch before and after push, confirm rollback preserves release history, and confirm the owner's working copy and live Desktop profile remain unchanged.
- [x] 7.10 Verify the first-run activation procedure through a read-only plan on the designated environment, confirm no automatic release is initiated during acceptance, and verify an empty-window plan still reports an open competing release pull request.

## Workflow follow-up

- Complete the required lane reviews and integration review, synchronize the accepted specifications, and archive this change after the review and archive gates pass.
- Keep the plugin row and daily release job disabled until issue #55 is resolved and the prerequisite backlog automation has been verified.
- Activate daily releases only on the owner's designated single machine after a successful preliminary plan and confirmation that no competing or unfinished release remains.
- Observe the first eligible production release through GitHub Actions publication and completed issue closeout.
