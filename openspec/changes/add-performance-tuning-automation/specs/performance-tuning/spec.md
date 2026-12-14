# Spec Delta

## Purpose

Identify the highest-impact supported performance bottleneck across the engineering cycle, publish
one actionable finding at most per observation window, and verify whether subsequent work returned
the expected time.

## ADDED Requirements

### Requirement: Scheduled performance investigation

The setup SHALL provide a `performance-tuning` discovery job that runs the `backlog-performance-tuning`
skill and the installed `openspec-explore` method in a fresh session in the automation checkout.

#### Scenario: An enabled job investigates the engineering cycle

- **WHEN** a scheduled performance delivery starts
- **THEN** a fresh session applies the performance skill and read-only exploration method and retains
  a private report of the measured and unavailable areas

#### Scenario: Investigation identifies a fix

- **WHEN** the investigation establishes an actionable optimization
- **THEN** the job prepares a finding and leaves implementation and approval to the existing owner gates

### Requirement: Engineering-cycle scope

The investigation SHALL consider sessions, model and tool execution, coordination, parallelism,
workflows, reviews, builds, tests, CI, integration, release, interface interactions, and rework wherever
available evidence supports them.

#### Scenario: An area lacks evidence

- **WHEN** an area of the cycle has no usable measurement
- **THEN** the investigation reports it as unavailable instead of ranking a guess

#### Scenario: Several areas produce measurements

- **WHEN** session, workflow, and build evidence are all available
- **THEN** their candidates share one register and one ranking, not separate reports

### Requirement: Investigation is read-only

The job MUST NOT modify tracked files or either checkout's index, create an OpenSpec change, implement
a fix, commit, grant approval, or apply an owner request label.

#### Scenario: The run completes

- **WHEN** any performance run ends
- **THEN** both working trees, both indexes, and the change set are unchanged and no approval label is set

### Requirement: Fixed observation windows

The current window SHALL be `[T - 24h, T)`, the previous `[T - 48h, T - 24h)`, the recent `[T - 7d, T)`,
and the historical `[T - 30d, T)`, where `T` is the scheduled UTC occurrence.

#### Scenario: A delayed delivery preserves its cutoff

- **WHEN** a 03:00 UTC occurrence begins at 03:17 UTC
- **THEN** the current window ends at 03:00 UTC and a retry uses the same bounds

#### Scenario: An operation crosses adjacent windows

- **WHEN** a measured interval spans the current window's start
- **THEN** only its current-window portion contributes to current exposure and the two windows together
  count the interval once

#### Scenario: Longer history is unavailable

- **WHEN** current evidence meets the applicable gates and thirty days of history are unavailable
- **THEN** the investigation may select a current finding and reports the missing historical comparison

### Requirement: Current-window selection

Daily selection SHALL use the current window's exposure and occurrence frequency, and MUST NOT transfer
historical occurrence counts into it.

#### Scenario: Load changes between days

- **WHEN** a build ran fifty times yesterday and twice today with the same duration
- **THEN** today's ranking uses two occurrences and the historical comparison stays separate

### Requirement: Occurrence derivation

The Host SHALL resolve the window instant in one order: resume an unfinished recorded window; otherwise
the most recent recurrence not later than the run start and later than the last completed or discarded
window; otherwise, with an empty journal, the most recent recurrence not later than the run start; and a
replay of a completed window MUST publish nothing. A `discarded` cursor mark advances only the recurrence
cursor, is not a window outcome, and publishes nothing.

#### Scenario: A late delivery and its retry agree

- **WHEN** a 03:00 recurrence is delivered at 03:17 and retried at 09:00 after an interruption
- **THEN** both runs resolve `T` to 03:00 of that day

#### Scenario: An interrupted window is resumed

- **WHEN** the journal holds a claimed but unfinished window
- **THEN** the retry resumes that instant before any later recurrence is considered

#### Scenario: The first run starts with an empty journal

- **WHEN** the job is enabled several days after its recurrence began and no window was ever recorded
- **THEN** the run measures the most recent occurrence only and invents no earlier period

#### Scenario: The occurrence is ambiguous

- **WHEN** an interrupted period leaves two unmatched recurrence instants and no unfinished window
- **THEN** the run stops with one remedy naming the `recover` action and does not silently shift the window

