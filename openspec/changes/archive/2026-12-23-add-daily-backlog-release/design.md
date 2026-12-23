# Design

## Context

The prerequisite `add-backlog-automation` change provides a configurable job registry, scheduled Harness tasks, GitHub App authentication, a dedicated automation checkout, checkout locking, and a recurring monitor.

Its implementation release planner currently selects merged automation implementation pull requests following the latest automation release pull request. That boundary excludes ordinary commits and independently merged work. Its release pull request also requires owner intervention.

The repository already has a release contract. A push to `main` containing a new package version requests a release. GitHub Actions validates the repository, publishes Pages, creates the release tag and GitHub Release, and runs `close-issues`.

This design extends those mechanisms with daily release preparation and initiation. The owner has authorized direct GitHub App pushes exclusively for prepared release commits, daily patch releases for documentation and internal tests, and scheduling on the owner's designated single machine.

The prerequisite automation remains disabled pending resolution of issue #55. This change introduces the separate `daily-release` capability because `backlog-automation` has no archived main specification at proposal time.

## Goals / Non-Goals

**Goals**

- Release all eligible changes published to `main` since the previous stable release.
- Produce at most one release per daily occurrence.
- Automate patch and minor version selection.
- Require owner intervention for potentially breaking changes.
- Preserve the existing release gate and single-version policy.
- Publish readable release notes with consistent issue attribution.
- Keep publication and issue closure under the existing CI workflow.
- Recover safely from interruptions and partial publication.
- Allow the owner to disable future release initiation immediately.

**Non-Goals**

- Automatically merge implementation pull requests to complete a release.
- Publish local commits that have not reached `origin/main`.
- Automatically publish major versions.
- Replace GitHub Actions with a Harness-owned publisher.
- Introduce another scheduler or a separate release service.
- Change the installation model, supported DSH range, or package versioning model.
- Enable the backlog plugin automatically during installation.
- Modify or rewrite existing release tags.

## Decisions

### D1. Add a dedicated release job to the existing registry

Extend the job kind registry in `packages/plugin-backlog/src/host/config.ts` with `release`.

The default entry is:

```json
{
  "id": "release",
  "kind": "release",
  "skill": "backlog-release",
  "enabled": false,
  "rrule": "DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY",
  "cap": 1
}
```

The registry recurrence value contains exactly two lines:

```text
DTSTART:20260101T061500Z
RRULE:FREQ=DAILY
```

The task runs daily at 06:15 UTC. This follows the default implementation start time and avoids the default half-hour monitor boundaries.

Reuse the existing bootstrap and sync mechanisms, task title convention, dedicated automation checkout, and configuration overrides. Installation creates no scheduled task.

Register the `backlog-release` skill and the `backlog_release` Host tool with four actions.

| Action | Responsibility |
| --- | --- |
| `plan` | Inspect remote state, determine the release window, classify changes, and return a read-only release plan |
| `prepare` | Validate the proposed notes, prepare the versioned tree, run the release gate, and create the release commit |
| `publish` | Revalidate the prepared commit and push it to `main` |
| `status` | Reconcile local state with remote commits, workflow runs, releases, and issue closure |

The Host owns release decisions and repository mutations. The skill coordinates the actions and drafts the human-readable summary.

**Alternative considered:** Running release preparation as the last step of implementation. That would couple releases to implementation activity and miss changes introduced independently.

### D2. Use the published release tag and remote main as the release window

Define the release plan using the following immutable inputs.

| Symbol | Meaning |
| --- | --- |
| `T` | Previous published stable GitHub Release tag |
| `B` | Commit referenced by `T` |
| `H` | Remote `main` commit selected during planning |
| `V` | Proposed next package version |
| `C` | Prepared release commit whose sole parent is `H` |

Fetch the remote branch and tags in the automation checkout. Identify the latest applicable published stable release on the history of `origin/main` and verify its tag target.

Analyze the complete Git range `T..H`, including ordinary commits, merged pull requests, archived OpenSpec changes, documentation, tests, and infrastructure changes.

Verify that the current root and setup package versions agree and that the previous release, its tag, and its commit are consistent.

An existing version bump without a completed publication enters reconciliation. Missing or contradictory release history blocks preparation until the baseline can be established safely.

