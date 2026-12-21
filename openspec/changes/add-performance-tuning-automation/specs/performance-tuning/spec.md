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

The Host SHALL provide `recover` on `performance_window` for a bound caller with the enabled performance job. It MUST refuse a claimed or pending window or an ambiguous journal, and MUST atomically write `discarded` marks for missed active-grid instants without modifying existing terminal records.

#### Scenario: Missed periods are recovered before the next daily run

- **WHEN** two recurrence periods were missed after the last completed window, `recover` runs, and the
  next daily run starts
- **THEN** the two missed instants carry `discarded` marks, the next run resolves the latest instant as
  `next`, and it publishes normally

#### Scenario: Recovery refuses an active or ambiguous window

- **WHEN** a claimed or pending window exists or the journal is ambiguous
- **THEN** `recover` returns a refusal with one remedy and writes nothing

#### Scenario: Recovery preserves existing outcomes and publishes nothing

- **WHEN** `recover` marks missed instants while `published`, `quiet`, or `rejected` terminal records exist
- **THEN** existing records remain unchanged, the cursor advances, and no GitHub write occurs for a `discarded` mark

#### Scenario: Pending blocks recovery separately

- **WHEN** `recover` runs while a `pending` window exists
- **THEN** it returns a refusal and writes nothing because that frozen window must be replayed or terminally rejected

#### Scenario: Recovery follows the active schedule grid

- **WHEN** a schedule change sets a new DTSTART or `FREQ=DAILY;INTERVAL=N` and older completed windows plus
  missed instants on the new grid exist
- **THEN** old completed windows remain valid history and only missed instants on the new grid receive `discarded` marks

#### Scenario: INTERVAL changes with the same DTSTART

- **WHEN** a daily window completed before sync and the owner changes only `INTERVAL` to 2 with the same DTSTART
- **THEN** the old record stays valid history, missed new-grid instants are discarded, and the next claim resolves on the new grid

#### Scenario: Far DTSTART shift and schedule boundary use the first allowed recurrence

- **WHEN** DTSTART moves more than one period after the previous schedule or returns DAILY after INTERVAL=2 with no new missed periods
- **THEN** claim and recover share the first allowed active-grid instant after the newest boundary/new DTSTART; recovery may be empty yet the first window is claimable, while missed active periods are discarded before the next claim

#### Scenario: Recovery uses the run start of the attempt

- **WHEN** recovery runs after the current occurrence boundary has passed but the attempt started before it
- **THEN** the current occurrence is not discarded; only periods strictly before the attempt's latest reached occurrence are recovered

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

#### Scenario: Bound project has no recorded sessions

- **WHEN** the bound project root is valid but no session ran under it
- **THEN** the full tool remedy names the bound project without exposing an absolute machine path

#### Scenario: Research hierarchy failure fails evidence closed

- **WHEN** session hierarchy listing fails while expanding research exclusions
- **THEN** workflows/review sources become unavailable with zero observations and a path-free diagnostic instead of returning measurements without descendant exclusions

#### Scenario: Vitest reports carry verifiable origin or explicit coverage limits

- **WHEN** a Vitest report has sessionId/dshSessionId equal to an excluded session or descendant
- **THEN** its timings are skipped; a report without verifiable session origin is skipped when exclusions exist and otherwise carries an explicit coverage limitation

#### Scenario: Research sessions are retained across lease handoff

- **WHEN** a claim lease expires and a different session takes over or completes the window
- **THEN** every session that attempted the research is excluded from later evidence windows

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

#### Scenario: Formatted output and diagnostics respect the cap

- **WHEN** the serialized tool output or source diagnostics would exceed the configured limit
- **THEN** the same compact serialization is used for the check and the response, diagnostics are shortened/reduced, and the returned JSON text never exceeds the limit where a minimal bundle fits it

### Requirement: Source-to-candidate assessment

Before ranking, the Host SHALL assess raw production observations. Repeated raw durations may record measured excess over the fastest attained comparable run as a baseline signal, but MUST NOT become verified without evidence of comparability, mechanism, critical-path impact, and verification. Missing-baseline observations stay private unless every D8 condition is demonstrated; no baseline, factor, impact, or calibration value is invented.

#### Scenario: Raw repeated timings alone do not prove an optimization

