# daily-release Specification

## Purpose
Define daily release automation for published changes on the main branch, including version selection, guarded release initiation, GitHub Actions publication, completed issue attribution, and recovery.

## Requirements

### Requirement: Release job registration

The backlog registry SHALL support `release` as an additional job kind beside every existing kind and provide a default job with id `release`, skill `backlog-release`, `enabled: false`, and `cap: 1`. The registry SHALL preserve existing job kinds and the single-monitor constraint.

#### Scenario: Loading the default registry

- **WHEN** backlog configuration loads without a release override
- **THEN** the registry contains one disabled default release job
- **AND** the existing job kinds and monitor remain available

#### Scenario: Enabling the release job

- **WHEN** the owner enables the default release job through backlog configuration
- **THEN** the existing entry is updated by id without creating a duplicate job

### Requirement: Daily release scheduling

The default release recurrence SHALL consist of `DTSTART:20260101T061500Z` followed by `RRULE:FREQ=DAILY` on the next line. Bootstrap and sync SHALL manage the enabled task through the existing automation checkout mechanism. Each scheduled occurrence SHALL initiate at most one release.

#### Scenario: Creating the scheduled task

- **WHEN** bootstrap runs with the release job enabled
- **THEN** it creates one `Backlog: release` task scheduled daily at 06:15 UTC
- **AND** the task uses the dedicated automation checkout

#### Scenario: Repeating a scheduled occurrence

- **WHEN** the same scheduled occurrence runs again after initiating a release
- **THEN** the system reconciles the existing release
- **AND** it does not initiate a second release for that occurrence

#### Scenario: Installing the plugin

- **WHEN** the plugin is installed without explicit bootstrap or sync
- **THEN** no release task is created

### Requirement: Release Host tool

The plugin SHALL register `backlog_release` with `plan`, `prepare`, `publish`, and `status` actions. The Host SHALL enforce release decisions and mutation guards. Run ids SHALL be bounded to at most 128 safe characters, and each derived report name SHALL be validated before acquiring the checkout lock, minting a token, or changing release state or phase. The `plan` action SHALL support inspection without public writes, package preparation, or release publication.

#### Scenario: Inspecting a release before activation

- **WHEN** the owner invokes `plan` while scheduled release initiation is disabled
- **THEN** the Host returns the release window, proposed version, eligible issues, and blockers
- **AND** it creates no commit, push, tag, release, or issue comment

#### Scenario: A run id exceeds the bounded report name

- **WHEN** `prepare`, `publish`, or `status` receives a run id longer than 128 characters or one that produces an unusable derived report name
- **THEN** the Host rejects it before acquiring the checkout lock, minting a token, or changing release state or phase
- **AND** any existing release state remains preserved

### Requirement: Published release window

The planner SHALL use the previous published stable GitHub Release tag and a pinned `origin/main` commit as the release window. It SHALL verify tag ancestry and version consistency, include all commits in the window, and exclude unpublished local commits and unmerged pull requests.

#### Scenario: Remote main matches the previous release

- **WHEN** the remote main commit equals the previous release tag target
- **THEN** the planner returns `no_changes`
- **AND** no version bump or publication occurs
- **AND** an open competing release pull request is still reported in the plan without changing the decision

#### Scenario: Published work includes multiple contribution paths

- **WHEN** the release window contains direct commits, ordinary merged pull requests, and automation implementation changes
- **THEN** the planner includes all three contribution paths

#### Scenario: Local main is ahead of remote main

- **WHEN** local main contains commits absent from `origin/main`
- **THEN** those commits do not enter the release plan
- **AND** the automation does not publish them

#### Scenario: An implementation pull request remains open

- **WHEN** an implementation pull request remains unmerged and remote main contains eligible changes
- **THEN** the planner excludes the unmerged work
- **AND** the open implementation pull request does not independently block the release

#### Scenario: Release history is inconsistent

- **WHEN** the published tag, its target, or the package versions cannot establish a consistent baseline
- **THEN** the planner blocks new release preparation and requests reconciliation

### Requirement: Shared release planning and exclusive initiation

The existing `backlog_implementation release` action and `backlog_release plan` SHALL use the same release planner. While the daily release job is enabled, `backlog_implementation open-release` SHALL reject competing release pull request creation. An existing competing release pull request SHALL defer daily publication.