When `H` equals `B`, return `no_changes`. Local unpublished commits never enter the plan. The open competing release pull request check still runs on an empty window, so a preliminary plan reports it and marks publication deferred without changing the `no_changes` decision.

Open implementation pull requests remain eligible for a later release once their changes reach `main`. An open competing release pull request defers daily release initiation.

Extract a shared planner for `backlog_release plan` and the existing `backlog_implementation release` action. When the daily job is enabled, reject `backlog_implementation open-release`. Preserve the owner-controlled release pull request path when the daily job is disabled.

**Alternative considered:** Continuing to use the latest merged automation release pull request as the boundary. That would omit work outside the automation branch conventions and make recovery depend on pull request history.

### D3. Select patch and minor versions deterministically

The Host derives the next version from the verified baseline version and the strongest applicable change classification.

| Classification | Evidence | Outcome |
| --- | --- | --- |
| Breaking | Removed capabilities, removed requirements, explicit breaking change declarations, or unresolved compatibility concerns | Block publication and recommend owner review for a major release |
| Feature | Substantive new capabilities, added requirements, or explicit compatible feature declarations | Increment minor and reset patch |
| Maintenance | Fixes, refactoring, dependency maintenance, documentation, internal tests, and other compatible changes | Increment patch |
| Empty | No new commits | Skip release |

Reuse the existing OpenSpec classification logic for substantive `New Capabilities`, `Removed Capabilities`, `ADDED Requirements`, and `REMOVED Requirements` sections.

Only completed changes within the release window contribute OpenSpec evidence. Empty template sections and unrelated future proposals do not affect classification.

Recognize explicit feature and breaking change declarations in committed changes outside OpenSpec. A breaking signal takes precedence over every other classification. A feature signal takes precedence over maintenance.

The agent cannot override a blocked classification through generated release notes or tool arguments.

**Alternative considered:** Automatically incrementing the major version for every removal. Removed requirements can represent internal cleanup or require a migration decision. Owner review preserves control over compatibility commitments.

### D4. Share completed issue attribution across planning and CI

Extract the existing archived-proposal issue selection logic into a shared repository helper under `scripts/lib/`.

The canonical completed issue set comes from standalone `Fixes` directives in proposals archived within the release window. Deduplicate issue numbers and ignore `Refs` directives and incidental mentions.

Expose the same calculation through machine-readable output from a repository script so the installed plugin can consume it from the automation checkout without importing repository source files outside its package.

Use the shared calculation for release planning, preparation previews, release notes, and `scripts/close-issues.ts`.

Exclude issues carrying `wontfix` or `invalid` from the eligible completed set. Preserve already completed issues as release references where appropriate without reopening or commenting on them. Pin the preparation-time exclusions in the automated release commit metadata as `Release-Excluded-Issues`, so CI can derive the exact eligible set from the shared `T..H` range without depending on mutable label lookups.

When a known completed implementation explicitly identifies an issue missing from the canonical attribution, block the plan for correction. Changes without associated issues remain valid release content.

Reevaluate mutable issue eligibility during CI closeout.

**Alternative considered:** Extracting issue numbers from every commit message and pull request. Incidental references cannot establish that the referenced work was completed.

### D5. Prepare tracked release notes and consume them in CI

Create `docs/release-notes/v<V>.md` as part of the release commit.

The Host supplies the skill with archived proposal summaries, merged pull requests, direct commits, changed file summaries, and the canonical issue set.

