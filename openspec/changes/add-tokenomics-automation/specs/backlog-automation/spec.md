# Spec Delta

## MODIFIED Requirements

### Requirement: Job registry

The machine-local `.dsh/backlog.json` registry SHALL define each job by its id, kind (`proposal`,
`discovery`, `implementation`, `monitor`, or `dependency-update`), skill, enabled flag, recurrence
rule, and applicable publication or execution limits. The registry SHALL contain exactly one entry
of kind `monitor`.
A new job SHALL require one configuration entry and one skill. The scheduler, publisher, and monitor
MUST NOT require changes for each new job of a supported kind.

The registry SHALL retain the existing job ids, tracker selection, GitHub App settings, label map, and
discovery publication caps. Configuration entries SHALL override the shipped defaults by job id. An
omitted job SHALL retain its defaults. A running job SHALL keep the configuration with which it started.

The default proposal job SHALL run daily at 03:30 UTC, exploratory discovery at 02:00 UTC, refactoring
discovery at 02:30 UTC, and implementation at 05:00 UTC. The retrospective SHALL default to 01:00 UTC
daily and remain disabled until enabled by the owner. The monitor SHALL default to every 30 minutes.

The exploratory, refactoring, and retrospective discovery jobs SHALL each default to a publication cap
of three issues.

The registry SHALL include `tokenomics` of kind `discovery` with skill `backlog-tokenomics`, disabled
by default, with recurrence `DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY` and cap 1. Its one-finding
limit per fixed observation window SHALL remain effective independently of the configured new-issue cap.

The tokenomics discovery job SHALL pass `tokenomics` as a draft label. The existing registry label
map and job keys SHALL remain unchanged. An enabled tokenomics job SHALL require the owner-provisioned
label, its investigation skill, the exploration method, the evidence tool, and the publisher before
publication.

A missing prerequisite SHALL identify one actionable remedy. A case-insensitive collision between the
configured approval label and `tokenomics` SHALL stop the affected operation with the registry
configuration as the remedy. The automation MUST NOT create the required label or substitute an
alternative publication label.

The optional tokenomics tariff configuration SHALL remain outside the backlog registry. Missing tariff
configuration SHALL permit resource-based investigation and MUST NOT prevent unrelated jobs from
operating.

Installation SHALL create no schedule. The setup SHALL preserve the disabled backlog row and its
activation restriction until issue #55 is closed. Tokenomics activation SHALL remain independent of
performance tuning and other optional discovery jobs.

The registry SHALL accept existing configurations containing proposal or implementation `cap` values
without using those values to restrict the number of changes. Persistent issue tasks SHALL have
separate ownership records and MUST NOT require an entry in the configured job registry.

#### Scenario: A new discovery job is a configuration entry

- **WHEN** the owner adds a discovery job with its skill, recurrence rule, and publication cap
- **THEN** the bootstrap creates its task and the other jobs are unchanged

#### Scenario: A partial configuration overrides the defaults

- **WHEN** the owner changes the recurrence rule of an existing job and omits the other jobs
- **THEN** the configured job uses the new recurrence rule and the omitted jobs retain their defaults

#### Scenario: A dependency job is a configuration entry

- **WHEN** the owner enables the existing `dependency-update` job with its skill and cap
- **THEN** the bootstrap creates its task and the other jobs are unchanged

#### Scenario: An unknown kind is refused

- **WHEN** the configuration names a kind outside the five supported kinds
- **THEN** the loader stops with the offending key and the accepted kinds

#### Scenario: The registry requires one monitor entry

- **WHEN** a registry contains no monitor entry or more than one monitor entry
- **THEN** the loader refuses the configuration and identifies the monitor requirement

#### Scenario: A disabled job creates no task and removes its old task

- **WHEN** a job is disabled before bootstrap or disabled before a sync with a task already present
- **THEN** no task runs for it and the sync removes or disables its old task

#### Scenario: Legacy change caps do not limit selection

- **WHEN** an existing registry sets the proposal cap to one and the implementation cap to two
- **THEN** both jobs consider every eligible change and the configured discovery publication caps
  remain in effect

#### Scenario: Issue participation does not expand the registry

- **WHEN** several issues enter the label-driven lifecycle
- **THEN** the Host creates their persistent issue tasks without adding configured jobs or additional
  monitor entries

#### Scenario: Tokenomics discovery is opt-in

- **WHEN** the owner bootstraps a registry that omits `tokenomics`
- **THEN** its disabled default creates no tokenomics task and preserves the existing discovery defaults

