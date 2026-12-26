# Spec Delta

## Purpose

Identify the largest supported opportunity to reduce the cost of obtaining a verified engineering
result while preserving quality, execution speed, verification, and owner autonomy. Publish actionable
optimizations or measurement requests and verify their subsequent effects.

## ADDED Requirements

### Requirement: Scheduled tokenomics investigation

The setup SHALL register `tokenomics` as a `discovery` job with skill `backlog-tokenomics`, disabled
by default, scheduled daily at 04:00 UTC, with cap 1. An enabled delivery SHALL start a fresh session
in the dedicated automation checkout and use the installed `openspec-explore` method for its read-only
investigation.

#### Scenario: Installation schedules nothing

- **WHEN** the setup is installed without an explicit tokenomics activation
- **THEN** no tokenomics task exists and no investigation starts

#### Scenario: An enabled job investigates engineering expenditure

- **WHEN** the scheduled tokenomics task starts after its prerequisites are satisfied
- **THEN** a fresh session applies the tokenomics skill and exploration method and retains a private
  report of the measured and unavailable areas

#### Scenario: Performance tuning is disabled

- **WHEN** tokenomics is enabled and performance tuning is disabled
- **THEN** the tokenomics investigation remains available independently of the performance job

### Requirement: Project-scoped evidence collection

The read-only `tokenomics_evidence` tool SHALL accept `window`, `root`, and optional `exclude` session
identifiers. It SHALL require a caller bound to the enabled tokenomics job, its registry, and its
automation checkout. It SHALL measure only the bound main project using the shared observability
collection semantics. Additional exclusions MUST NOT broaden the population.

The binding SHALL be proved by the Host schedule delivery: the calling session's opening non-context
user message SHALL carry producer source `schedule`, a one-shot reminder with `schedule_id_json` and
`reminder_prompt_json`, and that schedule id SHALL match the active managed tokenomics task in the
checkout task binding whose stored prompt carries the matching registry, job, and automation checkout
marker. A textual prompt marker alone MUST NOT authorize collection.

#### Scenario: Scheduled collection uses the main project

- **WHEN** the authorized job requests evidence from its bound main project while running in the
  automation checkout
- **THEN** the measured workload belongs to the main project and unrelated workspaces are excluded

#### Scenario: An ordinary session supplies the correct root

- **WHEN** a caller supplies the correct root without the scheduled tokenomics task binding
- **THEN** collection refuses the call before reading project evidence or tariff configuration

#### Scenario: A textual marker is copied into an ordinary session

- **WHEN** an ordinary user session supplies the bound root and an opening prompt containing the
  tokenomics task marker text
- **THEN** collection refuses the call before reading project evidence or tariff configuration

#### Scenario: A scheduled delivery belongs to another task or job

- **WHEN** the opening message is schedule-produced but its schedule id or reminder prompt does not
  match the active managed tokenomics task bound to this checkout
- **THEN** collection refuses the call before reading project evidence or tariff configuration

#### Scenario: Another discovery job requests access

- **WHEN** a session bound to another backlog job invokes the tokenomics evidence tool
- **THEN** collection refuses the call without reading the tokenomics population

#### Scenario: A disabled job requests evidence

- **WHEN** the tokenomics job is disabled and a previously authorized session requests evidence
- **THEN** collection refuses the call and reads no project evidence

#### Scenario: Project resolution fails

- **WHEN** the supplied root is unrelated, unreadable, or unresolved
- **THEN** collection fails with a remedy and never falls back to all workspaces

#### Scenario: Matching investigations share measurement semantics

- **WHEN** tokenomics and performance tuning examine identical authorized populations and time bounds
- **THEN** their common episode, attribution, interval, and coverage measurements agree

### Requirement: Bounded evidence response and failure reporting

A successful evidence call SHALL return one size-bounded aggregate containing `window`, `mode`,
`sources`, `coverage`, `usage`, `cost`, `outcomes`, `effectiveness`, `guardrails`, `candidates`,
`research`, `missing`, and `omitted`. A required-source failure or invalid request SHALL return
`ok: false`, a reason, and one actionable remedy. Optional-source limitations SHALL remain explicit.

#### Scenario: A supported window is collected

- **WHEN** the required sources are readable for a supported observation window
- **THEN** the response identifies the bounds, measurement basis, supported values, coverage,
  limitations, and candidate evidence

#### Scenario: The response reaches its bound

- **WHEN** candidate evidence exceeds the response limit
- **THEN** the response reports omitted counts and the resulting coverage limitation without
  returning an unbounded event dump

#### Scenario: The episode detail sample is capped

- **WHEN** the eligible cohort contains more episodes than the returned episode detail limit
- **THEN** the response reports the omitted episode count while outcome counts, verified results,
  percentiles, and cost per verified result remain computed over the complete eligible cohort

#### Scenario: A required source fails

- **WHEN** the authorized session trajectories cannot be read
- **THEN** the response contains `ok: false`, the reason, and one remedy without fabricated
  measurements or a successful empty result

#### Scenario: An optional source is unavailable

- **WHEN** workflow evidence or attributable billing information is unavailable
- **THEN** the response preserves supported measurements and names the unavailable dimensions in
  `missing`

#### Scenario: A sample is absent

- **WHEN** no usable sample exists for a requested distribution
- **THEN** the response reports the missing sample and unknown percentiles

#### Scenario: Sensitive evidence stays outside the response

- **WHEN** underlying records contain transcripts, tool arguments, credentials, or commercial terms
- **THEN** the aggregate response contains none of those raw values and exposes no private tariff table

### Requirement: Read-only investigation and bounded reproduction

The investigation SHALL permit passive analysis, recomputation, and at most one isolated reproduction
within a 30-minute investigation budget. It MUST NOT modify tracked files, either checkout's index,
profiles, session stores, retrospective positions, or review records. It MUST NOT implement a finding,
add instrumentation, install dependencies, create an OpenSpec change, commit, or grant approval.