- **WHEN** three raw runs of one phase differ in duration but have no identified dependencies, critical path, mechanism confirmation, or owner impact
- **THEN** the registered evidence tool returns at most a measured/signal candidate and no verified optimization or public selection

#### Scenario: An insubstantial measurement deficiency stays quiet

- **WHEN** the only raw observation is a single 1ms phase with no baseline or demonstrated costly blocked decision
- **THEN** the candidate stays private and selection is quiet with no measurement-gap request

#### Scenario: A substantial unbounded cost may justify a measurement gap

- **WHEN** observed exposure is material, the investigation supplies explicit D8 evidence that the missing measurement blocks a concrete decision, existing sources do not supply it, and bounded acceptance criteria exist
- **THEN** the registered tool may return a qualifying measurement gap with bounded acceptance criteria rather than a fabricated optimization

#### Scenario: A five-minute duration alone never creates a gap

- **WHEN** one raw 300000ms phase has no explicit blocked decision, missing-measurement evidence, checked sources, or bounded acceptance
- **THEN** the candidate stays a private measured signal and the selection is quiet

#### Scenario: Investigation evidence confirms production observations

- **WHEN** the caller passes `confirmations` for measured candidate ids with baseline, owner waits, dependency graphs, evidence-backed factors, verification, coverage, and criteria
- **THEN** the Host recomputes the candidate and can return a verified optimization in confirmed or estimated mode through the registered `performance_evidence` tool without accepting a prebuilt candidate

#### Scenario: Confirmed optimization needs a proven critical-path lowering

- **WHEN** a confirmation supplies owner waits and baseline but its dependency graph is missing, empty, or unsupported, or a mandatory parallel operation makes engineering impact zero
- **THEN** the registered tool returns the candidate as measured with `critical-path-unproven` and selection is quiet, never verified/optimization

#### Scenario: Confirmed criteria merge and conflicts stay explicit

- **WHEN** a confirmation supplies interval 7d and acceptance samples>=5 (possibly contradicting raw 17d/samples>=50)
- **THEN** the candidate preserves the confirmed criteria, marks conflicting interval/acceptance in `impact.unknown` with gate `criteria-conflict`, and a canonical issue with 17d/samples>=50 suppresses as covered/none

#### Scenario: Confirmed baseline counts recent raw repeats

- **WHEN** the current window has one direct observation and two previous direct observations exist within the recent week, with a controlled baseline supplied by confirmation
- **THEN** the current candidate counts samples=3 against that confirmed baseline and can be verified

#### Scenario: Confirmation waits are clipped to the window

- **WHEN** a confirmation owner wait lies entirely in the previous window or crosses the current window start
- **THEN** it is clipped away or only its in-window recoverable tail counts; an out-of-window wait adds no today impact

#### Scenario: Confirmation gap numbers are untrusted

- **WHEN** a confirmation supplies exposureMs/knownDurationsMs=300000 for a raw 1ms observation with percentile 1ms or no measured durations
- **THEN** the supplied numbers are discarded, the measured sum (1ms or absent) is used, and the gap is rejected as quiet

#### Scenario: Exposure sums measured durations

- **WHEN** raw observations measure 1000ms, 120000ms, and 121000ms and a confirmation supplies D8 gap justification
- **THEN** the gap exposure is the measured sum 242000ms, below the 300000ms materiality floor, so it stays private; percentile-only data is not misreported as a measured sum

#### Scenario: Ready gaps obey the same materiality and field checks

- **WHEN** a ready measurement gap has exposure 1ms or 299999ms, or blank checkedSources/acceptance entries
- **THEN** ranking rejects it; only a gap with non-blank required fields and exposure at least 300000ms can qualify

#### Scenario: A required source fails

- **WHEN** the requested window is unsupported or the required project evidence cannot be read
- **THEN** the tool returns a failure with a reason and remedy and supplies no fabricated measurements

### Requirement: Candidate evidence fields

Each candidate SHALL carry a stable id, type, component, occurrence and independent sample counts,
affected task count, supported percentiles, measured excess, baseline and provenance, the three impacts,
evidence quality, cause confidence, suspected shared mechanisms, and evidence references.

#### Scenario: A distribution has no observations