#### Scenario: Tokenomics discovery is enabled

- **WHEN** the activation restriction has been lifted, prerequisites are satisfied, and the owner
  enables `tokenomics` with its default recurrence and runs bootstrap
- **THEN** exactly one `Backlog: tokenomics` task is created for 04:00 UTC daily with a fresh-session
  target, the automation checkout, the registered skill, and its private main-project context

#### Scenario: Tokenomics bootstrap is repeated

- **WHEN** a registry with an existing owned tokenomics task is bootstrapped again
- **THEN** the existing task retains its ownership and no duplicate schedule is created

#### Scenario: Tokenomics discovery is synchronized

- **WHEN** the owner changes its recurrence or disables `tokenomics` and runs sync
- **THEN** sync updates or removes only the owned tokenomics task and preserves persistent issue
  tasks and unrelated schedules

#### Scenario: The backlog activation restriction remains in force

- **WHEN** the setup is installed while the activation restriction associated with issue #55 remains
  in force
- **THEN** the backlog row remains disabled and the tokenomics default introduces no scheduled task

#### Scenario: The tokenomics label is missing

- **WHEN** an enabled tokenomics job lacks the `tokenomics` label in the target repository
- **THEN** the affected operation stops with the owner provisioning remedy and creates neither a
  label nor a finding

#### Scenario: The tokenomics approval label collides

- **WHEN** the configured approval label equals `tokenomics` under case-insensitive comparison
- **THEN** the enabled operation stops with the configuration as the remedy before publication

#### Scenario: A tokenomics skill or tool is unavailable

- **WHEN** the enabled job lacks its skill, exploration method, evidence tool, or publisher
- **THEN** the affected operation stops with one remedy and no tokenomics finding is published

#### Scenario: The tokenomics job is disabled

- **WHEN** the registry disables tokenomics and its optional prerequisites are absent
- **THEN** tokenomics adds no prerequisite failure to unrelated enabled jobs

#### Scenario: Tokenomics does not extend the registry schema

- **WHEN** the owner supplies an unsupported tokenomics-specific label key, job key, or tariff key
  in `.dsh/backlog.json`
- **THEN** the registry rejects the unknown key and identifies its location

#### Scenario: Tariffs are unavailable

- **WHEN** the enabled investigation has no applicable machine-local tariff configuration
- **THEN** its existing prerequisites remain satisfied and resource-mode investigation is permitted

#### Scenario: The publication cap is overridden

- **WHEN** the owner configures a tokenomics new-issue cap above one
- **THEN** the job still permits at most one public finding per fixed observation window

### Requirement: Discovery jobs

The exploratory discovery job SHALL run the existing bounded exploration method read-only, record
reproduction evidence and a P0-P3 severity, and file at most the configured number of issues labeled
`exploratory testing` with a configured `priority:` label.

The refactoring discovery job SHALL run the existing read-only audit, rank candidate paths with their
evidence, risk, and proposed class, and file at most the configured number of issues labeled
`refactoring`.

The tokenomics discovery job SHALL invoke `backlog-tokenomics` in a fresh scheduled session and use
the installed `openspec-explore` method for its read-only investigation. It SHALL read the bound main
project, exclude research activity from normal workload evidence, and retain private operational state
in the automation checkout.

Tokenomics discovery SHALL evaluate the cost of obtaining verified engineering results using confirmed
charges, owner-tariff estimates, or native resource measurements. It SHALL preserve the measurement
basis, unsuccessful work, child-session attribution, and evidence coverage. It MUST NOT convert
incompatible units into a blended ranking.

Tokenomics discovery SHALL rank supported recoverable expenditure using current daily exposure and
comparable seven- to thirty-day effectiveness evidence. An optimization SHALL preserve completion
quality, required verification, speed, and owner autonomy.

The tokenomics job SHALL select at most one public finding per fixed observation window. It SHALL
prefer a verified optimization, permit an actionable measurement gap when no optimization qualifies,
and retain a private report without publication when neither qualifies.

Tokenomics discovery SHALL publish through `backlog_publish` with the `tokenomics` draft label.
A canonical issue update, including a reopen with its occurrence comment, SHALL consume the same
window allowance as a new issue. A repeated delivery MUST NOT create another finding.

The exploratory, refactoring, and tokenomics jobs SHALL retain their timeboxes and publish through
the Host publisher. None of these jobs SHALL modify tracked working-tree files or indexes, create an
OpenSpec change, implement a fix, or set an owner request or approval label. The interactive methods'
user gates SHALL remain in effect for the fix phase.

