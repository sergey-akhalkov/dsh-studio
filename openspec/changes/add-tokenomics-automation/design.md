# Design

## Context

See `proposal.md` for the motivation and capability boundaries.

The backlog plugin owns the machine-local job registry, bootstrap, sync, scheduled sessions, dedicated
automation checkout, GitHub App identity, job leases, publication records, board, and monitor. Its
existing discovery jobs investigate bounded areas and leave implementation and approval to the owner.

`add-backlog-automation` is still an active change. Its `backlog-automation` capability has not yet
reached the main specs. The backlog row ships disabled, and the activation restriction associated
with issue #55 remains in force.

`add-performance-tuning-automation` has a completed design and an unimplemented task list. Its planned
project-scoped trajectory collection, fixed observation windows, evidence gates, and durable publication
decisions overlap with this change. Both investigations can agree on their shared contracts before
implementation.

The observability plugin derives episodes, child-session joins, inherited-event exclusion, usage
coverage, outcome classifications, active intervals, distributions, scorecards, and declarative
hypotheses. Its existing token report normalizes absent usage components to zero for aggregation.
Monetary accounting requires access to the original field presence before that normalization.

The workflows plugin supplies available review and verification evidence. The retrospective digest
contains session counts and aggregate token totals but lacks the component, route, and episode
information needed for pricing.

A read-only investigation of 1,007 project session files over the fixed seven-day interval
`[2026-12-06T23:00:00Z, 2026-12-13T23:00:00Z)` established the following observations.

| Measurement | Observed value |
| --- | ---: |
| Assistant messages | 24,659 |
| Assistant messages with usage | 24,601 |
| Message usage coverage | 99.76% |
| Step usage coverage | 99.36% |
| Assistant messages with provider and model | 24,659 |
| Uncached input tokens | 88,128,706 |
| Cache-read tokens | 6,879,219,456 |
| Cache-write tokens | 0 |
| Output tokens | 24,698,455 |
| Episodes starting in the window | 211 |
| Completed episodes | 39 |
| Verified completions | 14 |
| Unlinked child sessions | 53 |
| Recorded tokens in unlinked child sessions | 252,148,939 |

The sample establishes feasibility and identifies investigation candidates. It supplies neither
confirmed commercial terms nor a measurement of recoverable expenditure. Future investigations must
derive their own coverage and observations.

## Goals / Non-Goals

**Goals**

- Establish a deterministic accounting boundary between recorded resource consumption, attributable
  monetary cost, and supported recoverable expenditure.
- Preserve the existing episode and outcome semantics while retaining the field presence needed for
  trustworthy pricing.
- Compare equivalent engineering work under one supported measurement basis at a time.
- Separate current daily exposure from longer-term effectiveness and outcome evidence.
- Require explicit verification, quality, speed, and autonomy checks before publishing an optimization.
- Share collection and window infrastructure with performance tuning without coupling either job's
  activation, ranking, or publication decisions to the other.
- Make the investigation's operating expense visible without contaminating its workload measurements.

**Non-Goals**

- Inferring commercial prices, subscription terms, effective billing models, or actual provider charges
  from token counts alone.
- Converting currencies, quotas, human attention, execution time, and tokens into a blended score.
- Replacing the existing observability report or changing its public measurement semantics.
- Requiring complete instrumentation of every provider and workflow before an investigation can run.
- Adding a scheduler, publisher, dashboard, continuous profiler, metrics database, or external billing
  service.
- Automatically implementing recommendations, adding telemetry, editing production configuration,
  creating OpenSpec changes, granting approval, or weakening existing review requirements.
- Treating a lower token count, a smaller prompt, a completed checkpoint, or a merged change as proof
  of economic improvement.

## Decisions

### D1. Add one independent backlog discovery job

Register the following default in `DEFAULT_JOBS`.

| Field | Value |
| --- | --- |
| `id` | `tokenomics` |
| `kind` | `discovery` |
| `skill` | `backlog-tokenomics` |
| `enabled` | `false` |
| `rrule` | `DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY` |
| `cap` | `1` |

The existing registry applies machine-local overrides by id. Bootstrap creates
`Backlog: tokenomics` with a fresh-session target and the automation checkout as `create.cwd`.
Sync retains its existing ownership, update, and removal behavior.

The scheduled prompt begins with
`Run the "backlog-tokenomics" skill in this checkout for the backlog job "tokenomics".`
It carries the private registry marker and the bound main-project evidence root through the shared
discovery context.

The bundled skill lives at `packages/plugin-backlog/assets/backlog-tokenomics/SKILL.md`. It invokes
the installed `openspec-explore` method for the read-only investigation. The surrounding backlog
protocol owns evidence selection and publication after exploration returns.

An enabled job requires the tokenomics skill, exploration method, evidence tool, publisher, and
owner-provisioned `tokenomics` label. Pass the label as a draft label. Keep the existing `JOB_KEYS`
and `LabelMap` unchanged.

The publisher removes a draft label matching the configured approval label. Reject a case-insensitive
collision between `tokenomics` and the approval label before publication and identify the registry
configuration as the remedy.

A missing required label stops the affected enabled operation with the owner action needed to
provision it. The automation never creates the label or substitutes the generic automation label.
Disabled tokenomics jobs impose no additional prerequisites.

Combining performance and cost selection in one discovery job would require an exchange rate between
owner waiting time and expenditure. A standalone plugin would duplicate scheduling, checkout
ownership, identity, and publication. Independent jobs preserve both objectives and allow separate
activation.

### D2. Share a project-scoped evidence collector with performance tuning

Extract the common trajectory reader and episode calculations behind one internal read-only
integration boundary in `packages/plugin-observability/`.

Agree on the shared source contract with `add-performance-tuning-automation` before implementation.
The common boundary covers:

- Validated project selection and explicit time bounds.
- Session ancestry, descendants, inherited-event exclusion, and research exclusions.
- Episode reconstruction, event-time clipping, child attribution, and unlinked work.
- Recorded usage, original component presence, available execution-route metadata, and each assistant
  message's own consumption time so a tariff resolves at that message's instant rather than one rate
  at the window end.
- Outcome classification, merged active intervals, distributions, and coverage computed over the
  full eligible cohort before any bounded detail list is truncated.
- Bounded matched scorecard comparisons from the existing observability scorecards, with their
  tool-call size and week matching, relaxed-week disclosure, sample counts, and cohort outcome and
  active-time distributions.
- Bounded evidence references and explicit omissions.

Keep job-specific interpretation in `packages/plugin-backlog/`. The tokenomics Host exposes
`tokenomics_evidence`. The performance change retains its planned `performance_evidence` interface.
The two tools share underlying collection where the selected populations and bounds agree.

Coordinate ownership of the common source and synthetic fixtures before dispatching implementation
lanes. Whichever change supplies the common boundary first establishes the implementation the other
consumes. A job must remain usable when the other job is disabled.

Preserve the public observability report, its fixed ranges, configuration schema, in-memory cache,
and event interpretation. Historical measurements are recomputed from existing evidence.