- **WHEN** no usable sample exists for a candidate's latency distribution
- **THEN** the response reports the missing sample and unknown percentiles without inventing a zero value, including an explicit missing diagnostic for an empty session distribution

#### Scenario: Source reads distinguish empty, partial, and unavailable

- **WHEN** a journal is successfully read but empty, contains partly corrupt/unreadable records, or its directory cannot be read
- **THEN** an empty read is a successful empty result, corrupt/skipped records add coverage limitations, and an unavailable directory makes that source unavailable rather than claiming full coverage; remedy text contains no absolute machine paths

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

#### Scenario: Concurrent results have unequal critical paths

  - **WHEN** two concurrent tasks each review for 12 minutes with an attainable six-minute baseline,
    the first task's mandatory 12-minute tests and the second task's six-minute tests start simultaneously
    with their respective reviews rather than after them, and the owner waits for both results in
    confirmed or estimated mode
- **THEN** each wait is capped by its own task's proven critical-path reduction before the intervals are
  unioned, owner impact is zero, the candidate carries `no-positive-impact`, and selection is quiet

#### Scenario: An owner wait has no task binding

- **WHEN** a confirmed or estimated owner wait has no `taskId` or names no task in the candidate's
  dependency graph
- **THEN** it contributes no owner saving and the candidate records the wait as unknown

#### Scenario: Resource consumption increases

- **WHEN** an optimization shortens the critical path but increases measured CPU consumption
- **THEN** the register reports the supported time saving and the negative CPU saving independently

### Requirement: Impact units

Owner impact SHALL be recoverable minutes per day over merged intervals, engineering impact SHALL be recoverable task-minutes per day summed across independent results, and resource impact SHALL preserve native measured units. Each observation and candidate SHALL carry its native `unit`; only millisecond durations may enter latency ranking, while tokens and tool calls stay separate resource measurements. Observed duration without an applied optimization contributes no recoverable impact.

#### Scenario: Two partially overlapping tasks

- **WHEN** two twenty-minute tasks overlap by ten minutes and no optimization is applied
- **THEN** the observed work is forty task-minutes, the merged owner window is thirty minutes, and both
  recoverable impacts are zero

#### Scenario: Mixed resource and duration measurements

- **WHEN** one session episode has 60,000ms duration and 100,000 tokens while a verified duration candidate exists
- **THEN** only the millisecond candidate enters latency ranking, and tokens/tool calls remain separate resource observations with unknown optimized savings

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
execution. An execution without a finite measured duration SHALL count as an occurrence and not as an
independent sample.

#### Scenario: Many calls belong to one run

- **WHEN** a single workflow performs 500 repeated reads
- **THEN** the register records 500 occurrences and one independent execution

#### Scenario: Unfinished reviews are not measured samples

- **WHEN** three reviews carry distinct run ids, only one has a completion duration, and two are
  known only from their publication time
- **THEN** the register records three occurrences and one independent sample, and the three-sample
  verification threshold remains unmet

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

The job SHALL reconcile candidates against issues, active changes, PRs, and private records by type, component, mechanism, interval, and acceptance criteria. Missing structured fields MUST be confirmed from content, not treated as wildcards. Equivalent mechanisms require confirmed significant words without conflicting concepts. Same-fingerprint criteria conflicts SHALL suppress that candidate without blocking the next window or candidate.

#### Scenario: A problem is already being addressed

- **WHEN** an active change fully covers the cause and no eligible canonical issue exists
- **THEN** the job records the relationship privately and considers the next eligible finding

#### Scenario: An equivalent issue belongs to another author

- **WHEN** an existing issue by another author covers the same finding
- **THEN** the job preserves the issue, suppresses duplicate creation, and records the association privately

#### Scenario: An unrelated PR or word overlap does not suppress a finding

- **WHEN** a PR names another component/mechanism or interval/criteria, or a canonical issue shares only two generic words with the candidate mechanism
- **THEN** it does not cover the finding and is not chosen for a comment

#### Scenario: Same fingerprint with conflicting criteria

- **WHEN** the canonical issue with the same fingerprint records a different interval or acceptance criteria
- **THEN** creation and comments are suppressed for that candidate, selection moves to the next eligible candidate or measurement remainder, and the following window is not blocked

#### Scenario: A measurement remainder uses its proven identity