#### Scenario: Comparing release plans

- **WHEN** both planning actions inspect the same repository state
- **THEN** they return the same release boundary, version classification, and completed issue set

#### Scenario: Attempting a competing release pull request

- **WHEN** the daily release job is enabled and implementation requests `open-release`
- **THEN** the Host rejects the request without creating a branch or pull request

#### Scenario: An existing release pull request is pending

- **WHEN** daily release planning finds an open competing release pull request, including when the release window is empty
- **THEN** the plan reports that pull request and the task defers publication until the competing release is resolved

### Requirement: Deterministic semantic version selection

The Host SHALL select the next version using the strongest applicable classification in the release window. Compatible maintenance changes SHALL produce a patch. Compatible new features SHALL produce a minor. Removed capabilities, removed requirements, explicit breaking changes, and unresolved compatibility concerns SHALL block automatic publication for owner review.

#### Scenario: Documentation and internal tests are the only changes

- **WHEN** the release window contains only documentation or internal test changes after version `6.1.0`
- **THEN** the planner selects `6.1.1`

#### Scenario: Compatible dependency maintenance is in the window

- **WHEN** the unreleased window contains only merged compatible dependency update commits after version `6.1.0`
- **THEN** the shared planner includes those commits and selects `6.1.1` as compatible maintenance
- **AND** an implementation release request alone opens no managed release pull request for that dependency-only window
- **AND** an enabled daily release job may prepare the patch release

#### Scenario: Dependency maintenance accompanies a feature

- **WHEN** the unreleased window contains merged compatible dependency updates and a substantive new capability
- **THEN** the shared planner uses the strongest classification and selects the next minor version

#### Scenario: A compatible feature accompanies maintenance changes

- **WHEN** the release window contains a substantive new capability and maintenance changes after version `6.1.0`
- **THEN** the planner selects `6.2.0`

#### Scenario: A breaking change accompanies a feature

- **WHEN** the release window contains a removed requirement and a new capability
- **THEN** the planner blocks publication and recommends owner review for a major release
- **AND** no automatic major version is prepared

#### Scenario: An empty capability template is present

- **WHEN** an otherwise maintenance-only release contains an empty new-capabilities template
- **THEN** the template does not raise the release classification to minor

### Requirement: Completed issue attribution

Release planning, preparation, notes, and CI closeout SHALL share the archived-proposal issue collector. It SHALL deduplicate standalone `Fixes` directives in the release window, ignore `Refs` and incidental mentions, and exclude `wontfix` and `invalid` issues from eligible completion. Known completed implementations missing canonical attribution SHALL block preparation.

#### Scenario: Extracting completed issues

- **WHEN** archived proposals contain repeated completion directives, reference directives, and incidental issue mentions
- **THEN** each eligible completed issue appears once
- **AND** reference-only issues are excluded

#### Scenario: A completed implementation lacks canonical attribution

- **WHEN** a known completed implementation identifies an issue absent from the archived completion directives
- **THEN** release preparation stops with an attribution discrepancy

#### Scenario: Changes have no associated issues

- **WHEN** eligible changes have no associated issues
- **THEN** the changes remain eligible for release
- **AND** the completed issue set may be empty

### Requirement: Pinned release exclusions

Preparation SHALL pin excluded issue numbers in the automated release commit metadata as `Release-Excluded-Issues` so CI can reconstruct the exact eligible set from the shared `T..H` range.

#### Scenario: Preparation pins excluded issues

- **WHEN** an archived proposal completes an issue carrying `wontfix` or `invalid` during planning
- **THEN** the issue is excluded from the eligible completed links
- **AND** its number is recorded in the `Release-Excluded-Issues` release commit metadata

### Requirement: Prepared release notes

Each automated release SHALL include tracked `docs/release-notes/v<V>.md` with a substantive English summary, eligible completed-issue links, and a comparison link. The skill SHALL supply only plain-text summary text. The Host SHALL be the sole generator of document structure and links, strip or reject summary Markdown, HTML, links, and autolinks, and validate the entire document against the canonical rendering for the planned evidence.