Calling `performance_evidence` directly would inherit another job's caller authorization, candidate
schema, and selection assumptions. A separate tokenomics trajectory reader would duplicate the most
error-prone parts of inheritance, attribution, and window accounting.

### D3. Bind collection to the scheduled job and the main project

The automation checkout contains private investigation state. The measured population belongs to the
main project identified by the bootstrap registry.

The evidence tool accepts `window`, `root`, and optional `exclude` session identifiers. Resolve the
supplied root against the bound main project and reject an unrelated or unresolved root. Never broaden
a failed project selection to every workspace.

Require the calling session's opening non-context user message to be a Host-produced DSH schedule
delivery for the `tokenomics` job: its producer source kind is `schedule`, the one-shot reminder
carries the schedule task ID and reminder prompt, and that task ID matches the active managed
tokenomics task recorded in the checkout task binding with the same prompt, registry marker, job,
and automation checkout. Refuse an ordinary user session even when it copies the textual marker, a
delivery for another task or job, a disabled job, or a missing or mismatched bound task before
reading any project evidence or tariff configuration. A prompt marker alone is not proof that the
scheduler launched the session.

Additional exclusions may only narrow the authorized population. Exclude the current investigation,
its descendants, and identifiable research sessions from normal workload evidence. Keep retrospective
positions, publication records, and workflow state unchanged during collection.

Return one size-capped aggregate bundle per call.

| Field | Content |
| --- | --- |
| `window` | `from`, `to`, and `label` |
| `mode` | Supported comparison mode |
| `sources` | Source categories and provenance |
| `coverage` | Message, step, component, route, tariff, attribution, outcome, and comparison coverage |
| `usage` | Four usage components grouped by supported execution route |
| `cost` | Supported charges, estimates, native units, and unknown values |
| `outcomes` | Episode counts and outcome classifications |
| `effectiveness` | Cost per verified result, horizon, sample size, and applicability |
| `guardrails` | Quality, speed, verification, and autonomy comparisons from matched scorecards |
| `candidates` | Bounded candidate register, including matched scorecard associations |
| `research` | Separately accounted investigation consumption |
| `missing` | Unavailable sources, dimensions, and calculations |
| `omitted` | Counts withheld by the response bound |

A required-source failure, unsupported window, invalid binding, or unreadable project root returns
`{ ok: false, reason, remedy }` with one actionable remedy. Optional-source failures contribute
explicit limitations and unknown measurements.

The Host performs deterministic arithmetic. The model investigates mechanisms and challenges
alternative explanations using the bounded evidence. Returning complete trajectories would expose
private content and make both the investigation cost and the arithmetic difficult to control.

### D4. Distinguish confirmed charges, estimates, and resource consumption

Use three measurement modes.

| Mode | Required evidence | Supported interpretation |
| --- | --- | --- |
| `billed` | Confirmed provider charges attributable to the measured work | Actual attributable expenditure |
| `estimated` | Recorded usage and an applicable owner-supplied tariff | Calculated expenditure under declared terms |
| `resource` | Recorded usage components or measured quota units | Consumption in the identified native unit |

A confirmed charge takes precedence over an estimate for the same consumption. Never count the charge
and its estimated equivalent together. Resource quantities remain available beside supported monetary
values.

When a confirmed charge covers the measured cohort, cost per verified result uses the full
comparable confirmed charges for that cohort and the cohort's verified-result denominator. Coverage
is established relative to the measured cohort: an unqualified `default` population covers the whole
measured cohort, a route-qualified population covers only its measured `${provider}/${model}` route,
and an `attempts` population covers only attributed independent attempts. Route-qualified charges
cover the whole cohort only when every measured route and attributed attempt population is covered in
one compatible currency. An unmatched population or any uncovered measured population is incomplete
billing coverage and is never treated as whole-cohort coverage. Charge coverage is checked in both directions
against the measured cohort: every measured route and attributed attempt population must be covered,
and every confirmed charge population must match a measured group. An extra charge for a route outside
the measured cohort makes billing coverage incomplete even when other charges cover every measured
route, so its amount cannot enter whole-cohort monetary effectiveness. It does not fall back to an
estimate or resource basis while supported billed entries exist; incompatible currencies, incomplete
billing coverage, or mixed populations leave the monetary effectiveness value unknown and resource
metrics separately visible. When an unqualified confirmed charge and route-qualified detail charges
reference the same expenses, count the overlap once; when references and totals cannot prove whether
charges duplicate or are independent, leave monetary effectiveness unknown and fabricate no combined
total.

Every candidate and comparison records its mode, unit, coverage, applicable population, and
limitations. Preserve separate rankings where currencies, billing arrangements, or resource units
are incompatible.

A global monetary winner requires comparable monetary evidence for the material contenders. A material
contender is a measured candidate whose supported range could affect selection. When the evidence
supports only a narrower comparison, identify its scope and the excluded population explicitly.

A mixture of metered API work and subscription-backed work may support a monetary comparison for one
population and a quota comparison for another. Do not assign an invented price to the second
population to produce a combined total.

When incompatible comparisons prevent a defensible overall selection, retain their separate results
privately and evaluate whether a qualifying measurement gap blocks the decision.

Applying public API list prices to every route would incorrectly represent included usage,
subscriptions, negotiated terms, and quota-based access. Suppressing all resource analysis until
billing evidence exists would discard useful measurements already available in session trajectories.

### D5. Price the four recorded usage components independently

For each `assistant/message`, read the execution route from
`data.message.source.provider` and `data.message.source.model` alongside `data.usage`.

The investigated sample contained both route fields on every assistant message. Use this evidence
without adding model-identification telemetry solely for the initial implementation. Future missing
routes reduce coverage.

A title-generation route describes a separate operation. It cannot establish the model responsible
for an application message. A configured model sentinel such as `codex-default` remains unresolved
unless existing evidence identifies the effective model or the owner's tariff explicitly covers that
route.

Use these recorded components.

| Symbol | DSH field | Meaning |
| --- | --- | --- |
| `I` | `inputTokens` | Uncached input |
| `R` | `cacheReadTokens` | Cached input read |
| `W` | `cacheWriteTokens` | Cache creation or write |
| `O` | `outputTokens` | Reported output |

For applicable component prices per million tokens `Pi`, `Pr`, `Pw`, and `Po`, calculate:

`EstimatedCost = (I * Pi + R * Pr + W * Pw + O * Po) / 1000000`

Resolve the applicable tariff at each assistant message's own consumption time before aggregating,
or aggregate only within explicit tariff interval boundaries, so a rate change applies to
consumption on each side of the boundary and redistributing volume between messages changes the
estimate accordingly.

DSH input counts uncached input. The Codex adapter already subtracts cache reads and cache writes
from the provider's input count. Reasoning already included in output must not be added again.

The cost calculation never uses `totalTokens` as a pricing input. The initial investigation found
one message carrying all four components without an aggregate total. Its four components summed to
285,713 tokens. Such a message remains priceable when its component rates are available.