### Requirement: Missed-window recovery

The Host SHALL provide an explicit `recover` action on `performance_window` for a bound caller with the
enabled performance job. It MUST refuse while a claimed or pending window exists or when the journal is
ambiguous, and MUST atomically write `discarded` cursor marks for every missed recurrence instant strictly
between the last completed or already discarded boundary and the latest occurred recurrence without
touching `published`, `quiet`, or `pending` records.

#### Scenario: Missed periods are recovered before the next daily run

- **WHEN** two recurrence periods were missed after the last completed window, `recover` runs, and the
  next daily run starts
- **THEN** the two missed instants carry `discarded` marks, the next run resolves the latest instant as
  `next`, and it publishes normally

#### Scenario: Recovery refuses an active or ambiguous window

- **WHEN** a claimed or pending window exists or the journal is ambiguous
- **THEN** `recover` returns a refusal with one remedy and writes nothing

#### Scenario: Recovery preserves existing outcomes and publishes nothing

- **WHEN** `recover` marks missed instants while `published`, `quiet`, or `pending` records exist
- **THEN** existing records remain unchanged and no GitHub write occurs for a `discarded` mark

#### Scenario: An unbound caller requests recovery

- **WHEN** a caller not bound to the enabled performance job requests `recover`
- **THEN** the tool refuses and writes nothing

### Requirement: Project-scoped evidence collection

The Host SHALL expose a read-only `performance_evidence` tool accepting `window`, `root`, and optional
`exclude` session ids, with the selectors `current`, `previous`, `recent`, and `historical`. It SHALL also
require a caller bound to the scheduled performance job and SHALL refuse an unbound caller.

#### Scenario: The job starts in the automation checkout

- **WHEN** the job requests evidence from the bound main project
- **THEN** the measured population belongs to that project

#### Scenario: An ordinary session asks with the right root

- **WHEN** a session in the same checkout whose opening prompt carries no performance job marker calls
  the tool
- **THEN** the tool returns `ok: false` with a remedy and reads no session population

#### Scenario: The job is disabled

- **WHEN** the performance job is disabled and a call presents a valid root
- **THEN** the tool refuses the call and reads nothing

#### Scenario: An unrelated root is supplied

- **WHEN** the requested root does not match the authorized main project
- **THEN** the tool returns `ok: false` with a reason and remedy and reads no unrelated session population

### Requirement: Research activity is excluded

The measured population SHALL exclude performance research sessions and their descendants, and additional
exclusions MUST NOT broaden it.

#### Scenario: Owner sessions are preserved

- **WHEN** research sessions are excluded from a window
- **THEN** unrelated project sessions remain in the measured population

### Requirement: Evidence collection writes nothing

The tool MUST NOT write files, mutate workflow or retrospective progress, update publication state, or
start a measurement workload.

#### Scenario: Evidence collection is repeated

- **WHEN** the same source data and window are collected twice
- **THEN** both calls return equivalent measurements and neither advances session-retrospective progress

### Requirement: Bounded evidence response

A successful response SHALL contain `window` with `from`, `to`, and `label`, `mode`, `candidates`,
`sources`, `coverage`, and `missing`, as one size-bounded aggregate bundle.

#### Scenario: The evidence bundle reaches its bound

- **WHEN** the collected candidate evidence exceeds the response limit
- **THEN** the tool reports the omitted counts and coverage limitation without returning an unbounded dump

#### Scenario: A required source fails

- **WHEN** the requested window is unsupported or the required project evidence cannot be read
- **THEN** the tool returns a failure with a reason and remedy and supplies no fabricated measurements

### Requirement: Candidate evidence fields

Each candidate SHALL carry a stable id, type, component, occurrence and independent sample counts,
affected task count, supported percentiles, measured excess, baseline and provenance, the three impacts,
evidence quality, cause confidence, suspected shared mechanisms, and evidence references.

#### Scenario: A distribution has no observations

- **WHEN** no usable sample exists for a candidate's latency distribution
- **THEN** the response reports the missing sample and unknown percentiles without inventing a zero value

#### Scenario: An optional source is unavailable

- **WHEN** CI duration data cannot be obtained but project trajectory evidence is available
- **THEN** the response reports CI timing as unavailable and retains the supported project measurements

### Requirement: Recoverable critical-path time