#### Scenario: Collection is repeated

- **WHEN** identical evidence and bounds are collected twice
- **THEN** the supported measurements agree and collection writes no files or operational progress

#### Scenario: An isolated reproduction is possible

- **WHEN** an existing safe fixture can establish the selected candidate's mechanism
- **THEN** the investigation uses a throwaway environment for at most three repetitions and five
  combined minutes inside its investigation budget

#### Scenario: Reproduction requires intervention

- **WHEN** reproduction requires a production edit, dependency installation, production workflow,
  new instrumentation, live rebuild, or interruption of a live review
- **THEN** the investigation skips the intervention and records the limitation privately

#### Scenario: The investigation reaches its time limit

- **WHEN** the investigation budget expires
- **THEN** research stops and only a finding already satisfying the applicable evidence requirements
  remains eligible for publication

#### Scenario: An optimization is established

- **WHEN** the investigation establishes a reproducible optimization
- **THEN** it prepares the finding and leaves implementation and approval to the existing owner gates

### Requirement: Explicit cost measurement modes

Every comparison SHALL identify its measurement mode, unit, population, and coverage. `billed` SHALL
use attributable confirmed provider charges, `estimated` SHALL use recorded usage and applicable owner
tariffs, and `resource` SHALL preserve native measured units. The investigation MUST NOT combine
incompatible currencies, billing arrangements, or resource units into one ranking.

#### Scenario: A confirmed charge and an estimate describe the same work

- **WHEN** attributable confirmed billing evidence and a tariff estimate cover the same consumption
- **THEN** the confirmed charge takes precedence and the consumption contributes once

#### Scenario: Confirmed charges establish cost per verified result

- **WHEN** a comparable cohort has full coverage, sufficient verified results, and attributable
  confirmed provider charges in one compatible currency
- **THEN** its cost per verified result uses the full comparable confirmed charges and the cohort's
  verified-result denominator, while native resource quantities remain separately reported

#### Scenario: A general invoice and its route detail cover the same expenses

- **WHEN** an unqualified confirmed charge and its route-qualified detail charges reference the same
  expenses for a fully covered cohort and reconcile to one compatible total
- **THEN** the overlapping detail is counted once, billing coverage remains complete, and cost per
  verified result uses the comparable total once

#### Scenario: Charge independence cannot be established

- **WHEN** confirmed charges overlap or a general charge coexists with detail without references
  and amounts proving whether the detail duplicates or adds to the general charge
- **THEN** monetary cost per verified result remains unknown and no combined total is fabricated,
  while native resource metrics remain separately reported

#### Scenario: Confirmed charges are incompatible

- **WHEN** supported confirmed charges for a cohort use incompatible currencies or cannot establish
  a complete comparable basis
- **THEN** the monetary cost per verified result remains unknown and no fabricated combined total is
  returned

#### Scenario: Confirmed charge populations scope measured coverage

- **WHEN** confirmed charges use an unqualified `default` population, a measured route population,
  an `attempts` population, or a population matching no measured cohort member
- **THEN** `default` covers the whole measured cohort, route-qualified charges cover only their
  measured routes, `attempts` covers only attributed independent attempts, and an unmatched
  population establishes no coverage; route-qualified charges establish complete coverage only when
  every measured route and attributed attempt population is covered in one compatible currency, with
  every confirmed charge population matching a measured route or attributed attempt population

#### Scenario: Confirmed charges cover only part of the measured cohort

- **WHEN** attributable confirmed charges leave any measured route or attributed attempt population
  without a confirmed charge, or a charge population matches no measured cohort population
- **THEN** billing coverage relative to the measured cohort is incomplete, the monetary cost per
  verified result remains unknown, and native resource metrics remain separately reported

#### Scenario: Fully covered routes have an extra unmatched charge

- **WHEN** confirmed charges cover every measured route in one currency but an additional confirmed
  charge names a route outside the measured cohort
- **THEN** billing coverage is incomplete, the unmatched charge cannot enter whole-cohort monetary
  effectiveness, monetary cost per verified result remains unknown, and native resource metrics stay
  separately reported

#### Scenario: Only tariff-based evidence is available

- **WHEN** the relevant usage components and applicable owner tariffs are available without confirmed
  charges
- **THEN** the comparison uses `estimated` and identifies its measurement basis

#### Scenario: Monetary evidence is unavailable

- **WHEN** native resource consumption is recorded without an applicable tariff or confirmed charge
- **THEN** the investigation uses `resource` and leaves monetary expenditure unknown

#### Scenario: Monetary and quota measurements coexist

- **WHEN** one candidate concerns metered expenditure and another concerns subscription quota
- **THEN** the investigation preserves separate comparisons and makes no unsupported combined
  monetary claim

#### Scenario: A material contender cannot be compared

- **WHEN** incompatible measurement bases prevent a defensible overall winner
- **THEN** the investigation preserves the supported comparisons privately and evaluates whether a
  qualifying measurement gap blocks selection

### Requirement: Component-level usage pricing

The investigation SHALL calculate
`EstimatedCost = (I * Pi + R * Pr + W * Pw + O * Po) / 1000000` using `inputTokens`,
`cacheReadTokens`, `cacheWriteTokens`, and `outputTokens` with their respective per-million rates.
It SHALL use the execution route recorded in `assistant/message.data.message.source`. It MUST NOT use
`totalTokens` as a pricing input or count reasoning already included in output twice.

#### Scenario: All usage components are present

- **WHEN** a message contains uncached input, cache reads, cache writes, and output with applicable
  rates
- **THEN** each component is priced independently and the four contributions are summed once

#### Scenario: The aggregate total is absent

- **WHEN** all four components and applicable rates are available but `totalTokens` is absent
- **THEN** the estimated cost remains available and equals the component calculation

#### Scenario: The aggregate total disagrees with the components