Preserve original field presence before the observability report's zero normalization. Accept an
explicitly reported zero. An absent required component contributes a coverage limitation and leaves
the complete estimated charge unknown. A missing rate for a positive component also leaves that
charge unknown. An explicitly recorded zero component contributes zero regardless of its rate.

Reject negative, non-finite, or otherwise invalid counts from the supported calculation. Preserve
the affected population in the coverage statement. Never estimate missing usage from text, elapsed
time, tool arguments, or output length.

A single aggregate token price would hide changes in provider routing, output volume, and cache mix.
Using the existing normalized report alone would lose the distinction between absent fields and
measured zeros.

### D6. Resolve commercial terms from machine-local configuration

Read optional owner-managed configuration from `.dsh/tokenomics.json` in the bound main checkout.
The file is git-ignored and independent of `.dsh/backlog.json`. It contains no credentials.

The document contains a `tariffs` array. Each entry describes one execution route and effective
interval.

| Field | Contract |
| --- | --- |
| `provider` | Non-empty provider identifier |
| `model` | Non-empty model identifier |
| `billingMode` | `metered`, `subscription`, `quota`, or `unknown` |
| `currency` | Currency for applicable monetary values |
| `effectiveFrom` | Inclusive ISO timestamp |
| `effectiveTo` | Optional exclusive ISO timestamp |
| `inputPerMillion` | Optional non-negative uncached input rate |
| `cacheReadPerMillion` | Optional non-negative cache-read rate |
| `cacheWritePerMillion` | Optional non-negative cache-write rate |
| `outputPerMillion` | Optional non-negative output rate |
| `subscriptionAmount` | Optional non-negative fixed subscription amount |
| `quotaUnit` | Optional provider-defined consumption unit |
| `allocationBasis` | Optional owner-supplied allocation unit, such as task-minutes or verified results |
| `billingPeriodFrom` | Optional inclusive ISO timestamp for the billing period start |
| `billingPeriodTo` | Optional exclusive ISO timestamp for the billing period end |
| `billingPeriodQuotaUnits` | Optional confirmed consumption for the complete billing period in allocation units |

Resolve the tariff using the supported provider, model, and consumption timestamp. Require valid
intervals, finite non-negative monetary values, and a currency for monetary calculations. Reject
overlapping intervals for the same route and identify the offending configuration field without
printing private values.

An absent file or unmatched route permits resource analysis. Invalid or ambiguous entries prevent
the affected monetary calculation. Never substitute another route's price, infer a price from a
model name, or interpret a missing rate as free usage.

For a fixed subscription, report measured quota consumption and confirmed additional charges
independently. A private allocation requires the fixed subscription amount, `allocationBasis`,
`billingPeriodFrom`, `billingPeriodTo`, and confirmed `billingPeriodQuotaUnits > 0` for the complete
period `[billingPeriodFrom, billingPeriodTo)`. Measure task and period consumption on the same basis.

`AllocatedCost = SubscriptionAmount * TaskQuotaUnits / BillingPeriodQuotaUnits`

Missing inputs, incomplete period coverage, or a non-positive denominator leave the allocation
unknown. This allocation describes a share of a fixed expense. A reduction in allocated consumption
does not establish a lower subscription payment.

Keep applicable commercial calculations and their provenance private. Neither the skill prompt nor
the aggregate evidence response contains the owner's tariff table.

Bundling tariffs with the setup would expose commercial assumptions to other installations and make
historical analysis sensitive to subsequent price changes. Adding tariff fields to the backlog job
registry would mix scheduling configuration with provider accounting.

### D7. Attribute successful and unsuccessful work exactly once

Use the existing session query service and `inheritedEventCount` boundary. A seeded session contributes
only its own events. Preserve the parent chain required to reconstruct episodes when a child overlaps
the observation window.

Reuse the existing human-request episode and child-session joins. A child's supported consumption
belongs to the parent episode once. Never add child totals separately to a total that already includes
them. Preserve consumption outside episodes and consumption from unlinked children as distinct coverage
categories.

Include attributable unsuccessful attempts, retries, cancelled work with reported usage, and rework.
A failure can consume resources even when no successful assistant message exists.

Inspect structured usage in `assistant/attempt.data.stream`. The initial investigation found 117
attempt events, 29 carrying structured usage chunks accounting for 8,126,986 recorded tokens.
These observations establish a source for further accounting analysis. They do not establish provider
charges.

Before including attempt usage in authoritative totals, establish whether the producer reports a
delta, a cumulative snapshot, or consumption already represented by a committed message. Use supported
event ownership and producer semantics to establish independence. Equal token counts alone cannot
identify a duplicate.

Keep unresolved attempt consumption separate with its evidence limitations. Exclude copied history
and repeated observations of the same consumption. Report the coverage of independently attributable
attempts.

Restricting the numerator to successful messages would hide expensive failures and retries. Adding
every stream snapshot would risk charging cumulative or duplicated usage multiple times.

### D8. Measure cost per verified result

Use the existing task episode as the operational investigation unit. An episode starts at a human
`user/message` and retains machine activity under the existing episode boundaries.

A verified result requires both:

- An episode outcome of `completed`.
- A completed work checkpoint with outcome `done` and a non-empty verification list.

Preserve completed, verified, unverified, failed, cut, blocked, other, and open classifications
through the observation cutoff.

For comparable cohort `C`, calculate:

`CostPerVerifiedResult = Sum(AttributedCostOfAllAttemptsInC) / VerifiedResultsInC`

The numerator includes supported unsuccessful work attributable to the cohort. The numerator and
denominator share eligibility criteria, observation horizon, cost mode, and cutoff. Use the same
principle for a resource comparison and identify its native unit per verified result.

The eligible cohort is selected by episode start time inside the observation window. Compute the
numerator (in-window attributed spend of those episodes through the cutoff), denominator, outcome
distribution, and percentiles over that complete eligible cohort before limiting the returned episode
detail. The episode detail cap reports its omitted count without truncating cohort measurements.
Event-time window spend still includes in-window work from episodes that started before the window;
that crossing work stays outside the eligible-cohort efficiency aggregates and is reported separately
by count and spend instead of invalidating an otherwise complete eligible cohort. Component coverage
for the effectiveness basis uses the same start-time eligible cohort as the numerator and denominator:
complete component messages over eligible assistant messages. Incomplete components in crossing work
stay visible in event-time window coverage and its diagnostic without lowering the eligible cohort's
component coverage or invalidating its otherwise complete resource metric.

Keep work in progress, unlinked consumption, and work outside the selected cohort visible separately.
Report their effect on coverage and comparability. Do not divide the entire workspace's daily
consumption by the number of unrelated completions observed that day.

For observed cohort cost `C0`, verified results `V0`, alternative cost `C1`, and verified results
`V1`, a supported improvement requires `C1 / V1 < C0 / V0` with comparable positive denominators and
satisfied guardrails. Lower overall expenditure alone cannot satisfy that condition.