#### Scenario: Preparing notes from mixed changes

- **WHEN** the release window includes archived changes, merged pull requests, and direct commits
- **THEN** the notes describe the relevant changes from all contribution paths
- **AND** the completed issue links agree with the canonical issue set

#### Scenario: Notes omit an eligible completed issue

- **WHEN** proposed release notes omit an eligible completed issue
- **THEN** the Host rejects or corrects the notes before accepting the release tree

#### Scenario: Notes hide or add issue links

- **WHEN** proposed notes prefix raw HTML before the version heading or add a duplicate section carrying a foreign issue link
- **THEN** the Host rejects the notes before preparation
- **AND** CI refuses publication of a commit carrying such notes

#### Scenario: Notes deviate from the canonical layout

- **WHEN** proposed notes add summary headings or setext underlines, thematic breaks, lists, code blocks, raw HTML, Markdown links, autolinks, bare URLs or `www.` hosts, an unexpected section, or a foreign, absent, or misplaced issue link
- **THEN** the Host rejects the notes before preparation
- **AND** CI refuses publication of a commit carrying such notes

### Requirement: Product-name runs in release summaries

The Host and CI SHALL exclude every maximal sequence of two or more consecutive capitalized Latin words separated only by whitespace from the prose count. All-uppercase abbreviations SHALL break such runs. No leading verb or function word SHALL be exempt from exclusion. An isolated capitalized word SHALL count as prose regardless of its position in the sentence.

#### Scenario: A product-name run begins with a verb or function word

- **WHEN** a summary contains `Added Windows Server`, `Open WebUI`, `The Windows Server`, or `Our Windows Server`
- **THEN** the Host and CI exclude every word in the respective run from the prose count
- **AND** the first word remains excluded even at the beginning of a sentence

#### Scenario: An abbreviation interrupts a product-name run

- **WHEN** a summary contains `Fixed CSV export.`
- **THEN** `CSV` does not form a product-name run with `Fixed`
- **AND** the Host and CI count `Fixed` and `export` as common English prose words

### Requirement: Substantive English release summaries

The Host and CI SHALL resolve known HTML entities and ignore HTML, Markdown syntax, URLs, invisible text, and unresolved entity names when evaluating visible prose. A summary SHALL pass the substantive English prose check if and only if the words outside product-name runs include at least two common English words, at least one of which is lowercase and not a function word. Non-Latin letters SHALL NOT add or remove counted English words.

#### Scenario: Summary is not substantive English

- **WHEN** prepared notes carry only HTML entities that yield no substantive prose, unresolved named entities, invisible text, product names, or a non-English sentence whose Latin words are only product names
- **THEN** the Host rejects the notes before preparation
- **AND** CI refuses publication and recovery of a commit carrying such notes

#### Scenario: Product names leave only one common English word

- **WHEN** the summary is `Windows Server update.`, `Process Explorer update.`, `Open WebUI support.`, `Updates Publisher support.`, or `Advanced Installer update.`
- **THEN** fewer than two common English words remain outside product-name runs
- **AND** the Host and CI reject the summary

#### Scenario: A leading verb directly precedes a product name

- **WHEN** the summary is `Added Windows Server support.`, `Updating Windows Server works.`, `Enable Windows Server support.`, `Fix Microsoft Excel export.`, or `Restore Windows Server support.`
- **THEN** the leading verb belongs to the product-name run
- **AND** the Host and CI reject the summary because only one common English word remains outside the run

#### Scenario: Common English words lack lowercase substantive content

- **WHEN** the summary is `Windows. Word. pnpm.` or otherwise contains common English words outside product-name runs but no lowercase common non-function word outside those runs
- **THEN** the Host and CI reject the summary

#### Scenario: Isolated capitalized words count regardless of sentence position

- **WHEN** the summary is `CSV Export works.`, `Windows (CSV export).`, or `CSV export (Windows).`
- **THEN** the Host and CI count every remaining isolated capitalized English word outside product-name runs as prose
- **AND** the Host and CI accept the summary as substantive English prose

#### Scenario: Foreign letters do not reduce valid English prose

- **WHEN** the summary is `Fixed export for «КонсультантПлюс».`
- **THEN** the Host and CI evaluate only the common English words and the lowercase common non-function word outside product-name runs
- **AND** the Host and CI accept the summary as substantive English prose