- **WHEN** `totalTokens` differs from the sum of the four valid recorded components
- **THEN** changing the aggregate total alone cannot change the estimated cost

#### Scenario: Codex usage is already normalized

- **WHEN** a Codex message reports DSH usage with uncached input, cache classes, output, and reasoning
- **THEN** the calculation uses the reported DSH components without subtracting cached input again
  or adding reasoning to output again

#### Scenario: The title request uses a different route

- **WHEN** an assistant message and a session title request declare different provider or model routes
- **THEN** the assistant message's own execution route determines its tariff applicability

#### Scenario: A default model remains unresolved

- **WHEN** a route uses a default model sentinel without supported resolution or an explicitly
  applicable tariff
- **THEN** the investigation reports the route limitation and leaves the affected monetary estimate
  unknown

### Requirement: Missing usage and unknown prices

The investigation SHALL preserve the distinction between absent, invalid, and explicitly zero usage
components and rates. A missing required component or unknown rate for positive consumption SHALL leave
the affected complete estimate unknown. It MUST NOT infer missing usage from text, elapsed time,
tool arguments, or output length.

#### Scenario: A usage component is absent

- **WHEN** recorded usage omits a required component
- **THEN** the affected complete estimate remains unknown and the component coverage reflects the
  omission

#### Scenario: A component is explicitly zero

- **WHEN** a message explicitly records zero cache-write tokens without a cache-write price
- **THEN** the cache-write contribution is zero and the remaining supported components can be priced

#### Scenario: A rate is explicitly zero

- **WHEN** a valid applicable tariff explicitly assigns a zero rate to a positive component
- **THEN** that component contributes a measured zero monetary amount

#### Scenario: A positive component has no price

- **WHEN** recorded positive cache-read consumption has no applicable cache-read rate
- **THEN** the resource measurement remains visible and the complete monetary estimate remains unknown

#### Scenario: A message has no usage

- **WHEN** an assistant message contains no usage record
- **THEN** message and applicable step coverage reflect the missing evidence and no token estimate
  is derived from its content

#### Scenario: A count is invalid

- **WHEN** a usage component is negative, non-finite, or otherwise invalid
- **THEN** the invalid value is excluded from supported calculations and the affected population
  remains visible in the coverage statement

### Requirement: Machine-local tariff resolution

The investigation SHALL read optional owner-managed `tariffs` from `.dsh/tokenomics.json` in the
bound main checkout, independently of `.dsh/backlog.json`. It SHALL resolve entries by provider,
model, and consumption timestamp using inclusive `effectiveFrom` and exclusive optional `effectiveTo`.
It MUST NOT bundle commercial values, substitute another route's price, or access billing credentials.

#### Scenario: The tariff file is absent

- **WHEN** the owner has supplied no tariff file
- **THEN** resource investigation remains available and monetary coverage reports the missing
  configuration

#### Scenario: Consumption occurs at a tariff boundary

- **WHEN** one interval ends at the instant another interval for the same route begins
- **THEN** each message's consumption is priced at its own timestamp: consumption at that instant
  uses the new interval and consumption immediately before it uses the earlier interval, so the
  complete cost changes when volume is redistributed across the boundary

#### Scenario: An open-ended interval applies

- **WHEN** a valid matching tariff has an inclusive start and no end
- **THEN** it applies to supported consumption at or after its start until another valid boundary
  is established

#### Scenario: The route has overlapping intervals

- **WHEN** two tariff entries for the same provider and model overlap
- **THEN** the affected monetary calculation is refused and the diagnostic identifies the offending
  configuration field without exposing commercial values

#### Scenario: Tariff configuration is invalid

- **WHEN** an entry contains an inverted interval, invalid timestamp, unsupported billing mode,
  negative or non-finite rate, or monetary value without currency
- **THEN** the affected calculation is unavailable and the diagnostic identifies the invalid field

#### Scenario: A route has no matching tariff

- **WHEN** the configured provider, model, or effective interval does not match the recorded consumption
- **THEN** the investigation preserves the unmatched consumption in resource mode without selecting
  a neighboring route or historical price

### Requirement: Subscription and quota accounting

The investigation SHALL report measured quota consumption and confirmed additional charges separately.
A private fixed-subscription allocation SHALL require an owner-supplied allocation basis and complete
billing-period consumption. A reduction in allocated consumption MUST NOT be presented as a confirmed
reduction in subscription payments.

#### Scenario: Subscription allocation is supported

- **WHEN** the owner supplies a fixed subscription amount and allocation basis with complete positive
  billing-period quota consumption
- **THEN** the private allocation equals
  `SubscriptionAmount * TaskQuotaUnits / BillingPeriodQuotaUnits` and is identified as an allocation

#### Scenario: The allocation denominator is unavailable

- **WHEN** complete billing-period consumption is missing or zero
- **THEN** the allocation remains unknown and available native quota measurements remain visible

#### Scenario: The allocation basis or billing period is incomplete

- **WHEN** a tariff supplies a fixed subscription amount and positive consumption but omits
  `allocationBasis`, `billingPeriodFrom`, or `billingPeriodTo`, or covers only part of the period
- **THEN** the allocation remains unknown and available native quota measurements remain visible

#### Scenario: Consumption falls under a fixed subscription

- **WHEN** measured quota consumption decreases while the fixed payment remains unchanged
- **THEN** the reported improvement identifies the quota reduction and makes no confirmed payment
  saving claim

#### Scenario: Additional charges are confirmed

- **WHEN** a subscription includes an attributable additional provider charge
- **THEN** the confirmed additional charge remains distinguishable from the fixed allocation and
  recorded quota consumption

### Requirement: Exactly-once attribution of delegated work

The investigation SHALL reconstruct human-request episodes using existing observability semantics,
exclude inherited prefixes at `inheritedEventCount`, and count each owned consumption event once.
Joined child work SHALL contribute once to its parent episode. Unlinked child consumption and work
outside episodes SHALL remain separate coverage categories.