A zero denominator, insufficient sample, incompatible basis, or unsupported material attribution
leaves the effectiveness claim unknown. No calculation divides by zero.

The initial seven-day investigation observed 211 starting episodes, 39 completed episodes, and 14
verified completions. Daily verified completions ranged from zero to four. Evaluate effectiveness
over comparable seven- to thirty-day observations to reduce the influence of sparse daily outcomes.

Completed goals, review PASS records, and merged changes may corroborate results where their
relationship is demonstrable. They do not automatically represent the same unit of work. Verification
evidence remains a proxy for an engineering result and cannot establish human acceptance.

Cost per message would reward excessively short attempts. Cost per successful execution alone would
hide unsuccessful work. Counting every session as an independent result would inflate outcomes when
the setup delegates work.

### D9. Anchor exposure and effectiveness to fixed observation windows

Derive the scheduled occurrence instant `T` in UTC through the same deterministic rules planned for
performance tuning.

| Selector | Half-open window | Purpose |
| --- | --- | --- |
| `current` | `[T - 24h, T)` | Current exposure and daily selection |
| `previous` | `[T - 48h, T - 24h)` | Previous equal-window comparison |
| `recent` | `[T - 7d, T)` | Repeatability and effectiveness evidence |
| `historical` | `[T - 30d, T)` | Longer-term comparisons and follow-up |

Resolve `T` in the following order.

1. Resume a claimed, pending, or otherwise unfinished window at its recorded occurrence.
2. Otherwise select the most recent recurrence no later than the run start and later than the last
   completed occurrence. Multiple unmatched recurrences indicate an ambiguous missed period and
   stop the investigation with a remedy.
3. With an empty journal, select the most recent recurrence no later than the run start. The first
   investigation measures that occurrence without inventing earlier runs.
4. A replay of a completed window returns its stored outcome and makes no publication.

A 04:00 UTC occurrence delivered at 04:17 and retried at 09:00 retains the 04:00 cutoff.

Reconstruct episodes from complete available records before selecting cohorts. Attribute consumption
by event time and select episodes by their start time. Observe outcomes at the applicable cutoff.
A baseline must never see a completion after its own cutoff.

Keep event-time window spend aggregates separate from start-time eligible-cohort efficiency
aggregates: episodes starting inside the window contribute their in-window attributed spend to the
cohort numerator, while in-window spend from episodes that started before the window remains in
window totals and is reported separately. Clip crossing work at window boundaries so adjacent
windows reconcile. State whether an episode cost covers activity through the cutoff or its complete
lifetime. Compare cohorts with equivalent observation horizons and disclose incomplete follow-up.

Use the current window's actual exposure and occurrence frequency for daily ranking. Longer windows
establish repeatability, attainable baselines, and comparable effectiveness. They cannot transfer
historical occurrence counts into the current day. Requested-window observations supply observed
exposure and evidence samples, while `currentExposure` is confirmed only from the current-window
`[T-24h, T)` observation for every selector. When the current window has no manifestation, a
historical candidate or measurement gap has zero confirmed current exposure and remains private. An
unavailable current-window observation fails closed with zero confirmed current exposure. Confirmed
current exposure counts the actual eligible firings observed in the current window, not the matched
current sample size. A single current firing confirms one occurrence even when no current control pair
exists; comparative statistics, matched sample counts, and sufficiency requirements continue to come
from the requested-window matched cohorts.

The recent and historical windows overlap. Do not use their overlapping observations as independent
comparison samples.

A delivery-time window would shift after a delay or restart. Daily outcome ratios alone would be
unstable in the observed workload.

### D10. Establish an attainable baseline and rank daily savings

Investigate mechanisms that can change the resource cost of obtaining the same supported result.
Candidate areas include repeated context transmission, unnecessary tool output, redundant reads,
duplicated delegated research, repeated review work, unsuccessful attempts, model routing, and
avoidable disruption of cache reuse.

A large context, a high cache-read share, or an expensive route establishes exposure. Each candidate
must establish which portion can be removed or replaced while retaining the required result.

Prefer attainable baselines in this order.

1. Controlled measurement with the suspected cause removed.
2. Comparable successful execution without the suspected excess.
3. Confirmed historical performance under comparable conditions.
4. A stated budget with demonstrated attainability.

Record relevant workload, provider route, tariff period, cache conditions, revision, concurrency, and
execution differences when available. Preserve required verification and dependent work in the
alternative.

For the affected executions in the current window, calculate:

`DailySaving = Sum(ObservedCost - AttainableBaselineCost)`

For resource comparisons, retain the native unit throughout the calculation. Preserve a measured
increase as a negative saving. For an association-derived comparative candidate, aggregate the matched
per-episode cost difference over confirmed current-window affected executions with the same
`dailySaving` calculation. Keep the per-episode median difference as the comparative statistic; when
current exposure is unconfirmed, daily saving stays unknown.

Evaluate each candidate against the same observed state. Group symptoms that share a demonstrated
mechanism. Never sum overlapping candidate estimates into a promised total.

Maintain three evidence levels.

| Level | Meaning |
| --- | --- |
| `signal` | An anomaly retained privately for investigation |
| `measured` | Repeatable observations and a comparable baseline support ranking |
| `verified` | Evidence establishes the mechanism, reachable saving, guardrails, and verification path |

Each candidate records its stable identity, component, mechanism, occurrences, independent samples,
affected results, measurement basis, distributions, observed exposure, baseline and provenance,
supported saving range, coverage, cause evidence, guardrails, limitations, and evidence references.

Adopt the following initial calibration from the performance investigation.

| Criterion | Starting value |
| --- | ---: |
| Current affected observation | 1 |
| Independent direct observations within seven days | 3 |
| Comparative observations on each side | 10 |
| Statistical hypothesis observations on each side | 20 |
| Applicable measurement coverage | 80% |
| Maximum relative uncertainty | 25% |

Apply the sample requirement appropriate to the claim. Repeated operations inside a single execution
contribute to exposure while providing one independent execution sample.

Assess component, route, tariff, attribution, and outcome coverage explicitly. High message coverage
cannot compensate for missing evidence that could reverse a material conclusion.

For supported saving bounds `L` and `U`, calculate `EstimatedSaving = (U + L) / 2` and
`Uncertainty = (U - L) / (U + L)` when the denominator is positive. The uncertainty describes
sensitivity to supported assumptions. It makes no statistical confidence claim.

A verified optimization requires a positive supported lower saving bound, applicable evidence
thresholds, satisfied material guardrails, and a reproducible verification method.

Within each comparable population, order eligible candidates by conservative daily saving, evidence
quality, persistence, and stable identity. Comparability uses the actual measured population and basis,
not the signal identifier, so different signals over one measured episode population and resource basis
rank together while truly different measured populations remain incompatible. An unavailable value never
counts as a measured zero. The ranking must remain deterministic under input permutation.

Keep the initial calibration in one tested policy location and evaluate it against representative
workloads. A single sample threshold would suppress rare directly measurable expenses, while ranking
by gross consumption would systematically overstate recoverable savings.