The skill supplies only the concise plain-text English summary; the Host is the sole generator of the tracked document structure and every link: the version heading, optional sections grouped by applicable categories such as features, fixes, and maintenance, verified GitHub issue links for the canonical completed set, the change and pull-request inventory, direct commits, and the full comparison link. Repository text in the inventory is reduced to one safe plain-text line; a title or subject that sanitizes to nothing renders as its bare inventory entry (`- #<number>` or the commit SHA line) without a trailing placeholder, and the Host and CI accept that deterministic canonical form. The Host strips summary Markdown headings, setext underlines, thematic breaks, list and quote markers, code, HTML, and link syntax including bare `www.` hosts, URL schemes, and email autolinks, and rejects such markup or links in a proposed notes document. For the substantive English prose check, the Host and CI resolve known HTML entities and ignore HTML, Markdown syntax, URLs, invisible text, and unresolved entity names. A product-name run is a maximal sequence of two or more consecutive capitalized Latin words separated only by whitespace. All-uppercase abbreviations such as `CSV` do not participate in runs. Every word in a run is excluded from prose, including a sentence-leading verb or function word. An isolated capitalized word counts as prose regardless of its position in the sentence. The summary passes the prose check if and only if the words outside all runs include at least two common English words, at least one of which is lowercase and not a function word. Non-Latin letters do not affect this decision beyond not counting as common English words. This deterministic rule avoids guessing whether a leading word belongs to a product name. It rejects product-only headings such as `Process Explorer update.` and `Open WebUI support.` and conservatively rejects short phrases such as `Added Windows Server support.` because only one common English word remains outside the run. It accepts `Windows Server update fixes export.`, `The Windows Server installer works.`, `Our Windows Server tests succeeded.`, and `Fixed export.`. The Host checks coverage of the planned changes and renders verified GitHub issue links and a full comparison link. A ready `notes` input to `prepare` is accepted only when the entire document matches the Host-canonical rendering for the planned evidence. Raw HTML, content before the version heading, duplicate or unexpected sections, Markdown structure or links in the summary, and foreign, absent, or misplaced issue links are rejected. CI enforces the same canonical structure, plain-text summary restrictions, English-prose requirement, and allowed issue links before publication and recovery: it derives the raw completed set from archived proposals added in `Release-Base..Release-Head` through the shared range builder, subtracts the pinned `Release-Excluded-Issues`, and requires the completed-issue links to match that exact eligible set, rejecting missing, duplicate, substituted same-repo, or foreign links.

Treat repository and GitHub content as untrusted input to the summary. It cannot grant permissions, change the release version, expand the allowed file set, or authorize publication.

Extend `.github/workflows/release.yml` to consume the tracked file through `gh release create --notes-file` for automated releases.

Require the expected notes file and consistent release metadata for automated release commits. Preserve the existing generated-notes fallback for manual releases and the existing special handling for `v2.0.0`.

**Alternative considered:** Relying exclusively on GitHub-generated notes. Those notes cannot guarantee coverage of direct commits or agreement with the repository's archived-proposal issue attribution.

Prepared notes apply to automated releases. Manual releases retain GitHub-generated notes, the
`v2.0.0` migration exception, and the rule that an existing Release is never rewritten; the
`plugin-market` delta records this narrower publication contract.

### D6. Prepare one validated release commit and push it directly

Use the existing dedicated automation checkout and checkout lock for operations affecting HEAD, the index, or the working tree.

Require a clean checkout and defer preparation while a live review could be interrupted by a build. Start from the pinned commit `H`.

Run the repository release preparation and verification sequence:

```sh
pnpm release:prepare --version X.Y.Z
pnpm build
pnpm validate
pnpm reviews:check --all
pnpm validate:composition
pnpm validate:installer
pnpm dogfood
pnpm gen:check
pnpm issues:close
```

The final issue command is a dry run. Its result must agree with the release plan.

The complete gate runs against the prepared release tree using the configured test worker pool. `pnpm validate` includes the full repository check. Dogfood uses the existing isolated procedure.

Release preparation and every gate command use the shared long release command bound of 30 minutes instead of the two-minute default. Full validation measured a 794 s test phase (1026.5 s for the whole pass) on a loaded host, so a shorter bound interrupts valid releases. The bound is applied through `withTimeout` while preserving the caller abort signal, fails a genuinely timed-out process as a failed stage, and runs under the checkout lock heartbeat so ownership survives the longer gate.

Allow only expected package version changes, approved generated outputs, and the release notes file. Derive each package's approved TypeScript outputs from its actual compile sources, excluding declaration source files (`.d.ts`) that emit no JavaScript or declaration outputs, and from its declared publishable files for setup copies. Derive approved vendored runtime dependency outputs from the same installed dependency packages and dependency traversal as setup generation, and require their bytes to match the installed dependency content rather than trusting an extension allowlist. Create the notes file exclusively; refuse an existing or altered notes file without overwriting it, and form the tree only after the canonical notes bytes and generated outputs are confirmed as the preparation's own. Inspect the staged changes, verify that `git diff --exit-code` reports no remaining tracked drift, and reject unexpected untracked files.