#### Scenario: Summary contains sufficient English prose outside product-name runs

- **WHEN** the summary is `Windows Server update fixes export.`, `The Windows Server installer works.`, `Our Windows Server tests succeeded.`, or `Fixed export.`
- **THEN** at least two common English words and at least one lowercase non-function word remain outside product-name runs
- **AND** the Host and CI accept the summary as substantive English prose

#### Scenario: Summary draft carries Markdown or automatic links

- **WHEN** a summary draft carries block Markdown, HTML, or automatic links and no other prohibited content
- **THEN** the Host strips the markup and URLs and evaluates the remaining visible plain text against the substantive English prose requirement
- **AND** the Host rejects the draft if the remaining prose fails that requirement
- **AND** CI accepts the canonical plain-text notes when the remaining prose passes and refuses a tracked document carrying the markup or links
#### Scenario: Canonical notes are accepted

- **WHEN** the Host renders the planned evidence and English summary into the canonical notes document
- **THEN** the Host and CI accept the exact document with only the Host-generated issue and comparison links

### Requirement: CI validation of release notes

CI SHALL enforce the same structure, summary, and link rules before publication and recovery. CI SHALL derive the canonical archived-proposal issues from the shared `Release-Base..Release-Head` range and subtract the pinned `Release-Excluded-Issues` recorded at preparation.

#### Scenario: CI enforces the exact canonical issue links

- **WHEN** an automated release commit's tracked notes omit an eligible completed issue link or replace it with another same-repository or foreign issue link
- **THEN** CI refuses normal publication and recovery of that commit
- **AND** CI accepts notes linking exactly the archived-proposal issues of `Release-Base..Release-Head` minus the pinned exclusions

### Requirement: Deterministic release inventory entries

Inventory titles and subjects SHALL be reduced to one safe plain-text line; when sanitization leaves nothing, the entry SHALL render deterministically as a bare pull-request number line or bare commit SHA line without a trailing placeholder, and the Host and CI validators SHALL accept that canonical form.

#### Scenario: Pull-request title is only a URL

- **WHEN** a merged pull request title consists only of a URL or other content that sanitizes to nothing
- **THEN** the Host renders its deterministic bare `- #<number>` inventory entry without a trailing placeholder
- **AND** the Host and CI accept the canonical notes document

### Requirement: Isolated release preparation

Release preparation SHALL use the dedicated automation checkout and existing checkout lock for HEAD and index mutations. It SHALL start from the pinned remote head, require a clean checkout, preserve the owner's working copy, and defer builds that would interrupt an active review.

#### Scenario: The automation checkout is occupied

- **WHEN** another backlog operation holds the checkout lock
- **THEN** release preparation waits or defers without modifying the occupied checkout

#### Scenario: A live review would be interrupted

- **WHEN** preparing a release would rebuild code used by an active review
- **THEN** preparation defers until the build can run safely

### Requirement: Exclusive release notes file

Release preparation SHALL create the notes file exclusively, refuse an existing or altered notes file without overwriting it, and form the tree only from notes bytes matching the Host-canonical content.

#### Scenario: A foreign notes draft appears at the target path

- **WHEN** a foreign draft appears at the release notes path after the clean preflight
- **THEN** preparation refuses without overwriting or claiming that file
- **AND** the foreign text is preserved

#### Scenario: Notes bytes change during preparation

- **WHEN** the notes content differs from the Host-canonical bytes when ownership is captured
- **THEN** preparation aborts before tree formation
- **AND** the altered file is not claimed as own and is preserved

### Requirement: Approved vendored runtime dependency outputs

Approved vendored runtime dependency outputs SHALL be derived from the installed dependency composition and content, not a generic extension allowlist; unconfirmed dependency paths SHALL never enter owned content.

#### Scenario: A foreign dependency file appears under the vendored tree

- **WHEN** an untracked file such as `packages/setup/node_modules/yaml/debug.js` appears that no installed dependency package provides
- **THEN** preparation refuses the tree as unexpected
- **AND** the foreign file is preserved and never recorded as owned

#### Scenario: A generated dependency output matches its installed package