- **WHEN** a private record partially covers a measurement gap and proves an uncovered remainder
- **THEN** selection uses the remainder as the missing measurement, with the remainder's title, fingerprint, and acceptance criteria

#### Scenario: Full coverage from every source precedes partial remainders

- **WHEN** a partial active change matches and a full PR or full private record also matches, in either order
- **THEN** reconciliation returns covered/full with no public action; full coverage is checked across all sources before any remainder

#### Scenario: An uncovered remainder already has a foreign issue

- **WHEN** a partial change leaves a remainder and an existing foreign-authored issue matches the remainder mechanism and criteria
- **THEN** reconciliation suppresses the duplicate as foreign-equivalent/full rather than creating it

#### Scenario: Mechanism words must be distinguishing

- **WHEN** a candidate says `review latency` and an existing issue says `review admission latency`
- **THEN** the two significant mechanism token sets are not equal and do not suppress each other; generic `latency` is ignored while `review admission` matches `review admission`

#### Scenario: Criteria conflicts on a canonical PR precede issue commenting

- **WHEN** an open app canonical issue matches 7d/samples>=5 and a same-fingerprint canonical PR states 30d/samples>=50
- **THEN** reconciliation checks the PR conflict first and returns covered/none, not comment/reopen on the issue

#### Scenario: Decimal criterion boundaries include fractional tokens

- **WHEN** the candidate criterion is `p95 <= 5` and the existing body states `p95 <= 5.5`
- **THEN** the values conflict and reconciliation suppresses instead of confirming a prefix match

#### Scenario: Remainder reconciliation updates measurement-gap identity and checks all sources

- **WHEN** a measurement-gap candidate has a partial change remainder with a different mechanism/acceptance
- **THEN** the derived remainder candidate also replaces `gap.missingMeasurement` and `gap.acceptance`; an issue for the original mechanism does not suppress the remainder, while a foreign canonical measurement issue, matching pull request, full active change, or full private record for the remainder does suppress it with none

#### Scenario: Incomplete CLI app author remains unknown and comments require viewer confirmation

- **WHEN** GitHub CLI returns `{login:'app/', is_bot:true}` for a marker-lost issue or a bare app login such as `dsh-agent` for a comment without `viewerDidAuthor:true`
- **THEN** authorship stays unknown, pending creates/comments and run slots are preserved without resend; `viewerDidAuthor:true` confirms the bare login form, and a confirmed foreign author is not treated as the app

#### Scenario: Terminal recovery preserves report and research history

- **WHEN** an expired pending window is confirmed and reclaimed by another session with `report: runs/verified`, or a quiet/published completion carries an earlier report
- **THEN** the terminal record keeps that report reference and includes both the original and recovering session in researchSessions

#### Scenario: Measurement-gap remainder must be suitable and blank criteria stay private

- **WHEN** an active change or private record offers a measurement-gap remainder with blank acceptance/mechanism or gap exposure below the D8 floor, or a canonical issue/PR conflicts for the remainder fingerprint
- **THEN** the remainder is not published with create; the window stays covered/partial or covered/none from all four existing-work sources

#### Scenario: Mixed shared minimum operators cover every coordinated count

- **WHEN** acceptance says `minimum 3 observations and 5 runs` or `at least 3 observations and no fewer than five runs`
- **THEN** the effective minimum is five; four observations stay pending and five can improve, with digit and word counts sharing the applicable operators

#### Scenario: Numeric criteria use token boundaries

- **WHEN** an existing issue or PR body says `samples>=50` and the candidate criterion is `samples>=5`
- **THEN** the criteria conflict and the fingerprint is suppressed, not published or commented

#### Scenario: Canonical PR criteria conflict suppresses creation

- **WHEN** a canonical PR has the same fingerprint as the candidate but its body/fields state different interval or acceptance
- **THEN** reconciliation returns covered/none and no create action

#### Scenario: Empty criteria fields are not wildcards

- **WHEN** an issue or PR carries an empty acceptance list or its interval appears only as a numeric substring (17d vs 7d)
- **THEN** missing fields are confirmed only from complete body tokens; an empty list does not match arbitrary acceptance

#### Scenario: Conflicting criteria appear only in issue or PR body text

