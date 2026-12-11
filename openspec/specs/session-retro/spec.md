# session-retro Specification

## Purpose
Turn evidence from completed repository sessions into durable, testable recommendations that prevent similar problems earlier in future work.

## Requirements

### Requirement: Opt-in weekly execution

The capability SHALL run only on invocation. It SHALL support an owner-created weekly Harness task that starts a fresh session in this repository. Installation and registration MUST NOT schedule work, scan sessions, or publish to GitHub.

#### Scenario: An installed setup remains idle

- **WHEN** the setup starts without a retro invocation
- **THEN** it starts no retrospective and makes no retro GitHub write

### Requirement: Completed workspace sessions enter consecutive windows

The run SHALL select completed sessions whose cwd resolves to this repository, including subagents, with last activity at or after the previous successful eligibility cutoff and strictly before run time minus 24 hours. The first run SHALL cover retained eligible history. Retries SHALL reuse the pending window.

#### Scenario: A session reaches the idle boundary

- **WHEN** a settled session is exactly 24 hours old at the first cutoff calculation and remains inactive
- **THEN** it is excluded from that run and included in the next window

#### Scenario: Parentage does not override workspace or completion

- **WHEN** a completed subagent has this repository as cwd, a sibling has a foreign cwd, and another session has an open turn
- **THEN** only the completed same-workspace subagent contributes evidence

### Requirement: Bounded evidence with explicit coverage

The Host SHALL deterministically reduce session-query data, review records, checkpoints, and change artifacts into one size-bounded digest. It MUST distinguish direct owner feedback from review and system events, exclude inherited duplicates, and report examined, empty, missing, unreadable, and truncated evidence by source. The agent MUST NOT receive full transcripts.

#### Scenario: Evidence expires during the retention period

- **WHEN** checkpoints remain readable, a linked review record is gone, and session examples exceed the digest limit
- **THEN** the digest preserves supported observations, identifies the missing review evidence and omitted examples, and stays within the limit

### Requirement: Recommendations identify an earlier intervention

One agent synthesis SHALL select process improvements supported by observed evidence. Each candidate MUST identify the downstream problem, the earliest feasible intervention, and a measurable acceptance condition. The run SHALL consolidate equivalent candidates, process existing matches, and create at most three new issues per window, including retries.

#### Scenario: Four new ideas and one recurrence qualify

- **WHEN** four distinct proposals have actionable evidence and a fifth candidate matches an existing issue
- **THEN** the run records the recurrence, creates at most the three highest-ranked new issues, and reports the remaining candidate privately

### Requirement: Deduplication precedes every create

Before creating an issue, the run SHALL check open and closed issues and their comments by hidden stable key and semantic match. It SHALL check active changes from `openspec list --json`, including scope and `Fixes #<n>` ownership. An existing match MUST use the canonical issue. Incomplete inventory or unresolved duplication MUST block creation.

#### Scenario: A comment identifies a closed duplicate

- **WHEN** a closed issue has a different title and its comment describes the same cause and intervention
- **THEN** the run uses that issue and creates no duplicate

#### Scenario: An active change owns the intervention

- **WHEN** an active change covers the candidate and identifies its matching issue through `Fixes #<n>`
- **THEN** the run posts one marked `tracked in <change>` comment on that issue for the window and creates no issue

#### Scenario: An owning change has no issue

- **WHEN** active work covers the idea but has no matching issue that can receive the comment
- **THEN** the run reports the owning change privately and creates no public destination

### Requirement: Published issues remain implementable

A new issue SHALL include What, Evidence, Proposed change, Acceptance, Environment, and a hidden stable key. The public issue MUST contain all implementation facts and reference only tracked repository-relative paths. After escalation the run SHALL read back the issue and relevant comments and verify the recommendation can be implemented and tested without local sessions or `.dsh` state.

#### Scenario: The local evidence has been removed

- **WHEN** an implementer has only the published issue and the tracked repository
- **THEN** they can identify the condition, affected component, proposed intervention, and acceptance check without recovering a session or review record

### Requirement: Exact public content passes a sanitizer

Before `gh issue create` or any retro comment, the run MUST validate the exact outgoing content, including titles and hidden markers. It MUST reject session quotes, session identifiers, absolute machine paths, foreign project names, credentials, tokens, and untracked path references. Failed validation or unverified public provenance MUST block that publication.

#### Scenario: Private data appears in a hidden marker

- **WHEN** an otherwise complete draft contains a session identifier in an HTML comment
- **THEN** no create or comment is sent, and the private diagnostic names the failed rule without reproducing the value

### Requirement: Distinct windows determine priority

The first observation SHALL open or match an issue labeled `retro`. A second distinct observation window SHALL add `retro:repeat` and one marked comment describing the new evidence. The third SHALL also add `retro:hot`. Each later recurrence SHALL contribute at most one comment per issue and window. Same-window retries MUST reconcile labels without duplicating comments.

#### Scenario: Several sessions report the same idea

- **WHEN** three sessions support one idea in its first window and the idea recurs in two later windows
- **THEN** it has one issue, one recurrence comment for each later window, `retro:repeat` after the second window, and `retro:hot` after the third

### Requirement: Quiet issues close and returning ideas reopen

After four consecutive fully evaluated windows without recurrence, the run SHALL close an open retro issue with one `retro:one-off` comment. A missed, failed, or insufficiently observed window MUST NOT count as a quiet observation. A later recurrence SHALL reopen the canonical issue with one marked evidence comment and apply its earned priority labels.

#### Scenario: A quiet idea returns

- **WHEN** four verified quiet windows close an issue and a later window independently supports it again
- **THEN** the same issue reopens with one new comment, and replaying that window preserves its comment count

### Requirement: Writes stay within the retrospective

The run SHALL publish only retro issues and their comments, issue labels, and open or closed state in `sergey-akhalkov/dsh-studio`. It MUST NOT create an OpenSpec change or draft, implement a recommendation, publish a report elsewhere, or maintain a local or Hindsight idea backlog. Private operational progress SHALL contain only data needed to resume and account for windows.

#### Scenario: No idea qualifies

- **WHEN** a run completes with no actionable candidate and no lifecycle action due
- **THEN** it records window completion privately and makes no public or tracked repository change