- **WHEN** release preparation regenerates a vendored dependency file whose bytes match the installed dependency content
- **THEN** the output is approved and confirmed as own

### Requirement: Preparation ownership proof

Ownership SHALL be proven from the pinned head and selected version: version manifests and the lockfile by their exact version transforms, release notes by exact Host-written content, and vendored runtime dependency outputs by matching the installed dependency content. A modified generated output without an independently proven expectation from the planned head SHALL be refused and preserved rather than restored or deleted.

#### Scenario: A foreign edit appears during preparation

- **WHEN** preparation detects a change in an approved path that is not its own confirmed content
- **THEN** the Host refuses the prepared tree
- **AND** cleanup preserves that foreign edit in the working tree

#### Scenario: A generated output differs from its expected content

- **WHEN** preparation detects a modified generated output that does not match the deterministic expectation derived from the planned head and selected version
- **THEN** the Host refuses the prepared tree
- **AND** cleanup preserves the file in the working tree without restoring or deleting it

### Requirement: Failed preparation cleanup

Failed cleanup SHALL restore only content confirmed as its own preparation in both the index and worktree and SHALL preserve detected foreign edits for reconciliation.

#### Scenario: A release commit is refused after notes are staged

- **WHEN** the guarded release commit fails after the Host staged the prepared files
- **THEN** cleanup restores the index and worktree relative to the planned head for its own confirmed files
- **AND** the checkout is clean for the next preparation

### Requirement: Complete local release gate

The Host SHALL prepare one version across all packages using the repository release procedure. Before publication it SHALL pass the complete local release gate, generated-output checks, review checks, composition and installer validation, isolated dogfood, and issue-close preview. The Host SHALL reject unexpected file changes and bind successful validation to the prepared commit.

#### Scenario: All release checks pass

- **WHEN** the prepared tree passes the complete gate and contains only approved release changes
- **THEN** the Host creates one release commit whose sole parent is the planned remote head
- **AND** the validated tree is bound to that commit

#### Scenario: Local validation fails

- **WHEN** any mandatory release check fails
- **THEN** the release commit is not published
- **AND** the failed check is recorded in the release report

#### Scenario: Preparation introduces unexpected files

- **WHEN** preparation changes files outside the approved release output set
- **THEN** the Host refuses publication

### Requirement: Long release command timeout

Release preparation and every gate command SHALL use a long wall-clock timeout that covers a full validation pass at the configured test pool rather than the two-minute default, while preserving caller cancellation and reporting a genuinely timed-out process as a failed stage.

#### Scenario: Full validation exceeds the default command timeout

- **WHEN** the prepared tree passes the complete gate and `pnpm validate` runs longer than two minutes
- **THEN** the command runs under the long release timeout bound and can finish successfully
- **AND** the Host creates the release commit with the validated tree

#### Scenario: A gate process is genuinely hung

- **WHEN** a release preparation or gate process is killed at the long release timeout bound
- **THEN** the process result is reported as a failed stage
- **AND** no release commit is created and its prepared tree is cleaned up

### Requirement: Guarded GitHub App publication

The Host SHALL publish only the validated release commit through an authenticated GitHub App fast-forward push to `refs/heads/main`. It SHALL verify the enabled state, expected remote parent, prepared tree, and confirmed absence of the target GitHub Release (including drafts) immediately before publication from the complete paginated GitHub Releases list of the confirmed push repository. Owner credentials and forced updates SHALL be prohibited.

#### Scenario: Publishing a validated release

- **WHEN** all publication guards pass and the remote head matches the planned parent
- **THEN** the Host pushes the prepared commit through the GitHub App identity
- **AND** it does not push a tag

#### Scenario: Remote main advances during preparation

- **WHEN** the remote head differs from the planned parent before or during publication
- **THEN** the stale release commit is not published
- **AND** a replacement plan requires preparation and validation against the new head

#### Scenario: The prepared tree changes after validation

- **WHEN** the proposed publication commit differs from the validated commit or tree
- **THEN** publication is rejected

#### Scenario: Complete Releases list confirms the target is missing

- **WHEN** the complete paginated Releases list for the confirmed repository contains no published Release or draft for the target version
- **THEN** publication proceeds only if every other guard passes
- **AND** a draft of another version does not block publication