The job SHALL compute a task's supported recoverable time as the positive difference between its observed
critical-path duration and the duration after the candidate's avoidable work is replaced with its baseline.

#### Scenario: An optimization changes the critical path

- **WHEN** a 12-minute review and a 10-minute test run start together and a supported optimization
  reduces the review to six minutes
- **THEN** the task-level recoverable time is two minutes

#### Scenario: A parallel operation finishes before the critical path

- **WHEN** a four-minute build and a twelve-minute independent review both gate the result and the build
  duration is halved
- **THEN** the supported reduction in time to that result is zero

### Requirement: Critical-path preservation

The calculation SHALL preserve required operations, dependencies, independent parallel work, and
verification, and SHALL recompute dependent operation boundaries.

#### Scenario: A dependency advances later work

- **WHEN** an independently verified reduction in a prerequisite permits dependent work to start five
  minutes earlier and no other constraint delays the result
- **THEN** the optimized path includes the earlier dependent start and reports five minutes recovered

#### Scenario: A wait belongs to the owner

- **WHEN** a measured interval is the owner's own decision time
- **THEN** the calculation excludes it from recoverable time

### Requirement: Merged intervals and nested work

The job SHALL merge intersecting owner-wait intervals before calculating their total duration and SHALL
count a nested operation once within its independent engineering task.

#### Scenario: Symptoms share a cause

- **WHEN** a history verification interval contributes to a lock wait that also contributes to review
  admission delay
- **THEN** the register relates the symptoms and counts the supported underlying loss once

### Requirement: Unsupported assumptions stay unknown

An unsupported dependency assumption MUST NOT produce a claimed saving, and a defensible lower bound MAY
be reported with its assumptions.

#### Scenario: The dependency structure is unknown

- **WHEN** the observed data cannot establish how a delay affects the result
- **THEN** the effect remains unknown and no saving is claimed

### Requirement: Owner blocking is not inferred

The job MUST NOT infer owner blocking from session activity, an open episode, a parent waiting for a
worker, or the absence of another user message.

#### Scenario: Overnight autonomous work

- **WHEN** a task completes while the owner is absent
- **THEN** its time contributes to engineering impact and no confirmed owner wait is claimed

### Requirement: Separate impact measures

The register SHALL retain `OwnerConfirmed`, `OwnerEstimated`, `EngineeringImpact`, and `ResourceImpact`
independently and MUST NOT combine them into a weighted score.

#### Scenario: Ten independent tasks run together

- **WHEN** ten independent tasks each take 30 minutes, the owner demonstrably waits for all results,
  and a supported optimization reduces each duration to 20 minutes
- **THEN** confirmed owner impact is ten minutes and engineering impact is 100 task-minutes for that
  observation

#### Scenario: Resource consumption increases

- **WHEN** an optimization shortens the critical path but increases measured CPU consumption
- **THEN** the register reports the supported time saving and the negative CPU saving independently

### Requirement: Impact units

Owner impact SHALL be recoverable minutes per day over merged intervals, engineering impact SHALL be
recoverable task-minutes per day summed across independent results, and resource impact SHALL preserve
native measured units. Observed duration without an applied optimization contributes no recoverable
impact.

#### Scenario: Two partially overlapping tasks

- **WHEN** two twenty-minute tasks overlap by ten minutes and no optimization is applied
- **THEN** the observed work is forty task-minutes, the merged owner window is thirty minutes, and both
  recoverable impacts are zero

### Requirement: Ranking mode

The job SHALL select one mode for the whole comparison: `confirmed` with comparable direct blocking
evidence, `estimated` when that evidence is insufficient but time-to-result comparisons are supported,
and `insufficient` otherwise.

#### Scenario: Direct blocking evidence is incomplete

- **WHEN** direct owner-wait evidence exists for only some material contenders and comparable
  time-to-result estimates exist for the comparison
- **THEN** all contenders use estimated mode and confirmed measurements remain visible separately

#### Scenario: Neither owner metric is grounded

- **WHEN** the measured durations cannot establish direct blocking or a supported time-to-result effect
- **THEN** the ranking mode is insufficient and the job makes no optimization claim from those durations

#### Scenario: The winner is qualified

- **WHEN** the run selects in estimated mode
- **THEN** the public finding states that basis instead of presenting it as demonstrated blocking

