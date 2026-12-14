# Spec Delta

## MODIFIED Requirements

### Requirement: Job registry

The machine-local `.dsh/backlog.json` registry SHALL define each job by its id, kind (`proposal`,
`discovery`, `implementation`, or `monitor`), skill, enabled flag, recurrence rule, and applicable
publication or execution limits. The registry SHALL contain exactly one entry of kind `monitor`. A new
job SHALL require one configuration entry and one skill. The scheduler, publisher, and monitor MUST NOT
require changes for each new job of a supported kind.

The registry SHALL retain the existing job ids, tracker selection, GitHub App settings, label map, and
discovery publication caps. Configuration entries SHALL override the shipped defaults by job id. An
omitted job SHALL retain its defaults. A running job SHALL keep the configuration with which it started.

The default proposal job SHALL run daily at 03:30 UTC, exploratory discovery at 02:00 UTC, refactoring
discovery at 02:30 UTC, and implementation at 05:00 UTC. The retrospective SHALL default to 01:00 UTC
daily and remain disabled until enabled by the owner. The monitor SHALL default to every 30 minutes.

The exploratory, refactoring, and retrospective discovery jobs SHALL each default to a publication cap
of three issues.

The registry SHALL include `performance-tuning` of kind `discovery` with skill
`backlog-performance-tuning`, disabled by default, with recurrence
`DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY` and cap 1. Its one-finding-per-window rule SHALL remain
effective independently of the configured new-issue cap.

The performance discovery job SHALL pass `performance-optimization` as a draft label. The existing
registry label map SHALL remain unchanged. An enabled performance job SHALL require that label and its
investigation tools before publication, and SHALL stop with the configuration as the remedy when the
configured approval label equals the required label. A missing prerequisite SHALL identify the remedy
without preventing unrelated disabled jobs from remaining inactive.

The registry SHALL accept existing configurations containing proposal or implementation `cap` values
without using those values to restrict the number of changes. Persistent issue tasks SHALL have separate
ownership records and MUST NOT require an entry in the configured job registry.

#### Scenario: A new discovery job is a configuration entry

- **WHEN** the owner adds a discovery job with its skill, recurrence rule, and publication cap
- **THEN** the bootstrap creates its task and the other jobs are unchanged

#### Scenario: A partial configuration overrides the defaults

- **WHEN** the owner changes the recurrence rule of an existing job and omits the other jobs
- **THEN** the configured job uses the new recurrence rule and the omitted jobs retain their defaults

#### Scenario: An unknown kind is refused

- **WHEN** the configuration names a kind outside the four supported kinds
- **THEN** the loader stops with the offending key and the accepted kinds

#### Scenario: The registry requires one monitor entry

- **WHEN** a registry contains no monitor entry or more than one monitor entry
- **THEN** the loader refuses the configuration and identifies the monitor requirement

#### Scenario: A disabled job creates no task and removes its old task

- **WHEN** a job is disabled before bootstrap or disabled before a sync with a task already present
- **THEN** no task runs for it and the sync removes or disables its old task

#### Scenario: Legacy change caps do not limit selection

- **WHEN** an existing registry sets the proposal cap to one and the implementation cap to two
- **THEN** both jobs consider every eligible change and the configured discovery publication caps remain
  in effect

#### Scenario: Issue participation does not expand the registry

- **WHEN** several issues enter the label-driven lifecycle
- **THEN** the Host creates their persistent issue tasks without adding configured jobs or additional
  monitor entries

#### Scenario: Performance discovery is opt-in

- **WHEN** the owner bootstraps a registry that omits `performance-tuning`
- **THEN** its disabled default creates no performance task and the existing discovery defaults are
  preserved

#### Scenario: Performance discovery is enabled

- **WHEN** the owner enables `performance-tuning` with the default recurrence and runs bootstrap
- **THEN** exactly one `Backlog: performance-tuning` task is created for 03:00 UTC daily with
  `target: new`, the automation checkout, the registered skill, and its private main-project context

#### Scenario: Performance discovery is synchronized

- **WHEN** the owner changes the performance recurrence or disables the job and runs sync
- **THEN** sync updates or removes its owned task without changing persistent issue tasks or other
  schedules

#### Scenario: A performance prerequisite is missing

- **WHEN** the enabled performance job lacks the required label, evidence tool, or exploration skill
- **THEN** the affected operation stops before publication with a remedy and no performance issue is
  created

#### Scenario: Performance does not extend the registry label map

- **WHEN** the owner supplies an unsupported performance-specific label configuration key
- **THEN** the registry refuses the unknown key and identifies its location

### Requirement: Discovery jobs

The exploratory discovery job SHALL run the existing bounded exploration method read-only, record
reproduction evidence and a P0-P3 severity, and file at most the configured number of issues labeled
`exploratory testing` with a configured `priority:` label.

The refactoring discovery job SHALL run the existing read-only audit, rank candidate paths with their
evidence, risk, and proposed class, and file at most the configured number of issues labeled `refactoring`.

The performance discovery job SHALL invoke `backlog-performance-tuning` in a fresh scheduled session
and use the installed `openspec-explore` method for its read-only investigation. It SHALL use the bound
main project as the evidence source, exclude its own research activity, and retain its private state in
the automation checkout.