- **WHEN** a same-fingerprint canonical issue or related PR has no structured interval/acceptance fields but its body states a different interval or target
- **THEN** the text does not confirm the candidate criteria and suppresses the public action

#### Scenario: An active change or private record has no confirmed link

- **WHEN** an active change or private record omits component, mechanism, interval, or acceptance fields needed to confirm the candidate's criteria
- **THEN** it does not suppress the unrelated candidate

#### Scenario: A closed problem returns

- **WHEN** fresh evidence establishes a new unconfirmed occurrence of a previously closed canonical
  finding
- **THEN** the publisher reopens that issue with one confirmed occurrence comment

#### Scenario: A measurement enables an optimization

- **WHEN** a measurement issue leads to evidence establishing a separate optimization
- **THEN** the optimization receives its own stable title and fingerprint and links to the measurement issue

#### Scenario: An unrelated PR or word overlap does not suppress a finding

- **WHEN** a PR names another component/mechanism or interval/criteria, or a canonical issue shares only two generic words with the candidate mechanism
- **THEN** it does not cover the finding and is not chosen for a comment

#### Scenario: Same fingerprint with conflicting criteria

- **WHEN** the canonical issue with the same fingerprint records a different interval or acceptance criteria
- **THEN** creation and comments are suppressed for that candidate, selection moves to the next eligible candidate or measurement remainder, and the following window is not blocked

#### Scenario: A measurement remainder uses its proven identity

- **WHEN** a private record partially covers a measurement gap and proves an uncovered remainder
- **THEN** selection uses the remainder as the missing measurement, with the remainder's title, fingerprint, and acceptance criteria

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

The Host SHALL enforce one public finding per observation window independently of the publisher's new-issue cap, using a job lease and an atomic record in git-ignored `.dsh/backlog/performance/`. States SHALL be `claimed -> pending -> published`, `claimed -> quiet`, and `pending -> rejected`; rejected is terminal for pre-write sanitizer refusal and advances the cursor.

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

The Host SHALL atomically freeze window bounds, mode, type, candidate id, canonical trimmed title, fingerprint, occurrence, run id, intent, digests, and the verified safe body and draft labels through `freeze` before the first public write, and MUST NOT substitute another candidate. Freezing is idempotent for the same digest and refuses another; a trailing-space title or mismatched digest is refused. `backlog_publish` MUST verify matching intent, labels, and operation kind before token or write.

#### Scenario: Freeze is idempotent and refuses a different intent

- **WHEN** the claim holder freezes the same intent digest twice
- **THEN** the second freeze returns the same frozen record, and a freeze with a different digest is refused

#### Scenario: Publication is interrupted

- **WHEN** GitHub may have accepted the selected issue or comment before the Host recorded confirmation
- **THEN** the window remains `pending`, recovery reconciles that same intent, and no replacement finding
  is selected

#### Scenario: A draft is rejected

- **WHEN** the publisher rejects a selected finding for private content before any external write
- **THEN** the window becomes terminal `rejected`, retains the rejection and selection privately, sends nothing,
  attempts no alternate issue or comment, and the next scheduled window is free to claim its next instant

#### Scenario: A fresh session replays the frozen draft

- **WHEN** a new session claims a pending window after the original session stopped following freeze
- **THEN** the stored frozen body, canonical label order, title, occurrence, and digests reproduce the exact publisher input without reformatting

#### Scenario: Label permutations replay one frozen intent

- **WHEN** freeze stores one label order and a retry submits the same unique labels in another order
- **THEN** the digest and same-intent check are order-insensitive, the existing record is returned unchanged, and publication uses the stored order

#### Scenario: Publication ownership is rechecked before every external write

- **WHEN** another session takes over the expired lease after reopen but before a label edit or comment
- **THEN** the next guard reads the current owner and refuses the former session's operation before that write; a lease handoff preserves the original frozen logical run id

#### Scenario: Accepted create without a marker keeps every ambiguous pending entry

- **WHEN** publication of another finding searches unlabelled issues while pending finding A's stored title matches an issue with app or unknown authorship that lost its marker (or the read lacks body/title data)
- **THEN** pending A is preserved, its run slot remains occupied, other findings proceed only within their own limit, and retrying A with the stored title stops without a duplicate; only confirmed foreign authorship is excluded, and the rule is applied to each cleared pending entry