### Requirement: Evidence register

The investigation SHALL maintain a private candidate register with measurements, baseline provenance,
coverage, evidence references, uncertainty, selection status, and rejection reasons.

#### Scenario: A candidate loses

- **WHEN** a measured candidate is not selected
- **THEN** its evidence, its score, and the reason it lost stay in the private register

### Requirement: Evidence levels

Each candidate SHALL be classified `signal`, `measured`, or `verified`, and only a verified optimization
SHALL be published as an optimization.

#### Scenario: An anomaly lacks a baseline

- **WHEN** an anomaly has observations but no comparable baseline
- **THEN** it stays a private signal and enters no ranking

### Requirement: Seven ranking factors

The register SHALL record evidence-referenced scores from zero to three for `Q`, `A`, `S`, `G`, `E`, `R`,
and `F` when supported, and MUST NOT accept a factor value without an evidence reference.

#### Scenario: A factor has no evidence

- **WHEN** a candidate's cause confidence has no supporting evidence
- **THEN** the factor remains unknown and the candidate cannot pass the publication gate

### Requirement: Baseline precedence

The baseline SHALL prefer a controlled measurement with the cause removed, a comparable successful
execution, confirmed historical performance, then a demonstrated attainable budget.

#### Scenario: A promised budget is unsupported

- **WHEN** a candidate exceeds a stated budget with no evidence that the target is attainable
- **THEN** the investigation may report a signal and does not claim the entire excess as recoverable

#### Scenario: A more reliable baseline is available

- **WHEN** a comparable controlled execution and an unrelated historical median are available
- **THEN** the register uses the controlled execution and states its measurement conditions

### Requirement: Initial evidence thresholds

The policy SHALL require one current affected observation, three independent observations within seven
days for a direct measurement, ten per side for a comparative claim, and twenty per side for a
statistical claim.

#### Scenario: A comparative baseline is too small

- **WHEN** a comparative claim has 40 current observations and only six comparable baseline observations
- **THEN** the comparative claim remains below the publication threshold

### Requirement: Publication gates

The policy SHALL require at least 80% coverage of the applicable scenario, a supported relative
uncertainty of at most 25%, and `Q` and `A` of at least two for an optimization publication.

#### Scenario: The estimated range is too wide

- **WHEN** a supported impact range is ten to 110 minutes
- **THEN** the relative uncertainty exceeds the threshold and the candidate cannot be published

#### Scenario: The coverage is partial

- **WHEN** a candidate covers 60% of its scenario
- **THEN** it is withheld with the coverage statement naming the unmeasured part

### Requirement: Independent samples

Independent sample counts SHALL distinguish separate executions from repeated operations inside one
execution.

#### Scenario: Many calls belong to one run

- **WHEN** a single workflow performs 500 repeated reads
- **THEN** the register records 500 occurrences and one independent execution

### Requirement: Ranking order

The job SHALL form the contender band from every eligible candidate whose supported upper bound is at
least the highest supported lower bound, and SHALL order that band lexicographically by conservative
owner impact, engineering impact, `Q`, `S`, `G`, supported cost, and the stable candidate identity. A
value one side cannot supply SHALL sort after a supplied value and MUST NOT count as zero, and cost SHALL
rank only when every cost factor is available for that candidate.

#### Scenario: The two rankings have different winners

- **WHEN** one candidate clearly leads in owner impact and another leads in engineering task-minutes
- **THEN** the first candidate wins daily selection and the second remains visible in the throughput ranking

#### Scenario: Ties remain

- **WHEN** two candidates are indistinguishable on every criterion
- **THEN** the stable candidate identity decides, and the same window produces the same winner twice

#### Scenario: Input order changes

- **WHEN** the same three eligible candidates are supplied in every possible order, including
  overlapping ranges such as `[8, 12]`, `[11, 15]`, and `[14, 18]`
- **THEN** every order selects the same winner

#### Scenario: An optional factor is unknown

- **WHEN** two candidates tie on every earlier criterion, one reports growth `1` and the other has no
  history
- **THEN** the measured growth ranks first, the unknown value is shown as unknown, and no permutation of
  the two reverses the order

### Requirement: Uncertainty

For supported bounds `L` and `U`, the register SHALL report `EstimatedImpact = (U + L) / 2` and
`Uncertainty = (U - L) / (U + L)` and SHALL describe it as sensitivity, not statistical confidence.