### D11. Protect quality, speed, verification, and autonomy

Reuse the existing observability scorecards for eligible episodes where a signal fired and comparable
eligible episodes where it did not. Preserve matching by tool-call size bin and week, including the
disclosure when matching is relaxed across weeks.

Carry the bounded matched scorecard results through the shared evidence source and reflect their
deltas in the response guardrail checks and comparison candidates. A matched association may surface
a measured comparative candidate, but it cannot by itself establish the causal mechanism or satisfy
the unavailable material guardrails needed for a verified optimization.

Check the additional conditions relevant to an economic comparison. These include task type, route,
tariff interval, cache state, required verification, and workload differences. When routing itself
is the proposed intervention, establish comparable task requirements and outcomes across the routes.

Use the existing hypothesis catalog where applicable. Tokenomics owns its cost calculations and
combines the available guardrail evidence without changing the public hypothesis configuration schema.

| Guardrail | Evidence and selection condition |
| --- | --- |
| Verified completion | `verified-completion-rate` does not decline |
| Overall completion | Completed episodes among eligible attempts do not decline |
| Failures and interruptions | `failure-rate` and cut outcomes do not increase |
| Execution speed | Comparable p50 and p90 active minutes do not worsen |
| Verification | `checkpoint-coverage` and required tests and reviews are preserved |
| Owner autonomy | Required owner intervention does not increase |
| Process effort | Steps per human message and human messages per completed goal remain explainable and comparable |

Use `tokens-per-episode` and `context-tokens-per-step` as diagnostic measures. Inspect the cache mix
beside context size. A smaller prompt can increase expenditure when it disrupts cache reuse or requires
additional model steps.

The current scorecard's `verifiedShare` uses completed episodes as its denominator. Check completion
among all eligible attempts as well. A higher verified share accompanied by increased abandonment
cannot establish an improvement.

Active execution time follows the existing union of step and tool intervals. Preserve the distinction
between active work, elapsed time, and confirmed owner waiting. Where applicable, use supported
time-to-result evidence to detect delays hidden by work redistribution.

An unavailable material guardrail blocks a verified optimization claim. Retain the candidate privately
or evaluate a qualifying measurement gap.

Scorecards establish associations. A publishable claim requires a supported mechanism, an attainable
comparison, and a way to verify the result after intervention. Selecting candidates from token
reductions alone would reward lower-quality answers, incomplete verification, and shifted work.

### D12. Select an optimization, a measurement gap, or a quiet outcome

An `optimization` finding describes a verified opportunity to reduce expenditure or native resource
consumption while preserving the applicable guardrails. Its title begins with
`[Tokenomics][Optimize]`.

A `measurement-gap` finding describes a demonstrated inability to make a decision about observed
consumption. Its title begins with `[Tokenomics][Measure]`.

Both types use the `tokenomics` label.

A measurement finding requires:

- An observed costly scenario and supported exposure.
- The precise missing field, relationship, interval, or measurement dimension.
- The decision that cannot currently be made.
- Evidence that existing sources were checked for an equivalent measurement.
- The smallest sufficient measurement and bounded acceptance criteria.
- An explicit statement that recoverable savings remain unknown.

Rank qualifying gaps by confirmed current exposure of measured unattributed or unmeasured consumption
within comparable units, retaining requested-window observed exposure as supporting history. Sum
known affected consumption directly when coverage is available only as an event count. Never multiply
a token total by a missing-message percentage and claim that the result measures missing expenditure.

Select an eligible verified optimization before considering a measurement gap. If neither type
qualifies, record `quiet` with a private report.

A failed evidence source, unavailable commercial configuration, or missing metric alone does not
justify a public measurement request. A publisher error cannot trigger a switch to the other finding
type.

Weekly evidence may support a candidate that has no current exposure. Preserve it privately until
the daily selection contract is satisfied.

Requiring a public issue every day would create recommendations unsupported by current evidence.
Restricting publication to immediately actionable optimizations would leave consequential measurement
gaps unresolved.

### D13. Investigate child-session attribution first

The initial seven-day investigation found 53 child sessions that the existing episode calculation
could not link to a parent episode. Forty-nine carried usage, accounting for 252,148,939 recorded
tokens. The corresponding child sessions had recorded parent sessions in the examined corpus.

This observation establishes an attribution problem worth investigating. The amount represents
recorded exposure with an unresolved episode relationship. It supplies no estimate of removable
work or monetary savings.

The first measurement candidate evaluates whether existing parent links, delegation records,
workflow evidence, and episode boundaries can reconstruct the relationship between the child
execution and the engineering result it supported.

Examine idle gaps, continuations, parallel children, inherited prefixes, and work spanning observation
boundaries. Distinguish a missing parent, an absent temporal overlap, an ambiguous relationship, and
a source that cannot be read whenever the evidence supports that distinction.

Prefer reconstruction from existing evidence. If a necessary relationship is genuinely absent, the
measurement proposal identifies the smallest durable relationship needed to associate a child launch
with its originating operation and episode.

The proposed acceptance test must demonstrate:

- Correct attribution across an idle gap and a resumed execution.
- Independent attribution of parallel children.
- Exclusion of inherited event prefixes.
- Reconciliation of consumption across adjacent windows.
- Exactly one contribution from each supported usage event.
- Explicit reporting of unresolved work without invented ownership.
- No exposure of message content or private identifiers in public evidence.

The historical observation supplies an initial candidate. A scheduled investigation must establish
current exposure, review equivalent existing work, and pass the measurement-finding gate before any
publication.

Assigning each child to the nearest episode without supporting evidence would produce apparently
complete accounting at the expense of correctness. Instrumenting every delegation immediately would
introduce work before establishing which relationship is missing.

### D14. Preserve canonical identity and reconcile existing work

Build a stable finding identity from finding type, component, and normalized mechanism or missing
measurement. Resolve equivalent findings before selecting the canonical title.

Use the following title forms.

- `[Tokenomics][Optimize] <component> - <stable mechanism>`
- `[Tokenomics][Measure] <component> - <missing measurement>`

For example:

- `[Tokenomics][Optimize] Workflows - avoid repeated transmission of unchanged verification results`
- `[Tokenomics][Measure] Observability - attribute child usage to its originating task`

These titles illustrate the contract. Publication requires independent evidence for the underlying
finding.

Keep dates, prices, counts, percentages, ranks, and versions in the body where disclosure permits.
Reuse the existing publisher fingerprint over the job id and normalized canonical title.

A measurement finding and a later established optimization have distinct identities. Link the
optimization to the measurement issue while preserving both original descriptions.

Reconcile each candidate with open and closed issues, related pull requests, active OpenSpec changes,
private publication records, and related performance findings. Discover current work on every run.