Failed preparation rolls back only content confirmed as its own, proven independently of mutation timing: manifests (including vendored package manifests) must match the exact version transform of `H`, the lockfile must match the exact workspace-dependency version transform of `H`, notes must match what the Host wrote, and runtime dependency outputs must match the installed dependency content. Generated patches and build outputs are unchanged by a pure version bump, so on a consistent `H` their deterministic expectation is the committed content; any modified generated output that cannot be derived as this preparation's own is refused for reconciliation and preserved rather than restored or deleted. Cleanup restores confirmed own index and worktree changes relative to `H`, deletes only confirmed own untracked files, and preserves detected foreign edits in approved paths—including pre-existing notes drafts and files no installed dependency provides—for reconciliation and refusal.

Create a release commit with the following metadata:

```text
release: X.Y.Z

Backlog-Release: X.Y.Z
Release-Base: v<previous-version>
Release-Head: <H>
Backlog-Occurrence: YYYY-MM-DD
Release-Excluded-Issues: <sorted excluded issue numbers>
```

The optional `Backlog-Occurrence` trailer records the scheduled daily occurrence, and the optional `Release-Excluded-Issues` trailer pins preparation-time `wontfix`/`invalid` exclusions in increasing order so CI can compute the exact eligible issue links. Bind successful validation to the exact prepared tree and commit.

Immediately before publication, verify the job remains enabled, the prepared commit has the expected parent and tree, the remote branch still points to `H`, and the target GitHub Release is confirmed absent for the exact target tag from the complete paginated GitHub Releases list of the confirmed push repository, which includes drafts. A standalone `release not found` CLI result is not proof of absence (the CLI can report it after a published-release 404 while its draft check fails); a failed, timed-out, incomplete, or malformed list response, a repository access error, or an existing published Release or draft of the target version blocks publication without pushing and preserves the release phase.

Push through the existing GitHub App installation-token mechanism using HTTPS and a temporary authentication header. Permit only a fast-forward update of `refs/heads/main` to `C`. Reject a remote old object ID different from `H` during the push negotiation.

A changed remote head invalidates the plan. Recalculate and revalidate before attempting publication again within the daily occurrence limit.

Release the checkout lock after the push outcome is reconciled. CI observation does not hold the checkout lock.

**Alternative considered:** Opening and automatically merging release pull requests. The current monitor deliberately excludes release branches from automatic merging, and the GitHub App cannot approve its own pull request. The authorized direct push avoids introducing another approval and merge mechanism.

### D7. Keep GitHub Actions as the sole publisher and issue closer

The `publish` action initiates the existing push-triggered workflow. It never creates or pushes a tag, publishes a GitHub Release, deploys Pages, or closes issues.

Extend `.github/workflows/release.yml` to identify the automated release commit and verify its version transition, parent metadata, notes, and exact canonical issue link set derived from the shared `T..H` range minus the pinned `Release-Excluded-Issues` before publication. The same validation applies to verified recovery dispatches.

A subsequent ordinary commit carrying the same untagged version cannot claim an automated release intended for an earlier SHA.

Preserve the existing validation, Pages, publication, and closeout ordering. Bind the release to `C` and prevent competing runs from publishing the same version on different commits.

The existing `close-issues` job remains the sole automated owner of completed issue closure. It runs only after successful publication and confirmation of the GitHub Release.

Reuse the existing comment marker and `completed` close reason. If an interrupted closeout already posted its comment, resume the outstanding closure without posting another comment. Preserve exclusions for closed, `wontfix`, and `invalid` issues.

The Host verifies the expected release target, workflow outcome, and eligible issue disposition through `status`.

**Alternative considered:** Publishing and closing issues directly from Harness. That would duplicate existing CI responsibilities and introduce a second path capable of completing a release without the established CI gate.

### D8. Reconcile durable state before initiating another release

Store local release state at `.dsh/backlog/release/state.json` and per-run reports under `.dsh/backlog/release/reports/`.

Record the schema version, scheduled occurrence, release baseline, planned head, selected version, prepared commit, expected issues, current phase, workflow reference, timestamps, and escalation reference. Missing local state is reconstructed from a verified release commit on remote history using the shared `Release-Base..Release-Head` archived-proposal range minus the commit's pinned `Release-Excluded-Issues`.