#### Scenario: No bounds can be supported

- **WHEN** a candidate has no defensible lower or upper bound
- **THEN** its uncertainty remains unknown and the coverage statement says why

### Requirement: Cost and ROI

When the cost factors are available the register SHALL calculate `Cost = (E + 1) * (R + F + 1)`,
`OwnerROI = OwnerImpact / Cost`, and `EngineeringROI = EngineeringImpact / Cost`.

#### Scenario: A cheap low-impact candidate

- **WHEN** a low-impact candidate has a much smaller cost than a clearly higher-impact contender
- **THEN** ROI stays supporting evidence and does not displace the higher owner impact

### Requirement: Finding selection

The job SHALL select at most one eligible public finding per window, preferring a verified optimization
and otherwise permitting a qualifying measurement gap.

#### Scenario: Both finding types qualify

- **WHEN** a verified publishable optimization and an actionable measurement gap are present
- **THEN** only the optimization is selected

#### Scenario: Neither branch qualifies

- **WHEN** the window contains neither an eligible optimization nor an actionable measurement gap
- **THEN** the job records a quiet outcome and publishes nothing

### Requirement: Measurement gap contract

A measurement gap SHALL identify the observed cost, the precise missing measurement, the blocked
decision, the checked absence of an equivalent source, and bounded acceptance criteria.

#### Scenario: A costly interval cannot be attributed

- **WHEN** observed delay is substantial, the admission boundary is missing, existing sources cannot
  supply it, and the missing boundary prevents a concrete engineering decision
- **THEN** the job may select a measurement finding with observed exposure and unknown recoverable time

#### Scenario: A metric is absent without costly evidence

- **WHEN** a source lacks a metric and the investigation cannot demonstrate an affected costly scenario
- **THEN** the missing metric is recorded privately and creates no measurement issue

### Requirement: Measurement gap ranking

The job SHALL rank qualifying gaps by measured unobserved exposure, using
`UnmeasuredExposure = Exposure * (1 - Coverage)` only for duration-weighted coverage.

#### Scenario: Count-only coverage

- **WHEN** coverage is known only per event count
- **THEN** the job sums the known durations of affected scenarios instead of multiplying

#### Scenario: Unmeasured exposure is reported

- **WHEN** a gap is published
- **THEN** its exposure is labelled observed cost and never presented as recoverable time

### Requirement: Canonical identity

The job SHALL derive a stable identity from finding type, component, and mechanism or missing measurement,
and SHALL preserve the canonical title for later occurrences.

#### Scenario: A leader recurs

- **WHEN** the same mechanism leads a later window with fresh evidence and its canonical issue is open
- **THEN** the job selects one occurrence comment using the existing canonical title and fingerprint

### Requirement: Canonical title form

Optimization titles SHALL begin with `[Performance][Optimize]` and measurement titles with
`[Performance][Measure]`; dates, measurements, versions, and ranks MUST NOT appear in the title.

#### Scenario: Measurements change between days

- **WHEN** the same finding has a larger impact today than yesterday
- **THEN** the title is unchanged and the new value appears in the body

### Requirement: Existing work reconciliation

The job SHALL reconcile candidates against open and closed issues, active changes, related pull requests,
and private records by component, interval, mechanism, and acceptance criteria.

#### Scenario: A problem is already being addressed

- **WHEN** an active change fully covers the cause and no eligible canonical issue exists
- **THEN** the job records the relationship privately and considers the next eligible finding

#### Scenario: An equivalent issue belongs to another author

- **WHEN** an existing issue by another author covers the same finding
- **THEN** the job preserves the issue, suppresses duplicate creation, and records the association privately

#### Scenario: A closed problem returns

- **WHEN** fresh evidence establishes a new unconfirmed occurrence of a previously closed canonical
  finding
- **THEN** the publisher reopens that issue with one confirmed occurrence comment

#### Scenario: A measurement enables an optimization

- **WHEN** a measurement issue leads to evidence establishing a separate optimization
- **THEN** the optimization receives its own stable title and fingerprint and links to the measurement issue

### Requirement: Ranking independence

Existing work SHALL NOT remove a candidate from the impact ranking, and a partly covered candidate MAY
publish an independently verified uncovered remainder.