#### Scenario: A bug becomes an issue

- **WHEN** an exploratory session reproduces a defect
- **THEN** the publisher files one issue with the reproduction, severity, exploratory label, and
  priority label

#### Scenario: A refactoring candidate becomes an issue

- **WHEN** the read-only audit ranks one candidate highest
- **THEN** the publisher files one issue with the evidence, risk, proposed class, and refactoring label

#### Scenario: Discovery writes no code

- **WHEN** an exploratory, refactoring, or tokenomics discovery job completes
- **THEN** tracked working-tree files, indexes, and the OpenSpec change set are unchanged

#### Scenario: The issue cap applies

- **WHEN** findings exceed the configured discovery publication cap
- **THEN** the extra findings are reported privately and create no issue

#### Scenario: Issue-specific exploration has a separate purpose

- **WHEN** several owner-requested explorations run alongside nightly exploratory discovery
- **THEN** their reports appear on the existing issues and the nightly discovery cap remains available
  for its own findings

#### Scenario: A verified tokenomics candidate becomes an issue

- **WHEN** the tokenomics job establishes the highest-ranked eligible optimization with supported
  savings and satisfied guardrails
- **THEN** the publisher creates or updates one app-authored issue labeled `tokenomics` with the
  measurement basis, evidence, mechanism, reproduction, and acceptance criteria

#### Scenario: A measurement gap is the only eligible tokenomics finding

- **WHEN** no optimization qualifies and measured consumption has a specific blocking attribution
  or measurement gap
- **THEN** the job selects one measurement finding using the same label and window allowance and
  leaves recoverable savings unknown

#### Scenario: A tokenomics recurrence consumes the allowance

- **WHEN** the selected tokenomics finding receives a confirmed comment on its canonical issue
- **THEN** the job makes no second finding publication for that window even if the new-issue cap
  remains unused

#### Scenario: A tokenomics investigation finds no eligible candidate

- **WHEN** neither a verified optimization nor an actionable measurement gap exists
- **THEN** the job completes its window privately with `quiet` and makes no GitHub write

#### Scenario: A proposed optimization weakens verification

- **WHEN** a lower-cost execution depends on skipping required verification or accepting a material
  quality or speed regression
- **THEN** tokenomics discovery withholds the optimization and records the reason privately

#### Scenario: Investigation expense is isolated

- **WHEN** the tokenomics job generates its own model or experimental activity
- **THEN** the job accounts for that expense separately and excludes it from ordinary project exposure

#### Scenario: Tokenomics discovery preserves other automation

- **WHEN** tokenomics runs alongside other discovery jobs and persistent issue sessions
- **THEN** their ownership records, publication allowances, review authority, and scheduling behavior
  remain independent

#### Scenario: Related performance work already exists

- **WHEN** an existing performance finding or active change fully covers the same mechanism and
  acceptance criteria
- **THEN** the tokenomics job reconciles the existing work and suppresses a duplicate finding

#### Scenario: The investigation produces a recommendation

- **WHEN** a tokenomics optimization or instrumentation request is published
- **THEN** the automation leaves implementation, approval, and review authority unchanged

### Requirement: Issue publication and deduplication

The Host publisher SHALL create or update issues with the configured labels, a hidden stable marker,
and a stable finding fingerprint, authored by the app. Before creating an issue it SHALL read matching
open and closed issues and verify the canonical app-authored marker. A repeat SHALL add one confirmed
occurrence comment. A comment confirms publication only when the app authored it, and a comment
carrying the marker from another author MUST NOT confirm publication. A closed recurrence SHALL
reopen the canonical issue.

The publisher SHALL enforce the configured deterministic publication cap per discovery job. It MUST
NOT delete an issue, edit an existing issue description, apply an owner request or approval label,
or publish secrets, machine paths, session quotations, session identifiers, or private operational data.
The dedicated Host operation for the public issue session marker SHALL remain the sole exception for
a session identifier and issue-body maintenance.

The Host SHALL record a publication intent before an external write and record its confirmed result
after read-back. An uncertain publication SHALL remain pending until reconciliation finds the expected
app-authored resource or establishes that a retry is necessary. A successful command exit alone MUST
NOT establish publication. The same confirmation discipline SHALL apply to reports, pull requests,
review replies, links, and label transitions.

An indeterminate create failure SHALL preserve the unfinished-create record until reconciliation.
A failure proving that the request never reached GitHub or a complete authoritative lookup proving
the expected resource absent SHALL permit the unfinished-create record to be cleared for a retry.