| Existing work | Publication behavior |
| --- | --- |
| Fully covered with an eligible canonical issue | Add fresh evidence to that issue |
| Fully covered without an eligible canonical issue | Preserve the association privately and suppress duplication |
| Partly covered | Evaluate only the independently supported uncovered remainder |
| Equivalent issue owned by another author | Preserve the issue and suppress automatic duplication |
| Implemented with insufficient follow-up evidence | Keep verification pending |
| Verified improvement | Record the comparison privately and stop routine recurrence comments |
| Proven recurrence after closure | Reopen the canonical issue with fresh evidence |

Preserve covered candidates in the impact ranking. Apply reconciliation eligibility to optimization
and measurement-request selection alike after computing original ranks: if the leader has no eligible
public action, select the highest-ranked eligible candidate, preserve its actual rank, explain the
selection, and return quiet when no request remains eligible.

The job-specific fingerprint prevents duplicate tokenomics publications. Cross-job duplication
requires comparison of the mechanism, affected work, and acceptance criteria because performance
tuning uses a different job id.

A dated issue per occurrence would flood the backlog. Removing covered candidates from the ranking
would conceal the owner's largest remaining costs.

### D15. Enforce one durable publication decision per window

Reuse the existing backlog lease and coordinate the planned atomic window-decision mechanism with
`add-performance-tuning-automation`. Keep tokenomics records under the automation checkout's
git-ignored `.dsh/backlog/tokenomics/` directory.

Use the scheduled UTC occurrence as a filesystem-safe window key. For example, the record for a
04:00 UTC occurrence may be named `20261214T040000Z.json`.

Claim the derived window before ranking. Only the claim holder may freeze or complete its decision.
Before the first public write, atomically preserve:

- Window bounds and measurement mode.
- Finding type, stable identity, and canonical title.
- Fingerprint, stable occurrence, and logical run identity.
- Selected publication intent and current outcome.
- The private report reference when available.

The registered Host publication path accepts only the frozen selection. Reuse
`backlog_publish({ job: "tokenomics", title, body, labels: ["tokenomics"], occurrence, runId })`
for every public finding.

| Outcome | Meaning |
| --- | --- |
| `quiet` | Investigation completed without an eligible public finding |
| `published` | The selected publication was confirmed by read-back |
| `withheld` | The sanitizer or commercial disclosure check definitively rejected the frozen text before transmission |
| `pending` | The selected publication requires reconciliation or completion |

A confirmed create consumes the window allowance. A canonical comment consumes the same allowance.
A reopen with its occurrence comment constitutes one public finding.

A quiet completion records its outcome without a publisher call. `quiet`, `published`, and `withheld`
are terminal. A replay must not reconsider its selection.

Record `withheld` only when the sanitizer or commercial disclosure check definitively rejects the
frozen text before any GitHub write. Preserve the selected candidate, rejected draft, and diagnostics
privately. Never resend that text or select a substitute. The next daily occurrence may start.

An uncertain GitHub result remains `pending` until read-back reconciliation establishes whether the
external write succeeded. Retry the same intent after interruption. Never replace a frozen candidate
because an external operation failed.

Coordinate the shared publisher's unfinished-create durability behavior with the parent backlog and
performance changes. The implementation must preserve the existing fingerprint, label, cap, author,
marker, and read-back contracts. Confirm that an accepted create whose response was lost cannot
produce an additional occurrence comment on retry.

The shared publisher cap counts newly created issues per run. It cannot independently prevent a
second finding through a comment, reopen, or fresh-session replay. A durable job-level decision
covers those paths without adding a second publisher.

### D16. Bound investigation and account for its operating expense

Allow passive analysis, recomputation over existing evidence, and a bounded isolated reproduction
under the safety boundaries coordinated with performance tuning.

Use the performance investigation's initial 30-minute investigation budget. Permit one isolated
experiment for the selected candidate, with up to three repetitions and a combined five-minute
experiment budget inside the investigation budget.

An experiment uses an existing safe fixture in a throwaway environment. Preserve the main and
automation working trees and indexes, avoid live reviews and production services, and exclude
experiment activity from normal workload evidence.

The investigation never installs dependencies, edits production code or configuration, introduces
instrumentation, starts production workflows, performs a live rebuild, creates a change, commits,
or approves work.

When reproduction requires intervention, retain the limitation and evaluate the applicable finding
contract. A timeout ends further investigation with the evidence collected so far.

Collect a separate research sample containing the current investigation sessions, their descendants,
and their experiment activity identified through the confirmed run binding. Use the collection time
as its own cutoff, including activity after the scheduled boundary `T`. Exclude this sample from
every workload window and preserve all workload bounds.

The private report records research usage, supported monetary cost, cutoff, and coverage. Mark the
sample explicitly partial while the investigation is running or its coverage is incomplete.

Keep potential workload savings and investigation expenditure visible independently. A claim about
net economic benefit requires compatible units, comparable periods, and supported operating costs.

Ignoring the investigation's expense would conceal the possibility that repeated research consumes
more resources than completed optimizations return. Including that expense in the production
population would distort the ranking and create self-reinforcing findings.

### D17. Verify completed optimizations against subsequent observations

Retain the selected baseline, measurement basis, affected scenario, guardrails, and checkable
acceptance criteria in the private investigation report and the public-safe finding.

When subsequent investigation identifies implemented work, reconstruct comparable observations from
existing sources. Compare the observed post-change cost per verified result, affected consumption,
and guardrails with the recorded baseline and acceptance criteria.

Distinguish a supported improvement, a missed target, an observed regression, and insufficient
follow-up evidence. Preserve differences in workload, tariff interval, cache conditions, model
routing, and observation horizons.

A supported improvement stops routine recurrence comments. A remaining verified loss or demonstrated
regression may enter the normal ranking and publication process. An inactive window keeps verification
pending.

Missed-target and regressed follow-ups obey the same one-public-finding-per-window allowance as
other publications. When two or more regressions are eligible in one window, ordinary deterministic
ranking and reconciliation select at most the highest-ranked eligible action; the remaining
regressions stay privately recorded and eligible for later windows without rewriting their stored
verdicts or completed decisions.

Persist the verdict in the private window record and pass stored verdicts into existing-work
reconciliation. Reconcile with the latest confirmed follow-up verdict for the finding identity before
any merged, archived, or implemented flag: an improved finding reconciles to no public action (no
comment, reopen, or create) so the next eligible candidate is selected, a pending verdict leaves the
existing issue unchanged, and missed-target and regressed findings keep their normal recurrence or
ranking eligibility even when an implementing pull request was merged. Never rewrite the frozen
selection or close an issue.

Never infer success from a merged pull request, an archived change, reduced aggregate token volume,
or the absence of subsequent observations. Never close an issue or grant approval automatically.

A separate persistent experiment database would duplicate the existing session evidence and private
publication history. Recomputing comparable observations preserves the existing on-demand measurement
model.

## Public issue contract

Both finding types use the owner-provisioned `tokenomics` label and the existing GitHub App publisher.

Use the following section order for issues and recurrence comments.

1. Expected daily impact table with the measurement mode, applicable unit, supported saving or observed
   exposure, affected results, rank, evidence quality, and cause confidence.