#### Scenario: The leader is fully covered

- **WHEN** the highest-impact candidate has no eligible public action
- **THEN** the job selects the highest-impact candidate that has one and states both ranks

#### Scenario: Only part of the problem is scheduled

- **WHEN** an active change covers part of the mechanism and the remainder is independently verified
- **THEN** the remainder may be published with a reference to that change

### Requirement: Durable one-finding window decision

The Host SHALL enforce the one-finding limit independently of the shared publisher's new-issue cap, using
the job lease and an atomic window record in the git-ignored `.dsh/backlog/performance/` state. The
window states SHALL be `claimed -> pending (frozen) -> published` and `claimed -> quiet`; `pending` is
created only by `freeze`, and `complete(published)` is allowed only from `pending` after a confirmed
publisher result.

#### Scenario: A comment consumes the window

- **WHEN** a recurring leader receives its confirmed comment and another candidate would qualify for
  a new issue
- **THEN** the window is complete and no additional issue or comment is sent

#### Scenario: Two deliveries compete

- **WHEN** two sessions attempt to select different findings for the same scheduled window
- **THEN** only one window decision is acquired and the other session cannot publish a competing finding

#### Scenario: A quiet completion does not freeze a publication

- **WHEN** the claim holder completes a window as `quiet`
- **THEN** the window is terminal and no frozen publication intent exists for it

### Requirement: Frozen publication intent

The Host SHALL atomically freeze the window bounds, mode, finding type, stable id,
canonical title, fingerprint, occurrence, logical run id, publication intent, and body/metadata digests
through `freeze` before the first public write, and MUST NOT substitute another candidate afterwards.
Freezing is idempotent for the same digest and refuses a different one. For `performance-tuning`,
`backlog_publish` MUST verify a matching frozen intent before any token or GitHub call.

#### Scenario: Freeze is idempotent and refuses a different intent

- **WHEN** the claim holder freezes the same intent digest twice
- **THEN** the second freeze returns the same frozen record, and a freeze with a different digest is refused

#### Scenario: Publication is interrupted

- **WHEN** GitHub may have accepted the selected issue or comment before the Host recorded confirmation
- **THEN** the window remains `pending`, recovery reconciles that same intent, and no replacement finding
  is selected

#### Scenario: A draft is rejected

- **WHEN** the publisher rejects a selected finding for private content
- **THEN** the run retains the rejection privately, keeps the associated selection frozen, and attempts no
  alternate issue or comment

#### Scenario: Publication bypasses the frozen intent

- **WHEN** a performance job calls `backlog_publish` without a matching frozen intent
- **THEN** the call is refused before any token or GitHub request and nothing is published

### Requirement: Terminal window states

A confirmed `published` outcome and a `quiet` outcome SHALL be terminal for their window, a `pending`
window SHALL remain replayable with its frozen intent, and a replay SHALL reuse the frozen selection.

#### Scenario: A delivery is replayed

- **WHEN** the same scheduled window is delivered again in a different Harness session after confirmation
- **THEN** the stored outcome prevents a second publication

#### Scenario: A reopen counts once

- **WHEN** a finding is published as one reopen with its occurrence comment
- **THEN** the window allowance is spent

### Requirement: Quiet window completion

Completing a window SHALL be a Host operation that records `quiet` (only from `claimed`) or `published`
(only from `pending` after a confirmed publisher result) with the private report reference, atomically and
only for the claim holder, and MUST NOT rely on the publisher.

#### Scenario: A quiet window is replayed

- **WHEN** a window completed as quiet is delivered again and a candidate now qualifies
- **THEN** the stored quiet outcome prevents every GitHub write for that window

#### Scenario: Complete only follows the allowed transition and owner

- **WHEN** a non-owner attempt or a transition other than `claimed -> quiet` or `pending -> published` is
  requested
- **THEN** completion is refused and the stored record is unchanged

### Requirement: Public publication path

Every public finding SHALL use the GitHub App through `backlog_publish` with the
`performance-optimization` label, only after the Host has frozen the matching publication intent, and the
job MUST NOT call a direct GitHub issue write command.

#### Scenario: A finding is published

- **WHEN** the job publishes an optimization or a measurement finding
- **THEN** the issue is authored by the app, carries the label, passes the publisher sanitizer, and was
  published under a matching frozen intent