### Requirement: Unconfirmed release availability blocks publication

A failed, timed-out, incomplete, or malformed list response, a repository access error, CLI `release not found` output by itself, or an existing published Release or draft for the target version SHALL reject publication without pushing and preserve the recorded phase and state.

#### Scenario: Target GitHub Release availability is uncertain or already drafted

- **WHEN** the Releases list lookup fails (including repository access errors), times out, returns an incomplete or malformed response, a CLI lookup returns only the ambiguous `release not found` result, or the list contains an existing published Release or draft for the target version
- **THEN** publication is rejected without pushing
- **AND** the recorded release phase and state remain unchanged

### Requirement: Release kill switch

The release job enabled flag SHALL control new automated release initiation. The Host SHALL check the flag at task entry and immediately before push. Disabling the job SHALL prevent new publication while preserving observation and recovery of a previously accepted release. A publication cancelled before the push executes SHALL restore the previous attempt timestamp so a later accepted push does not inherit an earlier pending clock.

#### Scenario: Disabling a prepared release

- **WHEN** the owner disables the release job after preparation and before push
- **THEN** the Host refuses to publish the prepared commit

#### Scenario: Disabling after a successful push

- **WHEN** the owner disables the release job after GitHub has accepted a release commit
- **THEN** the existing CI run may complete
- **AND** no subsequent automated release is initiated

#### Scenario: Disabling before push and publishing later

- **WHEN** the owner disables the release job immediately before push and later re-enables it for a successful publication
- **THEN** the cancelled attempt advances no push timestamp
- **AND** the new CI run is observed for the full two-hour threshold

### Requirement: GitHub Actions release ownership

The existing release workflow SHALL remain the sole automated publisher of tags, Pages, and GitHub Releases. Automated publication SHALL verify the version-changing commit, prepared notes, and intended SHA. It SHALL consume the tracked notes file and preserve the existing manual release fallback.

#### Scenario: Publishing an automated release

- **WHEN** the automated release commit passes the CI gate
- **THEN** the workflow publishes the release on the intended commit using its tracked release notes

#### Scenario: A subsequent ordinary push arrives

- **WHEN** an ordinary push carries an automated release version whose publication is still pending
- **THEN** that push cannot publish the automated version on a different commit

#### Scenario: Automated notes are missing

- **WHEN** the automated release commit lacks its expected release notes file
- **THEN** the workflow refuses publication

#### Scenario: A manual release has no prepared notes

- **WHEN** a valid manual release uses the existing generated-notes path
- **THEN** the workflow preserves that publication behavior

### Requirement: CI-owned issue closure

The existing CI `close-issues` job SHALL own automated issue closure after successful publication and confirmation of the GitHub Release. It SHALL close eligible open issues as completed, preserve comment-marker idempotency, and skip closed, `wontfix`, and `invalid` issues. Harness SHALL verify the outcome without independently closing issues.

#### Scenario: Successful release closeout

- **WHEN** a release is published with eligible open issues
- **THEN** CI posts the release reference once per eligible issue and closes each as completed

#### Scenario: Publication fails

- **WHEN** publication fails or the expected GitHub Release is absent
- **THEN** automated issue closure does not run

#### Scenario: Closeout resumes after commenting

- **WHEN** an interrupted closeout has already posted its marked comment on an otherwise eligible open issue
- **THEN** the resumed closeout completes the outstanding closure without posting another comment

#### Scenario: An issue is excluded before closeout

- **WHEN** an issue is already closed or carries `wontfix` or `invalid` at closeout time
- **THEN** CI skips that issue without reopening or commenting on it

### Requirement: Durable release recovery

The automation SHALL persist recoverable release state under `.dsh/backlog/release/state.json` and reconcile remote evidence before initiating another release. Interrupted execution, uncertain push outcomes, missing local state, and partial publication SHALL not produce duplicate version bumps, releases, or comments. Persisted state and reports SHALL redact authentication header values, including values embedded in structured, quoted, or escaped JSON diagnostics.

#### Scenario: The task loses the push response

- **WHEN** the task restarts after GitHub accepted the release commit but before the push result was recorded
- **THEN** it discovers the existing commit and resumes observation without another push