#### Scenario: A child inherits its parent's history

- **WHEN** a child contains copied parent events followed by its own model executions
- **THEN** the parent prefix contributes once and only the child's own executions increase attributed
  consumption

#### Scenario: Several children execute in parallel

- **WHEN** multiple child sessions support one parent episode
- **THEN** each child's supported consumption contributes once to the episode regardless of temporal
  overlap and none creates an independent verified result

#### Scenario: A child overlaps the window without its parent

- **WHEN** child consumption falls inside the window and the originating human message precedes it
- **THEN** the available parent chain is used to reconstruct the episode and the child remains
  attributable where supported

#### Scenario: A child's parent exists without an attributable episode

- **WHEN** a recorded parent exists but the child cannot be associated with an episode
- **THEN** the child and its measured consumption remain visible as unlinked without invented
  ownership or inclusion in an unrelated result

#### Scenario: Work occurs outside an episode

- **WHEN** recorded consumption occurs before the first human message or outside the supported
  episode boundaries
- **THEN** the investigation preserves that consumption separately from the result cohort

### Requirement: Exactly-once accounting of unsuccessful attempts

The investigation SHALL include independently attributable failed attempts, retries, cancellations
with recorded usage, and rework. It SHALL inspect structured usage in `assistant/attempt.data.stream`
and establish its producer semantics and relationship to committed messages before inclusion.
Unresolved attempt consumption MUST remain separate from authoritative totals.

#### Scenario: A failed attempt consumed resources

- **WHEN** an unsuccessful attempt reports an independent usage delta and a later retry succeeds
- **THEN** the attributed consumption includes both attempts exactly once

#### Scenario: A stream repeats cumulative snapshots

- **WHEN** the producer supplies successive cumulative usage snapshots for one execution
- **THEN** the supported consumption is counted once according to that producer's semantics

#### Scenario: A committed message already accounts for an attempt

- **WHEN** attempt evidence and a committed assistant message represent the same consumption
- **THEN** the consumption contributes once to the accounting result

#### Scenario: Equal counts describe different attempts

- **WHEN** two independently identified attempts report identical token counts
- **THEN** both contributions remain counted and equality of counts alone does not establish a duplicate

#### Scenario: Attempt ownership cannot be established

- **WHEN** an attempt contains usage whose relationship to other recorded consumption is ambiguous
- **THEN** the investigation reports the unresolved consumption and its coverage limitation separately

### Requirement: Cost per verified result

The primary effectiveness metric SHALL be
`CostPerVerifiedResult = Sum(AttributedCostOfAllAttemptsInCohort) / VerifiedResultsInCohort`.
A verified result SHALL require a completed episode and a `done` checkpoint with non-empty verification
evidence. The numerator and denominator SHALL share eligibility, measurement basis, observation horizon,
and cutoff.

#### Scenario: Unsuccessful work belongs to the measured cohort

- **WHEN** comparable attempts include failed executions, retries, and verified completions
- **THEN** supported costs of all attributable attempts enter the numerator and only verified
  completions enter the denominator

#### Scenario: Completion lacks verification evidence

- **WHEN** an episode completes without a `done` checkpoint carrying non-empty verification evidence
- **THEN** the episode remains a completed unverified result and does not increase the denominator

#### Scenario: The episode sample is smaller than the cohort

- **WHEN** the bounded response carries only a capped sample of the eligible episodes
- **THEN** the cost numerator, verified-result denominator, outcome distribution, and percentiles
  still cover the complete eligible cohort

#### Scenario: An episode starts before the window and spends inside it

- **WHEN** an episode started before the observation window records consumption, completes, and has
  verified evidence inside the window
- **THEN** its in-window consumption remains in event-time window totals and is reported separately
  as outside the start-time eligible cohort, while cohort outcome counts, verified-result
  denominator, distributions, and the cost numerator and denominator cover only episodes that
  started in the window; an otherwise complete eligible cohort remains measurable

#### Scenario: Crossing work has incomplete usage components

- **WHEN** an episode started before the observation window records incomplete component usage inside
  it while the start-time eligible cohort's assistant messages have complete components
- **THEN** the effectiveness resource basis uses component coverage of the eligible cohort and stays
  measurable, while event-time window component coverage and the missing diagnostic disclose the
  incomplete crossing record separately from cohort efficiency

#### Scenario: A checkpoint continues work

- **WHEN** a checkpoint carries verification entries with outcome `continue`
- **THEN** that checkpoint does not establish a verified result

#### Scenario: There are no verified results

- **WHEN** the applicable cohort contains zero verified completions
- **THEN** the effectiveness value is unknown and no division by zero occurs

#### Scenario: Lower expenditure produces fewer verified results

- **WHEN** an alternative reduces total expenditure but increases cost per verified result
- **THEN** the alternative cannot qualify as an economic improvement

#### Scenario: Work is still in progress

- **WHEN** episodes remain open at the cohort cutoff
- **THEN** work in progress and its effect on comparability remain visible and later completions do
  not enter that cutoff's denominator

#### Scenario: Resource effectiveness is measured

- **WHEN** a comparable cohort supports native resource measurements without monetary pricing
- **THEN** the metric identifies the applicable native unit per verified result

#### Scenario: A review or merge is observed

- **WHEN** a review PASS or merged change exists without a demonstrated relationship to a verified
  episode
- **THEN** it cannot independently increase the verified-result count or establish human acceptance

### Requirement: Fixed observation windows and cohort accounting

For scheduled UTC instant `T`, the investigation SHALL use `current` `[T-24h, T)`, `previous`
`[T-48h, T-24h)`, `recent` `[T-7d, T)`, and `historical` `[T-30d, T)`. It SHALL attribute work by event
time, select episodes by start, report event-time window spend separately from start-time
eligible-cohort effectiveness aggregates, and evaluate effectiveness over comparable seven- to
thirty-day observations with stated cutoffs.

#### Scenario: Consumption crosses a daily boundary