Performance discovery SHALL rank recoverable owner waiting time across the engineering cycle,
distinguish confirmed and estimated selection, and report engineering and resource impacts separately.

It SHALL select at most one public finding per fixed observation window. It SHALL prefer a verified
optimization, permit a qualifying measurement gap when no optimization is eligible, and retain a
private report without publication when neither qualifies.

Performance discovery SHALL publish through `backlog_publish` with the `performance-optimization`
draft label. A canonical issue update, including a reopen with its occurrence comment, SHALL consume
the same window allowance as a new issue. A replay MUST NOT create another finding.

The exploratory, refactoring, and performance jobs SHALL retain their timeboxes and publish through
the Host publisher. None of these jobs SHALL modify the working tree or index, create an OpenSpec
change, implement a fix, or set an owner request or approval label. The interactive methods' user
gates SHALL remain in effect for the fix phase.

#### Scenario: A bug becomes an issue

- **WHEN** an exploratory session reproduces a defect
- **THEN** the publisher files one issue with the reproduction, severity, exploratory label, and priority
  label

#### Scenario: A refactoring candidate becomes an issue

- **WHEN** the read-only audit ranks one candidate highest
- **THEN** the publisher files one issue with the evidence, risk, proposed class, and refactoring label

#### Scenario: Discovery writes no code

- **WHEN** an exploratory, refactoring, or performance discovery job completes
- **THEN** the working tree, index, and OpenSpec change set are unchanged

#### Scenario: The issue cap applies

- **WHEN** findings exceed the configured discovery publication cap
- **THEN** the extra findings are reported privately and create no issue

#### Scenario: Issue-specific exploration has a separate purpose

- **WHEN** several owner-requested explorations run alongside nightly exploratory discovery
- **THEN** their reports appear on the existing issues and the nightly discovery cap remains available
  for its own findings

#### Scenario: A verified performance candidate becomes an issue

- **WHEN** the performance job establishes a publishable optimization with the highest eligible owner
  impact
- **THEN** the publisher creates or updates one app-authored issue labeled `performance-optimization`
  with its evidence, selection basis, reproduction, and acceptance criteria

#### Scenario: A measurement gap is the only eligible finding

- **WHEN** no optimization qualifies and a measured costly scenario has a specific blocking measurement
  gap
- **THEN** the performance job selects one measurement finding using the same label and window allowance

#### Scenario: A performance recurrence consumes the allowance

- **WHEN** the selected performance leader receives a comment on its canonical issue
- **THEN** the job makes no second finding publication for that window even if the new-issue cap is unused

#### Scenario: A performance investigation finds no eligible candidate

- **WHEN** neither a verified optimization nor a qualifying measurement gap exists
- **THEN** the job completes with a private report and no GitHub write

#### Scenario: Performance discovery preserves other automation

- **WHEN** performance discovery runs alongside other discovery jobs and persistent issue sessions
- **THEN** their ownership records, publication allowances, review authority, and scheduling behavior
  remain independent

### Requirement: Issue publication and deduplication

The Host publisher SHALL create or update issues with the configured labels, a hidden stable marker, and a
stable fingerprint, authored by the app. Before a create it SHALL read open and closed issues with the
label, and on a match for a new unconfirmed occurrence it SHALL add one comment instead of creating a
duplicate. A confirmed occurrence and the reconciliation of a lost create MUST NOT add a comment. It SHALL
keep a deterministic cap per job, MUST NOT edit issue bodies or delete issues, and SHALL reject secrets,
machine paths, session quotes, and session identifiers in public content.

The publisher SHALL record an unfinished create before the external write and SHALL keep that record when
the outcome is indeterminate, so a retry reconciles the accepted create instead of duplicating a comment.
Only confirmation of the create or a complete labelled list that proves the issue absent SHALL clear the
record; an indeterminate result without that proof keeps it.

#### Scenario: A new finding creates one issue

- **WHEN** no issue carries the finding fingerprint
- **THEN** the publisher creates one app-authored issue with the configured label and marker

#### Scenario: A new occurrence updates the canonical issue

- **WHEN** a new unconfirmed occurrence matches an open issue with the same fingerprint
- **THEN** the publisher adds one comment and creates no second issue

#### Scenario: A confirmed occurrence is not commented again

- **WHEN** the same occurrence is delivered again for an open issue after its comment was confirmed
- **THEN** the publisher adds no comment and creates no issue

#### Scenario: A closed recurrence reopens

- **WHEN** the canonical issue is closed and a new unconfirmed occurrence of the finding recurs
- **THEN** the publisher reopens it with one comment

#### Scenario: Private content blocks publication

- **WHEN** a draft contains a session identifier or an absolute machine path
- **THEN** no issue or comment is sent and the private report names the failed rule

#### Scenario: A lost answer is reconciled

- **WHEN** GitHub accepted the create and the command reported a non-zero exit
- **THEN** the retry confirms the existing issue, counts the create once, adds no comment, and the note is
  cleared only by that confirmation

#### Scenario: A complete absence check clears the note

- **WHEN** the create record is still pending and a complete labelled list proves the issue absent
- **THEN** the note is cleared and the next attempt creates normally with no stale record blocking it