#### Scenario: The content fails sanitization

- **WHEN** a draft contains a secret, a machine path, a session identifier, or a session quote
- **THEN** no issue or comment is sent and the failed rule is named privately

### Requirement: Required label collision

An enabled performance job SHALL refuse publication when the configured approval label equals the
required performance label case-insensitively, and SHALL name the configuration as the remedy.

#### Scenario: The approval label is configured as the performance label

- **WHEN** `.dsh/backlog.json` sets the approval label to `performance-optimization`
- **THEN** the run stops before any write and the remedy names that configuration

### Requirement: Public body contract

The body SHALL present expected daily impact, selection rationale with an anonymized comparison,
measurement evidence, root cause or attribution gap with reproduction, optimization direction or required
measurement, acceptance criteria, guardrails, and related work, in that order.

#### Scenario: Optimization evidence is published

- **WHEN** a verified optimization is selected
- **THEN** the issue shows the applicable formula with substituted values, reproducible evidence,
  measurable acceptance criteria, and regression guardrails

#### Scenario: A measurement finding is published

- **WHEN** a qualifying measurement gap is selected
- **THEN** its body distinguishes observed exposure from unknown savings and names the decision it enables

#### Scenario: A recurrence comment is published

- **WHEN** the same finding recurs
- **THEN** the comment carries previous and current metrics, their delta, and the affected-task change,
  and an unsupported comparison is stated as unknown

### Requirement: Evidence disclosure

The evidence SHALL identify the observation window, selection mode, sample counts, coverage, baseline and
its source, the calculation with substituted values, and the limitations.

#### Scenario: Coverage is incomplete

- **WHEN** a source is unavailable for the window
- **THEN** the issue states the measured share and names the unmeasured area

### Requirement: Private report

The private report SHALL retain the bounded candidate register, factor evidence, rejected candidates and
reasons, missing measurements, coverage limitations, experiment outcomes, and publication result.

#### Scenario: Another candidate is withheld

- **WHEN** the register contains several candidates and one is published
- **THEN** the public comparison contains only safe summarized evidence and the full register stays private

### Requirement: Bounded experiments

The investigation SHALL permit passive inspection, re-analysis of existing evidence, and at most one
isolated reproduction for the selected candidate within a 30-minute budget.

#### Scenario: An isolated reproduction fits the budget

- **WHEN** a safe fixture can establish the candidate's mechanism within the remaining budget
- **THEN** the experiment runs within three repetitions and five minutes and its activity is excluded
  from normal workload evidence

#### Scenario: Reproduction requires intervention

- **WHEN** a candidate needs a production edit, new instrumentation, dependency installation, or a
  live rebuild to reproduce
- **THEN** the job skips that intervention and records the missing evidence

#### Scenario: The investigation times out

- **WHEN** the investigation reaches its time budget
- **THEN** it stops further research and publishes only an already eligible finding

### Requirement: Experiment prohibitions

Experiments MUST NOT install dependencies, change production configuration, modify either checkout, start
production workflows, interfere with live reviews, or introduce instrumentation.

#### Scenario: A live review is running

- **WHEN** an experiment could disturb a live review or the running Host
- **THEN** the experiment is skipped and the limitation is recorded

### Requirement: Verification after optimization

The job SHALL compare subsequent supported measurements with the recorded baseline and acceptance criteria
of existing performance work under comparable conditions.

#### Scenario: The target is reached

- **WHEN** comparable follow-up evidence meets the recorded target without an observed guardrail regression
- **THEN** the private report records the measured improvement and stops routine recurrence comments

#### Scenario: No comparable workload occurred

- **WHEN** a change has been merged but the affected scenario has not occurred in the follow-up window
- **THEN** verification remains pending and the issue stays unchanged

#### Scenario: The target is missed

- **WHEN** comparable observations demonstrate that an implemented optimization still misses its target
- **THEN** the supported remaining loss is eligible for ranking under the same one-finding limit

### Requirement: No inferred success

The job MUST NOT infer success from a merged change, an archived change, or an absence of observations, and
MUST NOT close an issue or grant approval automatically.

#### Scenario: An issue has no recent observations

- **WHEN** the affected scenario produced no observations in the follow-up window
- **THEN** the issue remains open and no success is reported