For tokenomics, the Host SHALL enforce the job's frozen window decision independently of the shared
new-issue cap. It SHALL accept only the selected canonical finding, stable occurrence, logical run
identity, and required `tokenomics` label for that window.

A confirmed tokenomics create, occurrence comment, or reopen with its occurrence comment SHALL
consume one window allowance. An uncertain outcome SHALL retain the selected intent for reconciliation.
A terminal `quiet`, `published`, or `withheld` decision MUST NOT permit another tokenomics publication
for the same occurrence.

The tokenomics publication path SHALL apply its commercial disclosure checks before the existing
publisher sanitizer. It MUST NOT publish private tariff configuration, billing records, subscription
terms, or combinations of disclosed values that reveal those terms. The public issue session marker
exception MUST NOT authorize private session evidence in tokenomics findings.

#### Scenario: A new finding creates one issue

- **WHEN** no matching open or closed issue carries the finding fingerprint and verified app marker
- **THEN** the publisher creates one app-authored issue with the configured label and marker and
  confirms the resulting issue

#### Scenario: A repeat updates the canonical issue

- **WHEN** an open canonical issue carries the same fingerprint
- **THEN** the publisher adds one confirmed occurrence comment and creates no second issue

#### Scenario: A closed recurrence reopens

- **WHEN** the canonical issue is closed and the finding recurs
- **THEN** the publisher reopens it with one confirmed occurrence comment

#### Scenario: A replay creates no second occurrence

- **WHEN** the same finding occurrence is delivered again after its comment was confirmed
- **THEN** the publisher recognizes the completed occurrence and creates no additional comment

#### Scenario: A publication result is uncertain

- **WHEN** the GitHub operation returns without sufficient evidence of the resulting issue or comment
- **THEN** the Host leaves the intent pending and reconciles the expected resource before retrying

#### Scenario: A command succeeds without the expected resource

- **WHEN** a publication command exits successfully but read-back cannot establish the expected author,
  marker, or resource association
- **THEN** the Host does not record a confirmed publication

#### Scenario: A canonical issue description is preserved

- **WHEN** a discovery finding recurs on an issue whose description the owner has edited
- **THEN** the publisher preserves the description and records the occurrence through a comment

#### Scenario: Private content blocks publication

- **WHEN** a draft contains a secret, session identifier, session quotation, or absolute machine path
- **THEN** no issue or comment is sent and the private report names the failed rule

#### Scenario: A lost create response is reconciled

- **WHEN** GitHub accepted a create but the command returned a non-zero exit without confirming
  the resulting issue
- **THEN** recovery confirms the existing app-authored issue, counts the create once, and adds no
  duplicate occurrence comment

#### Scenario: A create never reached the server

- **WHEN** a failure proves the request was never sent
- **THEN** the unfinished-create record can be cleared and the same selected intent can be retried
  without a stale record blocking it

#### Scenario: An authoritative lookup establishes absence

- **WHEN** reconciliation completes an authoritative lookup and establishes that the expected create
  did not produce an issue
- **THEN** the Host permits a retry of the original intent without selecting a replacement finding

#### Scenario: A tokenomics caller attempts to bypass the frozen decision

- **WHEN** a tokenomics publication request supplies a different finding, occurrence, run identity,
  or required label from the recorded selection
- **THEN** the registered publication path refuses the request before any external write

#### Scenario: An interrupted tokenomics publication resumes

- **WHEN** a fresh scheduled session recovers a pending tokenomics window
- **THEN** only the original publication intent can be reconciled or retried and no second candidate
  can consume that window

#### Scenario: An existing tokenomics issue consumes the allowance

- **WHEN** the selected canonical tokenomics issue is reopened and receives its confirmed occurrence
  comment
- **THEN** the window is complete and no additional create or comment is permitted for it

#### Scenario: A quiet tokenomics window cannot publish

- **WHEN** a publication request arrives for an occurrence already completed as `quiet`
- **THEN** the Host refuses the request and preserves the terminal decision

#### Scenario: Commercial information blocks a tokenomics draft

- **WHEN** a tokenomics draft exposes owner tariffs, subscription amounts, billing records, or values
  from which private commercial terms can be reconstructed
- **THEN** publication is withheld, the private diagnostic identifies the disclosure limitation,
  and no alternative finding is sent for the frozen window

#### Scenario: Other discovery caps remain independent

- **WHEN** tokenomics has consumed its window allowance and another discovery job submits an eligible
  finding
- **THEN** the publisher applies the other job's own cap and publication records without consuming
  or reopening the tokenomics allowance