- **WHEN** an episode records consumption on both sides of a daily boundary
- **THEN** the adjacent windows attribute each event once and their combined consumption reconciles
  with the complete interval

#### Scenario: An event occurs at the upper boundary

- **WHEN** consumption is recorded exactly at `T`
- **THEN** it is excluded from the window ending at `T` and belongs to the following applicable window

#### Scenario: A baseline completion occurs after its cutoff

- **WHEN** a baseline episode completes after the end of its observation window
- **THEN** the baseline retains the outcome observed at its own cutoff

#### Scenario: Historical observations overlap

- **WHEN** an execution occurs in both the recent and historical windows
- **THEN** the overlapping execution cannot count as two independent comparison samples

#### Scenario: Daily verified completions are sparse

- **WHEN** the current day has insufficient verified completions for an effectiveness comparison
- **THEN** the investigation evaluates comparable longer observations and reports insufficient
  evidence when those observations also fall short

#### Scenario: Historical frequency exceeds current exposure

- **WHEN** a scenario occurred frequently in the historical window and once in the current window
- **THEN** today's ranking uses the single confirmed current occurrence and preserves the
  requested-window and historical frequency as supporting context

#### Scenario: A single current firing has no matched current control

- **WHEN** a signal fires once in the current window without an eligible control episode today while
  requested-window historical matched cohorts satisfy the comparative sample requirement
- **THEN** confirmed current exposure is one actual current firing, the matched sample counts and
  median comparison remain from the requested window, and the comparative candidate qualifies for
  daily ranking without treating the current matched sample size as occurrence frequency

#### Scenario: Longer-window selectors have no current manifestation

- **WHEN** current, previous, recent, and historical evidence selectors are collected while the
  scenario has no manifestation in the current `[T-24h, T)` window
- **THEN** every selector reports zero confirmed current exposure for the historical-only candidate
  or gap, preserves requested-window observed exposure and sample counts as history, ranks nothing
  from that candidate as current, and selects no public finding

#### Scenario: A boundary-start episode spends inside a daily window

- **WHEN** an episode starts before a window and records consumption inside it
- **THEN** event-time window totals include that in-window consumption, the episode stays outside the
  start-time eligible cohort, and cohort outcome counts, distributions, and effectiveness remain
  measured over the complete eligible cohort

### Requirement: Scheduled occurrence derivation

The Host SHALL resume an unfinished recorded occurrence before selecting a later recurrence.
Otherwise it SHALL derive `T` from the registry recurrence and the last completed window. An empty
journal SHALL select the latest recurrence no later than run start. Multiple unmatched recurrences
SHALL stop the investigation with a remedy. A completed occurrence MUST NOT publish again.

#### Scenario: Delivery is late

- **WHEN** the 04:00 UTC occurrence begins at 04:17 UTC
- **THEN** the current observation window ends at 04:00 UTC

#### Scenario: An interrupted occurrence is resumed

- **WHEN** a claimed or pending occurrence exists and a later recurrence is available
- **THEN** the Host resumes the unfinished occurrence with its original bounds

#### Scenario: The first delivery has no journal

- **WHEN** the job first runs several days after its recurrence began
- **THEN** it uses the most recent eligible recurrence without inventing earlier runs

#### Scenario: Several scheduled occurrences were missed

- **WHEN** multiple unmatched recurrences follow the last completed occurrence and no unfinished
  decision exists
- **THEN** the Host reports an ambiguous missed period with a remedy and makes no publication

#### Scenario: A completed occurrence is replayed

- **WHEN** a new session receives an already completed occurrence
- **THEN** the stored outcome is returned without another selection or public write

### Requirement: Attainable baseline and recoverable daily expenditure

For each candidate the investigation SHALL calculate
`DailySaving = Sum(ObservedCost - AttainableBaselineCost)` over current affected executions.
It SHALL prefer controlled removal, comparable successful work, confirmed comparable history, then a
demonstrably attainable budget. It MUST preserve required work, negative savings, and the original
measurement unit.

#### Scenario: A controlled baseline exists

- **WHEN** a controlled measurement removes the suspected cause while preserving the engineering result
- **THEN** the investigation prefers it over an unrelated historical median and records the comparison
  conditions

#### Scenario: A budget has no demonstrated attainment

- **WHEN** measured consumption exceeds a stated budget without evidence that equivalent work can meet it
- **THEN** the excess remains a private signal and cannot establish recoverable savings

#### Scenario: An alternative increases expenditure

- **WHEN** the supported alternative costs more than the observed execution
- **THEN** the calculation preserves a negative saving and excludes the alternative from optimization
  publication

#### Scenario: Two symptoms share one mechanism

- **WHEN** repeated context transmission and redundant tool output describe overlapping consumption
  from one demonstrated mechanism
- **THEN** the investigation groups the related evidence and never adds overlapping savings into a
  promised total

#### Scenario: A large cache-read share is observed

- **WHEN** cached input dominates aggregate usage without a demonstrated removable cause
- **THEN** the investigation reports measured exposure and leaves recoverable savings unknown

#### Scenario: Comparative daily saving sums current executions

- **WHEN** two comparative candidates have the same matched per-episode median cost difference but
  different confirmed current-window firing counts
- **THEN** `DailySaving` sums the difference over each candidate's confirmed current-window affected
  executions, the per-episode median difference remains the comparative metric, ranking orders by
  conservative daily saving, and daily saving stays unknown when current exposure is unconfirmed

#### Scenario: Different signals share one measured population

- **WHEN** two comparative candidates come from different signals but the same measured episode
  population and measurement basis, with different confirmed current-window firing counts
- **THEN** they rank together by conservative daily saving and the higher-saving candidate leads
  without withholding a global winner, while truly different measured populations remain incompatible

### Requirement: Evidence qualification and deterministic ranking