#### Scenario: Local release state is missing

- **WHEN** local state is unavailable and remote evidence identifies an unfinished release
- **THEN** automation reconstructs the pending release state before considering a new version

#### Scenario: A scheduled plan finds a release accepted remotely while local state is missing

- **WHEN** a scheduled plan is blocked and local release state is missing
- **AND** remote evidence identifies an unfinished release
- **THEN** automation reconstructs and reconciles that release first
- **AND** it persists a new plan block only when no release requires reconciliation

#### Scenario: A recovered release reaches the two-hour threshold after a phase change

- **WHEN** local state is missing and an accepted release is first observed in `ci_pending`
- **AND** a later reconciliation observes `closing_issues` exactly two hours after that observation
- **THEN** the publication deadline remains anchored at the first confirmed observation
- **AND** an escalation incident is recorded

#### Scenario: A completed release has a reopened issue

- **WHEN** a release has completed and an eligible released issue is reopened later
- **THEN** reconciliation keeps the release completed
- **AND** the reopened issue does not block the next daily release

#### Scenario: A completed release has a reopened issue while local state is missing

- **WHEN** local release state is unavailable
- **AND** remote evidence confirms a successful release workflow or a successful `close-issues` recovery dispatch for the original release commit
- **AND** a released issue is open again
- **THEN** reconciliation records the release as completed
- **AND** it reports no `close-issues` recovery stage for that release
- **AND** the reopened issue does not block the next daily release

#### Scenario: A confirmed recovery dispatch supersedes an original failed run

- **WHEN** the original release workflow push run failed
- **AND** a later successful `workflow_dispatch` is confirmed by its run name for the original release SHA and a verified stage
- **THEN** status reconciles issue completion instead of keeping the failure
- **AND** an ordinary validation-only dispatch, an earlier recovery run, or any unconfirmed failure still escalates immediately

#### Scenario: An ordinary validation-only dispatch does not clear an original failure

- **WHEN** the original release workflow push run failed
- **AND** a later successful manual `workflow_dispatch` validates the same SHA without `resume_sha` or a recovery run name
- **THEN** status keeps the failed phase and escalates
- **AND** it does not reconcile or complete the release as if recovery succeeded

#### Scenario: A tag exists without its release

- **WHEN** the expected tag points to the intended release commit and its GitHub Release is missing
- **THEN** recovery resumes the missing publication stage through the verified CI path
- **AND** it preserves the existing tag

#### Scenario: Publication fails before the tag

- **WHEN** an accepted release commit's workflow fails before the expected tag and GitHub Release exist
- **THEN** status records the failure with the `publish` recovery stage
- **AND** a verified `workflow_dispatch` with the original release commit and `resume_stage=publish` resumes publication without another version bump, replacement commit, or moved tag

#### Scenario: An existing tag conflicts with the release plan

- **WHEN** the target tag points to a different commit
- **THEN** recovery blocks further publication and records an incident

#### Scenario: Release publication succeeded but closeout failed

- **WHEN** the GitHub Release exists and CI issue closure is incomplete
- **THEN** recovery targets the outstanding closeout stage
- **AND** it does not create another version or release

#### Scenario: Push refusal carries structured authentication diagnostics

- **WHEN** a refused push reports a synthetic JSON diagnostic containing an `Authorization` header with a Basic value
- **THEN** persisted state and reports replace the value with a redaction marker
- **AND** the raw authentication value is absent from both files

### Requirement: Persisted closeout status

The release workflow SHALL persist the closeout outcome for the original release SHA as a GitHub commit status with context `dsh-studio/closeout`, recording failure when the `close-issues` job fails and success when it completes. Host and CI SHALL read all pages of the status history for that context: any recorded success SHALL make completion irreversible and keep a completed release completed when an eligible issue is reopened, even if later failure statuses or skipped recoveries follow.

#### Scenario: Persisted closeout success survives a vanished push run

- **WHEN** a failed original push run recorded a closeout failure boundary
- **AND** a later recovery completed closeout and recorded success
- **AND** an even later recovery or original-job rerun failed or skipped closeout and an eligible released issue was reopened
- **AND** the original failed push run is no longer listed
- **THEN** Host and CI keep the release completed
- **AND** they do not close or comment on the reopened issue again
- **AND** the next daily release is not blocked by the completed release