2. Selection rationale and a short anonymized comparison with other candidates.
3. Observation window, independent samples, occurrences, coverage, baseline provenance, calculation
   method, and reproducible public-safe values.
4. Root cause and reproduction for an optimization, or the observed costly scenario and exact
   measurement gap for a measurement request.
5. Proposed optimization direction or smallest sufficient additional measurement.
6. Checkable acceptance criteria and an independent verification method.
7. Quality, speed, verification, autonomy, and privacy guardrails.
8. Related issues, pull requests, and active OpenSpec changes.

An optimization finding states which consumption can be removed, why the baseline is attainable,
and how the unchanged engineering result will be verified. Include the applicable formula with
public-safe substituted values wherever disclosure permits.

A measurement finding states the observed consumption and the decision that the missing evidence
prevents. Recoverable savings remain explicitly unknown.

A recurrence comment preserves the section order and reports the previous and current observations,
their delta, the change in affected results, and any material change in measurement coverage or
comparability.

Every outgoing title, body, comment, and hidden marker passes the existing publisher sanitizer.
Apply the tokenomics disclosure boundary before handing content to the publisher.

Public evidence uses aggregated measurements, tracked repository-relative paths, documented components,
and reproducible conditions. Keep session content, quotations, raw events, tool arguments, session
identifiers, private operational identifiers, machine paths, credentials, billing records, tariffs,
subscription amounts, account terms, and private configuration values out of all public content.

Use public-safe resource measurements or relative improvements when a monetary figure or substituted
rate would reveal commercial terms. Check combinations of disclosed figures for indirect tariff
disclosure. If the calculation cannot be explained safely, withhold the sensitive values and state
the limitation.

The complete candidate register, commercial calculations, supporting references, rejected candidates,
coverage limitations, experiment outcomes, follow-up comparisons, research expense, and publication
diagnostics remain in the private run report.

### Disclosure boundary

The public finding contract is a fixed template: the canonical title prefix and the exact eight
section headings for the frozen finding type. Only those fixed template strings are exempt from
scanning; every variable slot — title component and mechanism, prose, table labels and values,
labels, recurrence metrics, and comments — is user-authored and is scanned raw. Structure
validation refuses missing, added, or reordered headings before any publication.

The boundary is fail-closed and layered before the publisher sanitizer:

- Private-value scanning checks every variable value against literal private values (tariff fields,
  configuration values, and operational identifiers) and against the sanitizer rules for secrets,
  machine paths, session identifiers, and session content. Exact canonical heading lines are the
  only text removed from this scan, by whole-line equality; template words never exempt
  user-authored text elsewhere.
- Commercial and monetary terms are refused in every mode. In estimated and billed modes the
  numeric scan fails closed on any absolute number not qualified as a structural exception: it
  rejects currency amounts and names, per-unit rates, monetary claims, commercial-word lines with
  unqualified numbers, and any remaining non-resource digit in prose or table cells.
- The only numeric exceptions are context-scoped, structurally tokenized values: fixed template
  heading and list ordinals, ISO dates and timestamps, issue and pull-request references, explicit
  semantic versions, relative percentages attached to a measured metric, native resource
  quantities in their natural unit, the fixed template table rows for affected results, rank,
  occurrences, and independent samples, and lowercase percentile notation only when directly
  attached to a measured duration metric (for example `active time p50 and p90`,
  `active time p50/p90`, or that metric label in an allowed table field). Percentile tokens are
  never stripped case-insensitively or globally: uppercase `P50` and any `pNN` outside an allowed
  measured-metric context remain unqualified digits and are refused, including after commercial
  wording such as a subscription price or tariff.

## Risks / Trade-offs

- [Unknown billing arrangements] → Keep monetary calculations conditional on attributable charges or
  owner-supplied tariffs. Preserve native resource measurements when monetary attribution is unavailable.
- [Configured model differs from the effective billing model] → Require supported route resolution or
  an explicitly applicable tariff. Preserve unresolved routes as unknown.
- [High message coverage conceals missing expensive work] → Report component, route, attempt, tariff,
  child-attribution, and outcome coverage separately.
- [Duplicate charging of usage snapshots or inherited events] → Preserve durable ownership boundaries
  and establish attempt-level usage semantics before including additional consumption.
- [Sparse verified completions distort daily effectiveness] → Use seven- to thirty-day comparable
  cohorts, equivalent observation horizons, and explicit insufficient-evidence outcomes.
- [A lower overall bill hides reduced completion quality] → Include unsuccessful work and require both
  overall completion and verified completion guardrails.
- [A smaller context disrupts cache reuse] → Compare all four usage components, the resulting cost,
  active time, and the complete engineering outcome.
- [Different workload populations manufacture an apparent improvement] → Preserve scorecard matching,
  describe relaxed matches, and reject unsupported comparisons.
- [Incompatible units produce an arbitrary winner] → Maintain separate supported comparisons and
  qualify their scope. Withhold an unsupported global monetary ranking.
- [Commercial terms can be inferred from public calculations] → Keep complete calculations private,
  publish safe aggregates, and check the combined disclosure before sanitization.
- [The daily investigation consumes more than it saves] → Bound its work and account for research
  consumption independently.
- [Measurement requests grow into general instrumentation projects] → Require measured exposure,
  a specific blocked decision, existing-source checks, and bounded acceptance criteria.
- [Performance and tokenomics publish equivalent findings] → Reconcile mechanisms and acceptance
  criteria across jobs before selecting a public action.
- [A repeated delivery follows an interrupted GitHub write] → Freeze one intent, retain unresolved
  state, and reconcile through the shared publisher before retrying.
- [Concurrent backlog changes modify common requirements] → Coordinate the shared contracts before
  implementation and reconcile complete accepted requirements before synchronization.
- [Existing backlog defects compromise activation] → Preserve the disabled row and the issue #55
  restriction independently of tokenomics implementation and acceptance.

## Risk posture

### Supported envelope

The supported deployment consists of one dsh-studio installation per machine, its bound main project,
one dedicated automation checkout, the existing backlog Host services, and the installed observability
and workflow evidence sources available to that project.

The job runs in a fresh scheduled session under the existing registry binding and lease. Its workload
population is limited to the validated main project, supported session ancestry, and fixed observation
windows. Its investigation reads existing evidence and optionally uses a bounded isolated fixture.

The machine-local tariff configuration is optional. The supported calculation envelope includes
recorded DSH usage components, attributable confirmed charges when available, owner-declared applicable
tariffs, and measured native resource units. Every comparison states its supported basis.

The only planned persistent job-specific state consists of private operational window records and
private run reports in the automation checkout. The collector writes no metrics history. Existing
GitHub App publication and owner approval boundaries remain authoritative.

### Acceptance scenario

Exercise the implementation in a throwaway `DSH_HOME` with a synthetic main project, a separate
automation checkout, synthetic session and workflow history, controlled schedule delivery, and stubbed
GitHub operations.