The investigation SHALL distinguish private `signal`, rankable `measured`, and publishable `verified`
evidence. A verified optimization SHALL have current exposure, a demonstrated mechanism, a positive
supported lower saving bound, sufficient independent observations and coverage, satisfied guardrails,
and a verification method. Comparable candidates SHALL rank by conservative daily saving, evidence
quality, persistence, then stable identity.

#### Scenario: A candidate lacks an attainable baseline

- **WHEN** an anomaly has measured exposure but no supported comparison
- **THEN** it remains a private signal and cannot enter the optimization ranking

#### Scenario: Independent direct observations are counted

- **WHEN** one execution performs hundreds of repeated operations
- **THEN** those operations contribute to exposure and count as one independent execution toward
  the initial minimum of three direct observations within seven days

#### Scenario: Comparative evidence is insufficient

- **WHEN** a comparative claim has ten independent observations on one side and nine on the other
- **THEN** it falls below the initial minimum of ten per side and cannot establish a verified comparison

#### Scenario: Statistical evidence is insufficient

- **WHEN** a statistical hypothesis has fewer than twenty independent observations on either side
- **THEN** the initial policy reports insufficient evidence for that statistical claim

#### Scenario: Coverage is insufficient

- **WHEN** applicable measurement coverage is below the initial 80% threshold or a missing material
  dimension could reverse the conclusion
- **THEN** the optimization is withheld and the affected population is identified

#### Scenario: Supported saving bounds are available

- **WHEN** supported lower and upper saving bounds `L` and `U` have a positive sum
- **THEN** the estimate equals `(U + L) / 2`, relative uncertainty equals `(U - L) / (U + L)`,
  and uncertainty is identified as sensitivity to assumptions

#### Scenario: The supported range is too wide

- **WHEN** relative uncertainty exceeds the initial 25% maximum or the lower saving bound is not positive
- **THEN** the candidate cannot qualify as a verified optimization

#### Scenario: Candidate enumeration changes

- **WHEN** the same comparable candidates are supplied in a different order
- **THEN** their ranking and selected winner remain unchanged

### Requirement: Quality, speed, verification, and autonomy guardrails

The investigation SHALL compare eligible cohorts using existing scorecards and applicable hypotheses.
A verified optimization MUST preserve verified and overall completion, required verification,
owner autonomy, and comparable p50 and p90 active execution time. Failure and interruption rates
MUST NOT increase. A missing material guardrail SHALL block the optimization claim.

#### Scenario: Scorecard cohorts are compared

- **WHEN** eligible episodes with and without a signal are available
- **THEN** the shared evidence response carries the bounded matched scorecard comparison preserving
  tool-call size matching, week matching, sample counts, deltas, and disclosure of any relaxed week
  matching, and those results feed the guardrail checks and comparative candidate qualification

#### Scenario: A matched speed regression blocks an optimization

- **WHEN** a matched signal cohort shows lower token consumption but slower comparable p50 or p90
  active time
- **THEN** the comparison identifies the active-time guardrail regression and candidate
  qualification cannot produce a verified optimization from that association

#### Scenario: Workload conditions differ

- **WHEN** task type, provider route, tariff period, cache state, or required verification differs
  materially between populations
- **THEN** the investigation establishes comparability or withholds the unsupported comparison

#### Scenario: Verified share improves through abandonment

- **WHEN** verified share among completed episodes rises while completion among eligible attempts falls
- **THEN** the candidate fails the overall completion guardrail

#### Scenario: Execution becomes slower

- **WHEN** an alternative reduces expenditure but worsens comparable p50 or p90 active minutes
- **THEN** the candidate cannot be published as a verified optimization

#### Scenario: Required verification is removed

- **WHEN** lower resource consumption depends on skipping required tests, review, or checkpoints
- **THEN** the candidate fails the verification guardrail

#### Scenario: Owner intervention increases

- **WHEN** an alternative requires more owner intervention to obtain a comparable result
- **THEN** the candidate fails the autonomy guardrail

#### Scenario: A material guardrail is unavailable

- **WHEN** the evidence cannot establish a material quality, speed, verification, or autonomy condition
- **THEN** the investigation withholds the optimization and records the missing evidence

#### Scenario: A scorecard reports an association

- **WHEN** a matched scorecard shows lower consumption without an established causal mechanism
- **THEN** the comparison remains supporting evidence and cannot independently establish a verified
  optimization

### Requirement: Finding selection and quiet completion

The job SHALL select at most one public finding per fixed window. It SHALL prefer a verified
`optimization`, otherwise select a qualifying `measurement-gap`, and otherwise complete `quiet`.
Both finding types SHALL use the `tokenomics` label. Publication failure MUST NOT trigger selection
of an alternative finding.

#### Scenario: Both finding types qualify

- **WHEN** a verified publishable optimization and an actionable measurement gap are available
- **THEN** the investigation selects the highest-ranked eligible optimization

#### Scenario: Only a measurement gap qualifies

- **WHEN** no optimization qualifies and measured consumption has a specific blocking measurement gap
- **THEN** the investigation selects one eligible measurement finding

#### Scenario: Neither finding type qualifies

- **WHEN** the investigation establishes neither a verified optimization nor a qualifying measurement
  gap
- **THEN** the window completes `quiet` with a private report and no GitHub write

#### Scenario: A historical candidate has no current exposure

- **WHEN** recent history supports a comparative or measurement-gap candidate but its scenario does
  not occur in the current window
- **THEN** the candidate has zero confirmed current exposure, remains private, and cannot consume the
  current publication allowance

### Requirement: Actionable measurement gaps and initial child attribution investigation

A measurement finding SHALL identify observed consumption, the exact missing measurement, the blocked
decision, existing sources checked, the smallest sufficient intervention, and bounded acceptance
criteria. Recoverable savings SHALL remain unknown. The first measurement investigation SHALL evaluate
unlinked child-session consumption and existing attribution evidence.

#### Scenario: The historical child attribution gap is investigated