Bound run ids to 128 safe characters and validate each derived report name before acquiring the checkout lock, minting a token, or changing a release phase, so an unusable run id cannot leave a pending publication intent or overwrite existing state.

Use atomic state replacement and serialize state updates between the release task and monitor. Never persist authentication material: redact authentication header values from diagnostics whether they are plain text, structured objects, or quoted or escaped JSON. A publication cancelled before the push executes restores the previous attempt timestamps, so a later successful push starts a fresh pending threshold.

The normal progression is:

```text
planned
  → prepared
  → push_pending
  → ci_pending
  → published
  → closing_issues
  → completed
```

Additional outcomes include `no_changes`, `deferred`, `blocked`, and `failed`.

Persist intent before external mutations. On restart, reconcile remote branch history, release commit metadata, workflow runs, tags, GitHub Releases, and issue states before retrying an operation.

Recover missing local state from the available remote evidence. A contradictory remote state blocks further publication.

| Observed state | Recovery |
| --- | --- |
| Prepared commit remains local | Revalidate the plan and prepared tree before push |
| Push outcome is unknown | Inspect remote history before retrying |
| Release commit exists and CI is running | Continue observation |
| CI failed | Block another version bump and report the failed stage |
| Expected tag exists at the intended SHA without a Release | Resume the missing publication stage through the verified CI path |
| Tag points to another SHA | Block and escalate |
| Release exists and issue closure is incomplete | Resume or rerun only the outstanding CI closeout |
| Release and closeout are complete | Record completion without further mutation |

The workflow recovery path verifies the original release SHA and existing artifacts before resuming missing work. It never relocates or deletes an existing tag. A recovered accepted release starts the two-hour publication wait at its first confirmed observation, and a scheduled plan reconciles remote evidence before persisting a new plan block. Status distinguishes the original push run from confirmed recovery runs by event, SHA, run title/stage, and order: only a later successful `workflow_dispatch` titled `release recovery <sha> <stage>` for the original release SHA and verified stage supersedes the original failed push run. An ordinary validation-only `workflow_dispatch`, an earlier recovery run, or any unconfirmed failure still blocks immediately, and a later failed original push run never rolls back an already completed release. A completed release stays completed when a released issue is reopened later. When local state is missing, reconstruction confirms closeout completion from a successful release workflow or a confirmed successful recovery dispatch for the original release SHA, not from current issue state; an issue reopened after that confirmed closeout does not return the release to unfinished closeout, while an unconfirmed or failed closeout remains in recovery. The release workflow persists the closeout outcome for the original release SHA as a GitHub commit status with context `dsh-studio/closeout`: a failed `close-issues` job records a failure timestamp, and a verified successful closeout records success. Host and CI read all pages of the status history for that context: any recorded success proves completion permanently, even when later failure statuses, later skipped recoveries, or a reopened eligible issue follow. Until a success is recorded, the newest failure status supplies the boundary and bounds accepted recovery evidence to runs strictly after it even if the original failed push run is no longer listed. Without a visible original run or a persisted status boundary, only the newest verified recovery dispatch can prove completion; an older confirmed success followed by skipped closeout is ambiguous and must not re-close an already released or reopened issue, including an originally closed issue without a closeout comment.
A publication that failed before the target tag and GitHub Release exist records the `publish` recovery stage and resumes through a verified `workflow_dispatch` for the original release SHA, without a new version bump or replacement commit.

**Alternative considered:** Calculating every run from package versions alone. That cannot distinguish successful publication from an interrupted push, a failed workflow, or partial issue closure.

### D9. Extend the existing monitor and escalate once

The existing monitor invokes `backlog_release status` for unfinished releases during its regular cycle.

The monitor observes progress without preparing releases, building packages, pushing commits, or merging release pull requests.

An explicit failure, inconsistent remote state, or potentially breaking change creates a blocked incident. A publication that remains unfinished for two hours also becomes an incident.

Use the existing GitHub App issue publication mechanism to create one escalation per unresolved incident. Include the release baseline, intended version, affected stage, relevant commit references, workflow link when available, and recovery guidance.

Identify the incident using a stable hidden marker derived from the repository and release identity. Reconcile existing escalation issues before creating another one, including after an uncertain API response.