### Requirement: Closeout failure boundary ordering

Until a success status is recorded, the newest failed closeout status SHALL supply the boundary and restrict accepted recovery evidence to runs strictly after it even when the original failed push run is no longer listed.

#### Scenario: A recorded success is irreversible

- **WHEN** an older recovery completed closeout and recorded success
- **AND** a later rerun of the original closeout job or a later recovery failed or skipped closeout
- **AND** local state is missing and an eligible released issue is reopened
- **THEN** Host and CI keep the release completed
- **AND** they do not close or comment on the reopened issue again
- **AND** the next daily release is not blocked

### Requirement: Ambiguous recovery history

Without a visible original run or persisted status boundary, the newest verified recovery dispatch decides. An older confirmed success followed only by skipped closeout SHALL be treated as ambiguous and SHALL NOT re-close an already released or reopened issue, including an issue originally closed without a closeout comment, while a genuinely interrupted closeout after its marked comment may still close without a second comment.

#### Scenario: Ambiguous history does not re-close a reopened issue

- **WHEN** no push run or persisted status boundary is visible
- **AND** an older recovery confirmed closeout and a newer recovery skipped closeout
- **AND** an eligible released issue is open again with its release marker
- **THEN** closeout does not call issue close or post another comment

#### Scenario: Ambiguous history protects an originally closed unmarked issue

- **WHEN** an eligible issue was originally closed without a release comment and later reopened
- **AND** recovery history is ambiguous without a visible push run or persisted status boundary
- **THEN** closeout does not comment on or close that issue
#### Scenario: Interrupted closeout finishes after its comment

- **WHEN** closeout posted its marked comment and stopped before closing an eligible issue
- **AND** no confirmed older recovery success makes the history ambiguous
- **THEN** resumed closeout closes the issue without posting a second comment

#### Scenario: A persisted failure boundary rejects stale recovery success

- **WHEN** a failed original push run recorded a closeout failure boundary
- **AND** an older recovery success predates that boundary
- **AND** a recovery after the boundary skipped closeout
- **AND** the original failed push run is no longer listed
- **THEN** Host and CI do not treat the older recovery success as completion
- **AND** a genuinely interrupted closeout can still finish after its marked comment without posting a second comment

### Requirement: Release monitoring and single escalation

The existing monitor SHALL reconcile unfinished releases through `backlog_release status`. Explicit failures, inconsistent release state, blocked compatibility decisions, and publication pending for two hours SHALL produce at most one escalation issue per unresolved incident. Repeated observations SHALL reuse the same incident identity. Concurrent observations SHALL serialize incident creation under a lock bound covering slow GitHub searches and creates.

#### Scenario: A release becomes stuck

- **WHEN** publication remains unfinished for two hours
- **THEN** the monitor records an incident and creates one escalation issue with available recovery evidence

#### Scenario: Repeated checks observe the same failure

- **WHEN** later monitor or daily runs observe the unresolved incident
- **THEN** they reuse the existing escalation
- **AND** no duplicate escalation issue or repetitive comment is created

#### Scenario: Escalation publication is interrupted

- **WHEN** the result of creating an escalation issue is uncertain
- **THEN** the next attempt checks the stable incident marker before creating another issue

#### Scenario: Concurrent checks meet a slow GitHub response

- **WHEN** two simultaneous status observations of the same blocked release wait on a GitHub issue search longer than five seconds
- **THEN** the incident is created once
- **AND** both observations reuse the same escalation issue

### Requirement: Explicit single-machine activation

The release scheduler SHALL remain disabled until explicitly enabled on the owner's designated single machine. Activation SHALL follow prerequisite backlog automation verification and resolution of issue #55. Existing installations SHALL retain their current scheduling behavior until explicitly configured.

#### Scenario: Upgrading an existing installation

- **WHEN** an installation receives the new release capability without an explicit release override
- **THEN** daily release initiation remains disabled

#### Scenario: Activating the designated scheduler

- **WHEN** prerequisite verification is complete and the owner enables the release job on the designated machine
- **THEN** bootstrap or sync registers the daily release task there