- **WHEN** the initial investigation evaluates the seven-day observation of 53 unlinked child sessions,
  49 with usage accounting for 252,148,939 recorded tokens
- **THEN** it checks parent links, delegation records, workflow evidence, and episode boundaries,
  reports the observed exposure, and makes no assumption that the consumption is removable

#### Scenario: Existing evidence resolves ownership

- **WHEN** supported existing evidence identifies the originating operation and episode
- **THEN** the investigation uses that relationship and requests no redundant instrumentation

#### Scenario: Existing evidence cannot resolve ownership

- **WHEN** unresolved child consumption blocks a decision about delegation effectiveness
- **THEN** the proposed measurement identifies the missing relationship and acceptance checks for
  idle gaps, continuation, parallel children, inherited prefixes, adjacent windows, and exactly-once
  accounting

#### Scenario: Only a missing event percentage is available

- **WHEN** measurement coverage is known by event count without the corresponding consumption
- **THEN** the investigation does not multiply aggregate consumption by the missing-event percentage
  to claim missing expenditure

#### Scenario: Several measurement gaps qualify

- **WHEN** multiple actionable gaps have supported exposure in comparable units
- **THEN** the investigation ranks them by measured affected exposure and preserves unknown
  recoverable savings

#### Scenario: A missing metric has no demonstrated effect

- **WHEN** a tariff, field, or source is absent without measured exposure and a specific blocked decision
- **THEN** the limitation remains private and creates no measurement issue

### Requirement: Canonical finding identity and existing work reconciliation

Optimization titles SHALL use `[Tokenomics][Optimize] <component> - <stable mechanism>` and measurement
titles SHALL use `[Tokenomics][Measure] <component> - <missing measurement>`. The job SHALL reconcile
stable identities with open and closed issues, related pull requests, active changes, private records,
and performance findings before selecting a public action.

#### Scenario: Observations change between days

- **WHEN** a recurring finding has different counts, prices, dates, percentages, versions, or ranks
- **THEN** its canonical title and fingerprint remain stable

#### Scenario: Measurement enables an optimization

- **WHEN** a previous measurement finding supplies evidence for a distinct verified optimization
- **THEN** the optimization receives its own stable identity and links to the measurement issue

#### Scenario: A related change fully covers the finding

- **WHEN** an active change fully covers the mechanism and no eligible canonical issue exists
- **THEN** the investigation preserves the association privately and suppresses duplicate creation

#### Scenario: An eligible canonical issue already exists

- **WHEN** the selected finding has fresh evidence and an eligible open canonical issue
- **THEN** the publisher adds one occurrence comment without replacing the existing description

#### Scenario: An equivalent issue belongs to another author

- **WHEN** an existing issue from another author already covers the proposed intervention
- **THEN** the investigation preserves that issue and suppresses automatic duplication

#### Scenario: A performance finding covers the same mechanism

- **WHEN** performance tuning has already identified equivalent affected work and acceptance criteria
- **THEN** the investigation reconciles the shared mechanism despite different job fingerprints

#### Scenario: Only part of a candidate is covered

- **WHEN** existing work covers part of an observed loss
- **THEN** only an independently supported uncovered remainder remains eligible for publication

#### Scenario: The highest-ranked candidate has no eligible public action

- **WHEN** the ranking leader cannot receive a public update and another candidate qualifies
- **THEN** the investigation selects the highest-ranked eligible candidate, preserves its actual rank,
  and explains the selection

#### Scenario: A covered measurement request is not republished

- **WHEN** the highest-ranked measurement request is fully covered by existing work and a lower-ranked
  request remains eligible
- **THEN** selection skips the covered request, chooses the highest-ranked eligible request with its
  actual rank, and returns quiet when no request is eligible

### Requirement: Durable one-finding window decision

The Host SHALL claim each occurrence before ranking and atomically freeze the selected intent before
the first public write under `.dsh/backlog/tokenomics/` in the automation checkout. Only the claim
holder SHALL freeze or complete the decision. `quiet`, `published`, and `withheld` SHALL be terminal.
Only a definitive pre-send sanitizer or commercial disclosure rejection SHALL yield `withheld`.
An uncertain external write SHALL remain `pending` with the same intent until reconciliation.
The tokenomics window tools SHALL require the same Host-verified scheduled delivery binding as
evidence collection; a copied prompt marker alone MUST NOT claim or modify a window.

#### Scenario: Two deliveries compete

- **WHEN** two sessions attempt to claim the same scheduled occurrence
- **THEN** only one holder can freeze a decision and the other cannot publish a competing finding

#### Scenario: A publication intent is frozen

- **WHEN** a candidate is selected for publication
- **THEN** the durable decision preserves the bounds, measurement mode, finding type, stable identity,
  canonical title, fingerprint, occurrence, logical run identity, selected intent, and outcome

#### Scenario: A canonical comment consumes the window

- **WHEN** the selected finding receives a confirmed occurrence comment
- **THEN** the window is complete even when the new-issue cap remains unused

#### Scenario: A recurrence reopens a closed issue

- **WHEN** fresh evidence establishes recurrence of a previously closed canonical finding
- **THEN** reopening it with its occurrence comment consumes exactly one window allowance

#### Scenario: A public write is interrupted

- **WHEN** GitHub may have accepted a publication before the Host recorded confirmation
- **THEN** the window remains pending and recovery reconciles the frozen intent without selecting
  another candidate

#### Scenario: A draft is rejected

- **WHEN** the sanitizer definitively rejects the selected draft before transmission
- **THEN** the Host records `withheld`, preserves the frozen candidate and diagnostics privately,
  and permits neither a retry of the rejected text nor a substitute finding for that occurrence

#### Scenario: A withheld window permits the next occurrence

- **WHEN** the commercial disclosure check definitively refuses the frozen text before transmission
- **THEN** the window terminates as `withheld`, no GitHub write occurs, and the next daily
  occurrence may start

#### Scenario: A quiet window is replayed