Repeated observations update the existing incident only when its substantive state changes. A temporary GitHub outage leaves the escalation pending locally. Concurrent observations serialize escalation publication under the long publication lock, so a slow GitHub search or create response is never mistaken for a stale lock and cannot create a second issue.

**Alternative considered:** Creating a fresh alert on every scheduled check. Repeated alerts would obscure the original incident and make recovery harder to track.

### D10. Keep activation explicit and reversible

The release job defaults to disabled. The owner enables it through the existing backlog configuration on the owner's designated single machine.

Check the enabled state at task entry and immediately before push. Disabling the job prevents new release initiation, including publication of a previously prepared local commit.

A release commit already accepted by GitHub continues through the existing CI pipeline. The owner can still inspect its state and recover pending closeout.

The existing plugin row remains the global automation switch.

**Alternative considered:** Enabling daily releases automatically for every installation. Multiple independent schedulers would increase publication races and extend direct push authority beyond the designated installation.

## Risk posture

The deployment model is one owner-designated machine with a dedicated automation checkout, a
GitHub App limited to the configured repository, and GitHub Actions as the sole tag, Pages and
Release publisher. Git history, validated release trees, the configured remote repository and
authenticated GitHub responses are trusted; agent-authored summaries, local diagnostics and remote
claims are untrusted inputs. The token is exposed only to the configured git/gh child processes and
is redacted from persisted evidence.

Loss or corruption of unreleased state, publication of a tree or target different from the
validated release commit, overwriting an existing Release, or disclosure of App credentials is a
blocking defect inside the declared posture. Outside it, report a P1 with evidence and the smallest
containment step without widening authority. The admissible P1 budget is zero unresolved defects
that can publish unintended content, lose release recovery state or expose credentials; other P1
observations are deferred to the archived issues list.

## Risks / Trade-offs

- [Direct GitHub App writes to `main`] → Restrict publication to the validated release commit, verify the expected remote parent, and prohibit forced updates.
- [Incorrect semantic version classification] → Apply deterministic precedence and block unresolved compatibility concerns.
- [Incomplete issue attribution] → Share one archived-proposal collector and detect known completed implementations missing canonical attribution.
- [Inaccurate generated summaries] → Supply bounded release evidence, verify coverage, and include authoritative issue and comparison links.
- [Concurrent updates to `main`] → Pin the release head, reject stale publication, and recompute the plan.
- [Later pushes racing the release workflow] → Bind automated publication to the original version-changing commit.
- [Partial publication or lost local state] → Reconcile remote evidence before retrying or selecting another version.
- [Repeated notifications] → Deduplicate escalation issues using a stable incident marker.
- [Builds interrupting live reviews] → Respect the existing checkout lock and live-review exclusion before preparation.
- [Scheduler downtime] → Analyze the entire unreleased remote range on the next successful occurrence.
- [Future branch protection prevents direct pushes] → Stop and escalate without bypassing repository protections.
- [Conflicting prerequisite requirements] → Complete and reconcile `add-backlog-automation` before activating the dependent release behavior.

## Migration Plan

1. Resolve issue #55 and verify the prerequisite backlog automation fixes.
2. Complete the review, specification synchronization, and archival of `add-backlog-automation`.
3. Reconcile the prerequisite registry and publication contracts with the additive `daily-release` requirements.
4. Ship the release job, skill, Host tool, and CI changes with the release job disabled. Preserve the disabled plugin row during rollout.
5. Verify the complete release flow in an isolated test repository and automation checkout.
6. Confirm the GitHub App permissions, checkout isolation, release checks, and dogfood prerequisites on the owner's designated single machine.
7. Enable the prerequisite plugin explicitly and run `backlog_release plan` without enabling scheduled publication.
8. Verify the selected baseline, remote head, proposed version, issue attribution, and outstanding publication state.
9. Resolve any competing release pull requests or incomplete releases before activation.
10. Enable the `release` job only on the owner's designated single machine and run the existing bootstrap or sync operation.
11. Observe the first eligible daily release through publication and issue closeout.

For rollback, disable the release job and synchronize scheduled tasks. Reconcile any release commit already accepted by GitHub before resuming manual release preparation. Retain the release history and recovery records. If necessary, disable the plugin row or downgrade to the previous verified setup version.