#### Scenario: Lost comment reply with incomplete author or body stays pending

- **WHEN** an occurrence comment was sent or may have been sent, a matching marker comment has a missing/incomplete author, or a pending occurrence sees an app comment returned without body text
- **THEN** the publisher treats the read as incomplete, preserves pendingEvents, sends no duplicate until verification is possible, and keeps the event journaled

#### Scenario: Publication bypasses the frozen intent

- **WHEN** a performance job calls `backlog_publish` without a matching frozen intent
- **THEN** the call is refused before any token or GitHub request and nothing is published

### Requirement: Terminal window states

A confirmed `published` outcome, a quiet outcome, and a terminal sanitizer `rejected` outcome SHALL be
terminal for their window, a `pending` window SHALL remain replayable with its frozen intent, and a
replay SHALL reuse the frozen selection. `pending` and recovery are mutually exclusive: recovery refuses
while pending exists, while journals with published/quiet/rejected records advance the cursor normally.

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

Preflight and publisher SHALL require the exact lower-case `performance-optimization` label; a case variant is refused and preflight reports the rename. An enabled performance job SHALL refuse when `labels.approval`, `labels.explore`, `labels.propose`, or `labels.apply` equals it case-insensitively, naming the configuration, and SHALL refuse a draft carrying such an owner label before any token or write.

#### Scenario: The approval label is configured as the performance label

- **WHEN** `.dsh/backlog.json` sets `labels.approval` to `performance-optimization`
- **THEN** the run stops before any write and the remedy names that configuration

#### Scenario: An owner request label collides with the required label

- **WHEN** `labels.explore`, `labels.propose`, or `labels.apply` equals `performance-optimization` case-insensitively, or a draft carries that owner label
- **THEN** preflight or the publisher guard refuses before any GitHub or token call and names the configuration/draft conflict

#### Scenario: Required label case differs

- **WHEN** the label inventory contains only `Performance-Optimization` or a draft passes that variant
- **THEN** preflight reports the rename and the publisher refuses before token, requiring exact lower-case `performance-optimization`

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

The job SHALL compare subsequent supported measurements with the recorded baseline and acceptance criteria of existing performance work under comparable conditions. All numeric acceptance minima for samples, runs, observations, measurements, trials, or forms SHALL be honored across all criteria, using the largest stated requirement. Required resource guardrails remain enforced.

#### Scenario: The target is reached

- **WHEN** comparable follow-up evidence meets the recorded target without an observed guardrail regression
- **THEN** the private report records the measured improvement and stops routine recurrence comments

#### Scenario: Alphanumeric modifiers remain eligible in minimum phrases

- **WHEN** acceptance says `minimum 5 E2E runs` or `at least 5 p95 measurements`
- **THEN** the minimum is five: four observations stay pending and five can improve; standalone numeric tokens are never swallowed as modifiers

#### Scenario: Freeze rejects mutable title suffixes and accepts documented forms

- **WHEN** freeze receives a structurally valid title containing a date, version (v1.2.3), percentage, rate, or #rank in either component or mechanism
- **THEN** it is refused with the window still claimed; `[Performance][Optimize] Workflows - eliminate repeated history verification` and `[Performance][Measure] Workflows - measure review request-to-admission latency` pass freeze unchanged using the publisher's ASCII ` - ` separator

#### Scenario: Every publisher authorization reads the clock freshly

- **WHEN** the lease expires during GitHub list/read calls or between a reopen and the next label/comment write
- **THEN** each authorizeWrite evaluates the clock function again, refuses the operation before that external write, and sends no create/comment/label edit

#### Scenario: Sentence word minima restrict the numeral vocabulary

- **WHEN** acceptance says `Collect five samples or more`, `Confirm five independent observations or more`, or `minimum 3 observations and 5 runs or more`
- **THEN** the effective minimum is the maximum of all parsed occurrences (five), and four samples remain pending while five can improve

#### Scenario: Equivalent numeric minima use the largest requirement

- **WHEN** acceptance criteria use `at least 3 samples` with `≥5 runs`, `>=5 runs`, `5+ samples`, or word-number/`or more` forms
- **THEN** verification remains pending below five observations and improves only when all criteria and guardrails are met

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