- **WHEN** a completed quiet occurrence is delivered again with additional evidence available
- **THEN** the recorded outcome prevents reconsideration and every GitHub write for that occurrence

### Requirement: Public evidence and private reporting

Every public finding SHALL use `backlog_publish` through the existing GitHub App and pass the
tokenomics disclosure checks and publisher sanitizer. Public content MUST exclude session material,
private identifiers, machine paths, credentials, billing records, tariffs, and commercial terms.
The investigation SHALL retain its complete bounded evidence register and diagnostics privately.

#### Scenario: An optimization issue is prepared

- **WHEN** a verified optimization is selected
- **THEN** the public body presents daily impact, selection rationale, anonymized comparison,
  measurement evidence, mechanism and reproduction, proposed intervention, acceptance criteria,
  guardrails, and related work in that order

#### Scenario: A measurement issue is prepared

- **WHEN** a qualifying measurement gap is selected
- **THEN** the public body distinguishes observed consumption from unknown savings and explains
  the blocked decision and minimum sufficient measurement

#### Scenario: Commercial terms could be reconstructed

- **WHEN** public monetary values, substituted rates, or their combination would reveal private
  commercial terms
- **THEN** the finding uses disclosure-safe resource measurements or relative improvements and
  identifies any withheld calculation

#### Scenario: A recurrence comment is prepared

- **WHEN** a recurring finding receives new evidence
- **THEN** its comment preserves the public section order and includes the previous and current
  measurements, delta, affected-result change, and material coverage differences

#### Scenario: A private value appears in outgoing content

- **WHEN** a title, body, comment, or hidden marker contains prohibited private material
- **THEN** the outgoing publication is refused and the failed rule is recorded privately

#### Scenario: The private report is retained

- **WHEN** an investigation ends
- **THEN** the private report preserves supported calculations, evidence references, rejected
  candidates and reasons, limitations, experiment outcomes, follow-up comparisons, research expense,
  and publication diagnostics without creating a separate metrics store

### Requirement: Investigation expense isolation

The investigation SHALL exclude its research sessions, descendants, and experiment activity from
normal workload measurements. It SHALL report their supported usage, monetary cost, and coverage
separately. A net economic benefit claim SHALL require compatible units, comparable periods, and
supported operating costs.

#### Scenario: The investigation generates model usage

- **WHEN** the scheduled investigation or its descendants consume model resources
- **THEN** their consumption remains outside normal workload totals and appears in the separate
  research accounting

#### Scenario: An experiment contributes synthetic activity

- **WHEN** an isolated reproduction produces session or workflow observations
- **THEN** those observations support the experiment only and cannot increase measured production
  exposure

#### Scenario: Research accounting is incomplete

- **WHEN** some investigation activity lacks supported consumption measurements
- **THEN** research coverage remains explicitly partial and the investigation makes no unsupported
  claim of net savings

#### Scenario: A late investigation generates activity after the scheduled boundary

- **WHEN** a late run and its descendants generate activity after `T` and collection occurs while
  the investigation is running
- **THEN** the separate research sample includes activity attributed through the confirmed run binding
  up to its own collection cutoff, carries a partial-coverage flag, and leaves every workload window
  and its measurements unchanged

#### Scenario: Operating costs use incompatible units

- **WHEN** observed workload savings and research expenditure use incompatible measurement units
- **THEN** both remain visible separately without a fabricated net benefit

### Requirement: Subsequent verification of completed optimizations

The investigation SHALL compare subsequent supported observations with the recorded baseline,
measurement basis, acceptance criteria, and guardrails. It SHALL distinguish improvement, missed
target, regression, and insufficient follow-up evidence. It MUST NOT infer success from a merge,
archive, lower token volume, or missing observations, and MUST NOT close issues or grant approval.

Follow-up missed-target and regressed findings SHALL share the one-public-finding-per-window
allowance with all other tokenomics publications. When two or more follow-up regressions are eligible
in the same window, only the highest-ranked eligible public action SHALL be taken; the others SHALL
remain privately recorded and eligible again in a later window without rewriting stored verdicts or
completed decisions.

#### Scenario: The expected improvement is verified

- **WHEN** comparable subsequent observations establish the expected saving without a guardrail
  regression
- **THEN** the private report records the supported improvement and routine recurrence comments stop

#### Scenario: The target is missed

- **WHEN** comparable observations establish that an implemented optimization still leaves a supported
  recoverable expense
- **THEN** the remaining loss can enter the normal ranking under the existing publication allowance

#### Scenario: A regression is demonstrated

- **WHEN** subsequent comparable work shows a supported increase in cost per verified result or a
  material guardrail regression
- **THEN** the investigation reports the regression and evaluates it under the ordinary finding
  selection requirements

#### Scenario: Two regressions are eligible in one window

- **WHEN** two different canonical tokenomics findings each have a confirmed regressed follow-up
  verdict and both are eligible for public action in the same fixed window
- **THEN** ordinary ranking and reconciliation select at most one highest-ranked eligible public
  action for that window, and the other regression remains privately recorded and eligible for a
  later window without rewriting either verdict

#### Scenario: Follow-up evidence is insufficient

- **WHEN** the affected scenario has not occurred or its workload, route, tariff, or observation
  horizon prevents a supported comparison
- **THEN** verification remains pending and the existing issue stays unchanged

#### Scenario: A later regression supersedes an earlier improvement

- **WHEN** stored follow-up verdicts for the same identity record an improvement followed by a
  confirmed regression, and the canonical issue is closed with a merged implementing pull request
- **THEN** reconciliation uses the latest regressed verdict, reopens the canonical issue with its
  occurrence comment, and does not treat the merged pull request as suppressing recurrence

#### Scenario: A pending follow-up verdict keeps the issue unchanged

- **WHEN** reconciliation sees implemented work and the latest stored follow-up verdict is pending
  because comparable observations are insufficient
- **THEN** verification stays pending and the existing issue receives no comment, reopen, or create