The acceptance scenario must cover:

- Disabled installation, conditional prerequisites, bootstrap idempotence, schedule updates, and
  removal of the owned task.
- Authorized collection from the bound project and refusal of unrelated roots, disabled jobs,
  and unbound callers.
- Multiple execution routes, all four usage components, absent fields, explicit zero values,
  tariff interval boundaries, unknown prices, and incompatible measurement units.
- Confirmed-charge precedence, tariff-based estimation, resource-only operation, and subscription
  allocation limitations using synthetic evidence.
- Failed attempts, retries, inherited prefixes, parallel children, unlinked work, idle gaps,
  continuations, and adjacent observation windows.
- A lower aggregate expenditure with a higher cost per verified result, missing outcome evidence,
  and regressions in quality, speed, autonomy, or verification.
- Both public finding types, a quiet outcome, existing-work reconciliation, recurrence, and
  subsequent verification.
- Concurrent or repeated delivery, an interrupted create, a lost response, failed read-back,
  sanitizer rejection, and recovery without a second public finding.
- Exclusion and separate accounting of research consumption.
- Preservation of the main working tree, both indexes, session store, owner profile, unrelated
  schedules, and approval state.

The scenario uses synthetic tariff fixtures and attributable charge records solely to exercise the
calculation contracts. It establishes no facts about the owner's actual commercial arrangements.

### Limits of the claims

This design does not establish the owner's tariffs, subscription terms, quota conversion, effective
billing models, or actual provider charges. It introduces no automatic access to billing accounts.

The initial seven-day observations establish measurement coverage and candidate exposure. They do not
prove that any specific portion of the recorded consumption can be removed, that delegation is
inefficient, or that a proposed optimization will reduce the owner's payment.

A verified completion is a recorded engineering proxy. It cannot establish human acceptance,
equivalence of arbitrary tasks, or complete attribution of every engineering activity.

The design provides no guaranteed daily finding, guaranteed monetary saving, universal measurement
coverage, or guaranteed causal conclusion from historical associations.

This design defines the tokenomics contract implemented by this change. Its implementation and
evidence are recorded in the tree and `conformance.md`; the change remains unarchived and unreleased
until its whole-spec, task, and integration review gates pass and the final repository gate is run.
The performance investigation is also awaiting implementation.

### Data integrity and disclosure

The investigation must never mutate tracked project files, checkout indexes, owner profiles, session
stores, production configuration, retrospective positions, or review records.

Private operational state must retain sufficient information to recover an interrupted publication
without losing the selected intent or recording an unconfirmed outcome. Existing publication evidence
and unrelated job records must survive configuration changes and rollback.

The additional read boundary covers the bound project's session measurements and optional local tariff
configuration. Restrict it to the authorized scheduled job. The model receives bounded aggregate
evidence. The public issue contains only disclosure-safe evidence and passes the existing publisher
sanitizer.

The change introduces no new credential, external account, general-purpose data export, or independent
public write mechanism.

### Review severity contract

Apply the repository's [review severity rubric](../../../docs/workflows.md#review-severity-rubric)
within the supported envelope.

- **P0 — blocking.** Require a reproducible test or probe against the shipped code demonstrating lost
  or corrupted persisted state, a gate or security bypass, reviewer activation contradicting a stop
  recorded in the same process, or a crash on the main path. Relevant examples include a demonstrated
  loss of publication intent, an unconfirmed publication recorded as confirmed through a gate bypass,
  unauthorized evidence access, disclosure through the protected publication boundary, or a demonstrated
  bypass of the owner's approval gate.
- **P1 — scheduled and non-blocking.** Incorrect behavior with limited impact and no reproduced P0
  class. Examples include an isolated inaccurate estimate, a bounded ranking error, an incomplete
  diagnostic, or an unsupported comparison that does not cross a protected boundary.
- **P2 — hardening.** A theoretical interleaving or hypothetical failure without a reproduction.
  Record it in prose and follow the repository's issue procedure without spending a review round on it.

A unit passes when it has no open in-envelope P0. The review policy allows one initial review plus at
most one repair and re-review: fix reproduced P0s and demonstrated conformance gaps in repair order,
defer non-blocking P1 findings, and accept only a current `PASS`. Deferred P1 findings move to the
archived change's `issues.md` after archive rather than rewriting an active change's issue list.

The existing `workflows` review ownership and archive requirements remain unchanged. The tokenomics
job has no authority to issue a review verdict, override a stop, approve work, or close an approval gate.

## Validation

Run each intake-gate command once as a standalone foreground command after the required planning
artifacts exist. Each command must exit successfully.

openspec validate add-tokenomics-automation --strict

pnpm design:mockups:check add-tokenomics-automation

The intake interface draft at `.dsh/workflows/drafts/add-tokenomics-automation/interface.md` declares
`mockup: none`. The change adds no user interface, so no mockup copy is required.

Strict validation covers the completed change artifacts and delta scenarios. Synchronization and
archive remain dependent on the parent `backlog-automation` capability reaching the main specs and
the existing workflow-owned review gates being satisfied.

Task 5.14 reconciles the delivered tree against the proposal, every design decision, and both delta
specs, recording concrete evidence in `conformance.md`. Fresh verification evidence replaces the
earlier gate note after the final build/gen and changed-module gate.

## Migration / Rollback

### Migration plan

1. Coordinate the shared evidence source, window identity, publication decision contract, and
   synthetic fixtures with `add-performance-tuning-automation` before implementation. Preserve the
   independent activation and measurement contracts of both jobs.
2. Integrate the tokenomics discovery default, bundled skill, bounded evidence tool, and conditional
   prerequisites through the existing backlog plugin and setup bundle.
3. Ship the job disabled. Existing registry files retain their behavior. The optional tariff file
   requires no migration of the backlog registry.
4. Keep the `dsh-studio-backlog` row disabled until issue #55 is closed. Installation and registration
   create no tokenomics schedule.
5. After the activation restriction is lifted, the owner provisions the `tokenomics` label, satisfies
   the existing backlog prerequisites, and optionally supplies `.dsh/tokenomics.json`.
6. The owner enables the job through the machine-local registry and uses the existing backlog
   preflight, bootstrap, or sync operation. An installation without tariffs can investigate supported
   resource consumption.
7. Synchronize the `backlog-automation` delta after `add-backlog-automation` supplies the parent
   capability in the main specs. Reconcile intervening registry and discovery changes, including
   performance tuning and dependency automation, while preserving unrelated requirements and scenarios.

### Rollback

Disable `tokenomics` and use the existing backlog sync operation to remove its owned schedule.
Preserve private publication records, unresolved intents, historical issues, owner-managed tariffs,
and unrelated schedules.

Removing the optional tariff configuration disables the affected estimates while preserving supported
resource analysis. It must not change provider configuration, billing arrangements, or existing
published findings.

A package downgrade follows the setup's existing rollback procedure. Preserve shared infrastructure
still required by other installed jobs and leave the underlying session history untouched.

No release request or version bump is part of this change.
