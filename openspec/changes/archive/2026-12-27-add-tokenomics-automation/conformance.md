# Implementation conformance evidence

Final reconciliation of the delivered tree for task 5.14 against `proposal.md`, `design.md`, and
both delta specs (`backlog-automation` and `tokenomics`). The references below are concrete code
and test locations. Earlier green gates predate the current review repairs; the fresh final gate
result is recorded under **Verification** after `pnpm build`, `pnpm gen`, and `pnpm verify:changed`
run.

## Proposal goals

- **Registry default, disabled opt-in, cadence, cap and skill** — `packages/plugin-backlog/src/host/config.ts`
  registers `tokenomics` as discovery with `backlog-tokenomics`, disabled, daily 04:00 UTC and cap 1;
  `config.test.ts` ("registers the disabled tokenomics discovery job..." and partial override cases)
  and `schedule.test.ts` ("creates no tokenomics task for the disabled default..." and "creates one
  fresh-session tokenomics task...") cover it.
- **Fresh scheduled session and installed exploration method** — `schedule.ts` `jobPrompt()` carries
  the private marker and bound main-project context for a `new` target in the automation checkout;
  `assets/backlog-tokenomics/SKILL.md` invokes `openspec-explore`; `schedule.test.ts` and
  `tokenomics-skill.test.ts` cover the prompt, target and read-only handoff.
- **Bounded read-only evidence from the bound main project** — `tokenomics-evidence.ts`
  `collectTokenomicsEvidence()` and `buildTokenomicsEvidenceTool()` use the shared observability
  source, validate the root and scheduled delivery, and return one bounded bundle;
  `tokenomics-evidence.test.ts` and `performance-acceptance.test.ts` cover binding, refusal order,
  bounds and optional-source limitations.
- **Distinguish billed, estimated and resource accounting** — `tokenomics-accounting.ts` and
  `tokenomics-tariffs.ts` implement the three modes, component presence, tariff intervals and
  confirmed-charge precedence; `tokenomics-accounting.test.ts` and `tokenomics-tariffs.test.ts`
  cover the divisions, incompatible units and allocation cases.
- **Optional machine-local tariffs** — `tokenomics-tariffs.ts` reads `.dsh/tokenomics.json`
  independently of the registry with field-only diagnostics; `tokenomics-tariffs.test.ts` covers
  absent, malformed, overlapping, missing-rate and privacy cases; `tokenomics-skill.test.ts` checks
  the documented schema and rollback guidance.
- **CostPerVerifiedResult and comparable cohorts** — `tokenomics-accounting.ts` and
  `tokenomics-evidence.ts` compute the numerator, verified denominator, horizons and coverage over
  the full start-time cohort before the detail cap; `tokenomics-accounting.test.ts` and
  `tokenomics-acceptance.test.ts` ("computes cohort outcomes..." and several cohort-boundary cases)
  cover it.
- **Conservative ranking and guardrails** — `tokenomics-ranking.ts` ranks verified optimizations by
  daily saving, evidence, persistence and identity while evaluating completion, verification, speed
  and autonomy guardrails; `tokenomics-ranking.test.ts` and `tokenomics-acceptance.test.ts` cover
  the thresholds, incompatible populations and regression blocks.
- **At most one public finding per window** — `tokenomics-window.ts` freezes the selection and
  `tokenomics-publication.ts` plus `tools.ts` enforce the frozen intent and publisher boundary;
  `tokenomics-window.test.ts`, `tokenomics-publication.test.ts`, `tools.test.ts` and
  `tokenomics-acceptance.test.ts` cover creates, comments, reopens, replays, interruption, withheld
  drafts, cap overrides and two regressions competing in one window.
- **Child-session attribution investigation** — `tokenomics-evidence.ts`, `tokenomics-accounting.ts`
  and `tokenomics-ranking.ts` expose unlinked children and the child-attribution candidate without
  treating historical exposure as current or recoverable; `tokenomics-ranking.test.ts` ("handles the
  child-attribution investigation...") and `tokenomics-acceptance.test.ts` cover the fixture.
- **Reconcile existing work and verify follow-up** — `tokenomics-publication.ts`
  (`reconcileExistingWork`, `reconcileTokenomicsCandidate`, `selectNextEligible`) and
  `tokenomics-ranking.ts` (`followUp`) implement canonical identity, coverage reconciliation, the
  latest-verdict precedence and post-change statuses; `tokenomics-publication.test.ts` and
  `tokenomics-acceptance.test.ts` cover these paths.
- **Preserve owner approval, App identity, sanitizer and #55 restriction** — `publisher.ts`,
  `preflight.ts`, `config.ts` and the backlog delta keep the approval boundary, App identity,
  sanitizer, disabled row and activation restriction; `preflight.test.ts`, `publisher.test.ts` and
  `tokenomics-skill.test.ts` cover them. No code path closes #55 or grants approval.

## Design decisions

- **D1 independent discovery job** — `config.ts` default, `schedule.ts` prompt/bootstrap/sync,
  `preflight.ts` prerequisites, `assets/backlog-tokenomics/SKILL.md`; `config.test.ts`,
  `schedule.test.ts`, `preflight.test.ts`, `tokenomics-skill.test.ts`.
- **D2 shared project-scoped evidence source** — `packages/plugin-observability/src/host/reader.ts`,
  `episodes.ts`, `records.ts`, metrics/scorecard exports, wired through `index.ts` and
  `tokenomics-evidence.ts`; `packages/plugin-observability/test/{reader,episodes,records,metrics,scorecard}.test.ts`,
  `performance-acceptance.test.ts` and `tokenomics-acceptance.test.ts`.
- **D3 bind collection to the scheduled job and bound main project** — `schedule.ts`
  `scheduledReminderFromEvents`/`scheduledReminderMatches`, `index.ts` `scheduledJobPrompt()`, and
  `tokenomics-evidence.ts`/`tokenomics-window.ts` authorization; `schedule.test.ts` ("scheduled
  delivery proof"), `tokenomics-evidence.test.ts` refusal cases and `tokenomics-window.test.ts`.
- **D4 confirmed/estimated/resource modes and population coverage** — `tokenomics-accounting.ts`,
  `tokenomics-contract.ts`, `tokenomics-evidence.ts`; `tokenomics-accounting.test.ts`,
  `tokenomics-evidence.test.ts`, `tokenomics-acceptance.test.ts`.
- **D5 four-component pricing and route resolution** — `tokenomics-tariffs.ts`,
  `tokenomics-accounting.ts`, `records.ts`; `tokenomics-accounting.test.ts`,
  `tokenomics-tariffs.test.ts`, `tokenomics-acceptance.test.ts` ("prices each assistant message by
  its own consumption time...").
- **D6 machine-local tariff configuration and allocation** — `tokenomics-tariffs.ts`,
  `tokenomics-contract.ts`; `tokenomics-tariffs.test.ts`, `tokenomics-skill.test.ts`.
- **D7 exactly-once successful and unsuccessful attribution** — `tokenomics-accounting.ts`,
  `records.ts`, `episodes.ts`, `tokenomics-evidence.ts`; `tokenomics-accounting.test.ts`,
  `tokenomics-evidence.test.ts`, `tokenomics-acceptance.test.ts`.
- **D8 CostPerVerifiedResult and cohort accounting** — `tokenomics-accounting.ts`,
  `tokenomics-evidence.ts`; `tokenomics-accounting.test.ts`, `tokenomics-acceptance.test.ts`
  (full-cohort-before-cap, boundary-start and incomplete-crossing cases).
- **D9 fixed observation windows, cutoff derivation and current exposure** — `tokenomics-window.ts`
  `derivePublicationWindow`/`publicationWindowBounds`, `tokenomics-evidence.ts`; `tokenomics-window.test.ts`,
  `tokenomics-evidence.test.ts`, `tokenomics-acceptance.test.ts` (historical-only, single-firing and
  boundary cases).
- **D10 attainable baseline, evidence levels and daily saving** — `tokenomics-ranking.ts`
  (`evaluateBaseline`, `dailySaving`, `rankCandidates`, `TOKENOMICS_POLICY`); `tokenomics-ranking.test.ts`
  and `tokenomics-acceptance.test.ts`.
- **D11 guardrails from matched scorecards** — `scorecard` comparison carried by the observability
  source, `tokenomics-ranking.ts` `evaluateGuardrails`, `tokenomics-evidence.ts`; `tokenomics-ranking.test.ts`,
  `tokenomics-acceptance.test.ts`, `packages/plugin-observability/test/scorecard.test.ts`.
- **D12 optimization-first, measurement-gap fallback and quiet** — `tokenomics-ranking.ts`
  `selectFinding`/`measurementGapQualifies`/`rankMeasurementGaps`, `tokenomics-publication.ts`
  reconciliation; `tokenomics-ranking.test.ts`, `tokenomics-publication.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **D13 child-attribution first candidate** — `tokenomics-ranking.ts`/`tokenomics-evidence.ts`
  candidate register and `tokenomics-accounting.ts` unlinked-child accounting; `tokenomics-ranking.test.ts`
  ("handles the child-attribution investigation...") and `tokenomics-acceptance.test.ts`.
- **D14 canonical identity and existing-work reconciliation** — `tokenomics-publication.ts`
  `canonicalTitleFor`, `tokenomicsFingerprint`, `reconcileExistingWork`, `reconcileTokenomicsCandidate`,
  `selectNextEligible`, `selectNextEligible` rank preservation; `tokenomics-publication.test.ts`,
  `tokenomics-ranking.test.ts`, `tokenomics-skill.test.ts`.
- **D15 one durable decision per window** — `tokenomics-window.ts` claim/freeze/complete/replay,
  `tokenomics-publication.ts` frozen-intent guards, `tools.ts` registered publication path and
  `publisher.ts`; `tokenomics-window.test.ts`, `tokenomics-publication.test.ts`, `tools.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **D16 bounded investigation and separate research accounting** — `tokenomics-evidence.ts`
  research exclusions/partial flag, `tokenomics-accounting.ts`, `assets/backlog-tokenomics/SKILL.md`;
  `tokenomics-evidence.test.ts` ("isolates late investigation activity..."),
  `tokenomics-acceptance.test.ts` ("...separate research accounting..."), `tokenomics-skill.test.ts`.
- **D17 follow-up verification and recurrence eligibility** — `tokenomics-ranking.ts` `followUp`,
  `tokenomics-publication.ts` latest-verdict reconciliation and `selectNextEligible`;
  `tokenomics-publication.test.ts` (latest-verdict and two-regressions cases),
  `tokenomics-acceptance.test.ts` ("covers ... follow-up with at most one finding per window").

## tokenomics delta requirements

### Requirement: Scheduled tokenomics investigation

- **Installation schedules nothing** — `config.ts` disabled default and `schedule.ts` bootstrap;
  `schedule.test.ts` ("creates no tokenomics task...").
- **An enabled job investigates engineering expenditure** — `schedule.ts` `jobPrompt`, skill
  `assets/backlog-tokenomics/SKILL.md`; `tokenomics-skill.test.ts`, `schedule.test.ts`.
- **Performance tuning is disabled** — tokenomics config/preflight are independent;
  `preflight.test.ts` tokenomics and performance cases; `tokenomics-acceptance.test.ts`
  ("supports disabled/bootstrap/sync...").

### Requirement: Project-scoped evidence collection

- **Scheduled collection uses the main project** — `tokenomics-evidence.ts` root/bounds/exclusions;
  `tokenomics-evidence.test.ts`, `tokenomics-acceptance.test.ts`.
- **An ordinary session supplies the correct root** — `index.ts` `scheduledJobPrompt` requires
  schedule delivery proof; `schedule.test.ts` "scheduled delivery proof"; `tokenomics-evidence.test.ts`
  refusal cases.
- **A textual marker is copied into an ordinary session** — `schedule.ts`
  `scheduledReminderFromEvents` rejects source kind `user`; `schedule.test.ts` "parses only a
  schedule-produced one-shot reminder..." and `tokenomics-evidence.test.ts` caller refusal cases.
- **A scheduled delivery belongs to another task or job** — `scheduledReminderMatches` checks the
  bound task id, active status, prompt equality and marker; `schedule.test.ts` second scheduled-proof
  case.
- **Another discovery job requests access** — job-bound marker and delivery checks in
  `tokenomics-evidence.ts`/`index.ts`; `tokenomics-evidence.test.ts` refusal cases.
- **A disabled job requests evidence** — `tokenomics-evidence.ts` disabled check;
  `tokenomics-evidence.test.ts`.
- **Project resolution fails** — `tokenomics-evidence.ts` root validation;
  `tokenomics-evidence.test.ts` ("unrelated-root", "root", "unreadable-root").
- **Matching investigations share measurement semantics** — shared observability source and
  `tokenomics-evidence.ts`; `tokenomics-acceptance.test.ts`, `performance-acceptance.test.ts`,
  observability reader/metrics tests.

### Requirement: Bounded evidence response and failure reporting

- **A supported window is collected** — `collectTokenomicsEvidence` result assembly;
  `tokenomics-evidence.test.ts` result-shape test; `tokenomics-acceptance.test.ts`.
- **The response reaches its bound** — `tokenomics-evidence.ts` `maxBytes`/candidate capping;
  `tokenomics-evidence.test.ts` bounded-response test.
- **The episode detail sample is capped** — `tokenomics-accounting.ts`/`tokenomics-evidence.ts`
  full-cohort-before-cap; `tokenomics-acceptance.test.ts` ("computes cohort outcomes...").
- **A required source fails** — `tokenomics-evidence.ts` source failure; `tokenomics-evidence.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **An optional source is unavailable** — optional workflow/billing degradation;
  `tokenomics-evidence.test.ts` ("handles optional unknown percentiles...").
- **A sample is absent** — unknown percentiles; `tokenomics-evidence.test.ts` ("reports unknown token
  percentiles...").
- **Sensitive evidence stays outside the response** — bounded response/redaction and no tariffs;
  `tokenomics-evidence.test.ts` sensitive-fields test and `tokenomics-publication.test.ts`
  disclosure tests.

### Requirement: Read-only investigation and bounded reproduction

- **Collection is repeated** — read-only observability source and window reads;
  `tokenomics-evidence.test.ts`, `tokenomics-acceptance.test.ts`.
- **An isolated reproduction is possible** — skill contract; `tokenomics-skill.test.ts` budget and
  experiment checks.
- **Reproduction requires intervention** — skill contract; `tokenomics-skill.test.ts`.
- **The investigation reaches its time limit** — skill contract; `tokenomics-skill.test.ts`.
- **An optimization is established** — `followUp`/publication boundaries never approve;
  `tokenomics-ranking.test.ts`, `tokenomics-publication.test.ts`, `tokenomics-skill.test.ts`.

### Requirement: Explicit cost measurement modes

- **A confirmed charge and an estimate describe the same work** — `tokenomics-accounting.ts` billed
  precedence; `tokenomics-accounting.test.ts`.
- **Confirmed charges establish cost per verified result** — `tokenomics-accounting.ts` cohort
  pricing; `tokenomics-accounting.test.ts`, `tokenomics-acceptance.test.ts`.
- **A general invoice and its route detail cover the same expenses** — overlap counting;
  `tokenomics-accounting.test.ts`, `tokenomics-acceptance.test.ts`.
- **Charge independence cannot be established** — `tokenomics-accounting.ts` overlap refusal;
  `tokenomics-accounting.test.ts`, `tokenomics-acceptance.test.ts`.
- **Confirmed charges are incompatible** — incompatible currency/population handling;
  `tokenomics-accounting.test.ts`, `tokenomics-evidence.test.ts`.
- **Confirmed charge populations scope measured coverage** — `tokenomics-accounting.ts` population
  matching; `tokenomics-accounting.test.ts`, `tokenomics-acceptance.test.ts`.
- **Confirmed charges cover only part of the measured cohort** — incomplete coverage leaves
  monetary effectiveness unknown; `tokenomics-evidence.test.ts`, `tokenomics-acceptance.test.ts`.
- **Fully covered routes have an extra unmatched charge** — extra-charge rejection;
  `tokenomics-acceptance.test.ts` ("keeps fully covered route charges valid...").
- **Only tariff-based evidence is available** — estimated mode; `tokenomics-accounting.test.ts`.
- **Monetary evidence is unavailable** — resource-only mode; `tokenomics-accounting.test.ts`,
  `tokenomics-tariffs.test.ts`.
- **Monetary and quota measurements coexist** — separate totals/populations;
  `tokenomics-accounting.test.ts`, `tokenomics-ranking.test.ts`.
- **A material contender cannot be compared** — withheld global winner;
  `tokenomics-ranking.test.ts` ("separates currencies..." and "never selects an optimization...").

### Requirement: Component-level usage pricing

- **All usage components are present** — `tokenomics-accounting.ts` component formula;
  `tokenomics-accounting.test.ts`.
- **The aggregate total is absent** — `tokenomics-accounting.test.ts` ("ignores totalTokens alone...").
- **The aggregate total disagrees with the components** — same test; invariant to `totalTokens`.
- **Codex usage is already normalized** — `tokenomics-accounting.test.ts` ("does not renormalize...").
- **The title request uses a different route** — `tokenomics-tariffs.ts` route resolution;
  `tokenomics-tariffs.test.ts`.
- **A default model remains unresolved** — route sentinel handling; `tokenomics-tariffs.test.ts`,
  `tokenomics-evidence.test.ts`.

### Requirement: Missing usage and unknown prices

- **A usage component is absent** — `tokenomics-accounting.ts` presence rules;
  `tokenomics-accounting.test.ts`.
- **A component is explicitly zero** — explicit-zero handling; `tokenomics-accounting.test.ts`.
- **A rate is explicitly zero** — explicit-zero rate; `tokenomics-accounting.test.ts`.
- **A positive component has no price** — unknown-price handling; `tokenomics-accounting.test.ts`,
  `tokenomics-tariffs.test.ts`.
- **A message has no usage** — absent usage coverage; `tokenomics-accounting.test.ts`,
  `tokenomics-evidence.test.ts`.
- **A count is invalid** — invalid-count exclusion; `tokenomics-accounting.test.ts`.

### Requirement: Machine-local tariff resolution

- **The tariff file is absent** — `tokenomics-tariffs.ts` absent success;
  `tokenomics-tariffs.test.ts`.
- **Consumption occurs at a tariff boundary** — per-message resolution;
  `tokenomics-tariffs.test.ts`, `tokenomics-acceptance.test.ts`.
- **An open-ended interval applies** — interval resolver; `tokenomics-tariffs.test.ts`.
- **The route has overlapping intervals** — overlap refusal with field diagnostic;
  `tokenomics-tariffs.test.ts`.
- **Tariff configuration is invalid** — validation and field-only diagnostics;
  `tokenomics-tariffs.test.ts`.
- **A route has no matching tariff** — unmatched route stays resource-only;
  `tokenomics-tariffs.test.ts`.

### Requirement: Subscription and quota accounting

- **Subscription allocation is supported** — `tokenomics-tariffs.ts`/`tokenomics-accounting.ts`
  allocation formula; `tokenomics-tariffs.test.ts`.
- **The allocation denominator is unavailable** — unknown denominator handling;
  `tokenomics-tariffs.test.ts`.
- **The allocation basis or billing period is incomplete** — missing-field/incomplete-period refusal;
  `tokenomics-tariffs.test.ts`.
- **Consumption falls under a fixed subscription** — allocation never claims a payment saving;
  `tokenomics-tariffs.test.ts`, `tokenomics-accounting.test.ts`.
- **Additional charges are confirmed** — separate additional charge accounting;
  `tokenomics-accounting.test.ts`.

### Requirement: Exactly-once attribution of delegated work

- **A child inherits its parent's history** — `episodes.ts`/`records.ts` inherited-prefix exclusion;
  observability episodes tests and `tokenomics-accounting.test.ts`.
- **Several children execute in parallel** — child joins once per episode;
  `episodes.test.ts`, `tokenomics-accounting.test.ts`.
- **A child overlaps the window without its parent** — parent-chain reconstruction;
  `episodes.test.ts`, `tokenomics-accounting.test.ts`.
- **A child's parent exists without an attributable episode** — unlinked-child category;
  `episodes.test.ts`, `tokenomics-evidence.test.ts`.
- **Work occurs outside an episode** — separate outside-episode accounting;
  `tokenomics-accounting.test.ts`, `episodes.test.ts`.

### Requirement: Exactly-once accounting of unsuccessful attempts

- **A failed attempt consumed resources** — structured attempt accounting;
  `tokenomics-accounting.test.ts`, observability records/reader tests.
- **A stream repeats cumulative snapshots** — producer-semantics classification;
  observability attempt fixtures and `tokenomics-accounting.test.ts`.
- **A committed message already accounts for an attempt** — duplicate-ownership exclusion;
  `tokenomics-accounting.test.ts`, `records.test.ts`.
- **Equal counts describe different attempts** — independent-attempt counts;
  `tokenomics-accounting.test.ts`.
- **Attempt ownership cannot be established** — ambiguous attempts remain separate;
  `tokenomics-accounting.test.ts`, `tokenomics-evidence.test.ts`.

### Requirement: Cost per verified result

- **Unsuccessful work belongs to the measured cohort** — `tokenomics-accounting.ts` numerator;
  `tokenomics-accounting.test.ts`.
- **Completion lacks verification evidence** — done-checkpoint requirement;
  `tokenomics-accounting.test.ts`.
- **The episode sample is smaller than the cohort** — full cohort before detail cap;
  `tokenomics-acceptance.test.ts`.
- **An episode starts before the window and spends inside it** — separate event-time/cohort fields;
  `tokenomics-accounting.test.ts`, `tokenomics-acceptance.test.ts`.
- **Crossing work has incomplete components** — cohort component coverage separation;
  `tokenomics-accounting.test.ts`, `tokenomics-acceptance.test.ts`.
- **A checkpoint continues work** — `continue` not verified; `tokenomics-accounting.test.ts`.
- **There are no verified results** — zero denominator unknown; `tokenomics-accounting.test.ts`.
- **Lower expenditure produces fewer verified results** — CPVR guardrail for improvement;
  `tokenomics-accounting.test.ts`, `tokenomics-ranking.test.ts`.
- **Work is still in progress** — cutoff outcomes; `tokenomics-accounting.test.ts`.
- **Resource effectiveness is measured** — native unit per verified result;
  `tokenomics-accounting.test.ts`, `tokenomics-evidence.test.ts`.
- **A review or merge is observed** — verified completion remains checkpoint-bound;
  `tokenomics-accounting.test.ts`.

### Requirement: Fixed observation windows and cohort accounting

- **Consumption crosses a daily boundary** — half-open boundaries/clipping;
  `tokenomics-window.test.ts`, `tokenomics-accounting.test.ts`.
- **An event occurs at the upper boundary** — exclusive upper bound; same tests.
- **A baseline completion occurs after its cutoff** — cutoff observation; `tokenomics-accounting.test.ts`.
- **Historical observations overlap** — overlap not independent samples; `tokenomics-accounting.test.ts`,
  `tokenomics-evidence.test.ts`.
- **Daily verified completions are sparse** — 7/30-day horizon evidence; `tokenomics-accounting.test.ts`.
- **Historical frequency exceeds current exposure** — daily ranking from current exposure;
  `tokenomics-acceptance.test.ts` historical-only and single-firing cases.
- **A single current firing has no matched current control** — current firing count;
  `tokenomics-evidence.test.ts`, `tokenomics-acceptance.test.ts`.
- **Longer-window selectors have no current manifestation** — zero confirmed current exposure;
  `tokenomics-acceptance.test.ts`.
- **A boundary-start episode spends inside a daily window** — separate event-time spend;
  `tokenomics-acceptance.test.ts`.

### Requirement: Scheduled occurrence derivation

- **Delivery is late** — `derivePublicationWindow` keeps scheduled cutoff;
  `tokenomics-window.test.ts`.
- **An interrupted occurrence is resumed** — claim/pending resume; `tokenomics-window.test.ts`.
- **The first delivery has no journal** — latest recurrence; `tokenomics-window.test.ts`.
- **Several scheduled occurrences were missed** — ambiguous refusal; `tokenomics-window.test.ts`.
- **A completed occurrence is replayed** — terminal replay; `tokenomics-window.test.ts`.

### Requirement: Attainable baseline and recoverable daily expenditure

- **A controlled baseline exists** — baseline precedence; `tokenomics-ranking.test.ts`.
- **A budget has no demonstrated attainment** — unattainable budget remains signal;
  `tokenomics-ranking.test.ts`.
- **An alternative increases expenditure** — negative saving exclusion; `tokenomics-ranking.test.ts`.
- **Two symptoms share one mechanism** — grouping/no double sum; `tokenomics-ranking.test.ts`.
- **A large cache-read share is observed** — exposure without removable cause; `tokenomics-ranking.test.ts`.
- **Comparative daily saving sums current executions** — `dailySaving`; `tokenomics-ranking.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **Different signals share one measured population** — comparability by population/basis;
  `tokenomics-ranking.test.ts`, `tokenomics-acceptance.test.ts`.

### Requirement: Evidence qualification and deterministic ranking

- **A candidate lacks an attainable baseline** — signal classification; `tokenomics-ranking.test.ts`.
- **Independent direct observations are counted** — independent execution threshold;
  `tokenomics-ranking.test.ts`.
- **Comparative evidence is insufficient** — 10-per-side boundary; `tokenomics-ranking.test.ts`.
- **Statistical evidence is insufficient** — 20-per-side boundary; `tokenomics-ranking.test.ts`.
- **Coverage is insufficient** — 80% threshold/material gap; `tokenomics-ranking.test.ts`.
- **Supported saving bounds are available** — midpoint/relative uncertainty;
  `tokenomics-ranking.test.ts`.
- **The supported range is too wide** — 25%/non-positive lower bound; `tokenomics-ranking.test.ts`.
- **Candidate enumeration changes** — deterministic tie/order; `tokenomics-ranking.test.ts`.

### Requirement: Quality, speed, verification, and autonomy guardrails

- **Scorecard cohorts are compared** — shared scorecard comparisons through `tokenomics-evidence.ts`
  and `tokenomics-ranking.ts`; `tokenomics-ranking.test.ts`, `tokenomics-acceptance.test.ts`.
- **A matched speed regression blocks an optimization** — active-time guardrail;
  `tokenomics-ranking.test.ts`, `tokenomics-acceptance.test.ts`.
- **Workload conditions differ** — comparability refusal; `tokenomics-ranking.test.ts`.
- **Verified share improves through abandonment** — overall completion guardrail;
  `tokenomics-ranking.test.ts`.
- **Execution becomes slower** — p50/p90 guardrail; `tokenomics-ranking.test.ts`.
- **Required verification is removed** — verification guardrail; `tokenomics-ranking.test.ts`.
- **Owner intervention increases** — autonomy guardrail; `tokenomics-ranking.test.ts`.
- **A material guardrail is unavailable** — unknown guardrail blocks claim;
  `tokenomics-ranking.test.ts`.
- **A scorecard reports an association** — association cannot establish cause;
  `tokenomics-ranking.test.ts`, `tokenomics-acceptance.test.ts`.

### Requirement: Finding selection and quiet completion

- **Both finding types qualify** — optimization-first `selectFinding`; `tokenomics-ranking.test.ts`.
- **Only a measurement gap qualifies** — gap fallback; `tokenomics-ranking.test.ts`.
- **Neither finding type qualifies** — quiet result; `tokenomics-ranking.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **A historical candidate has no current exposure** — private/no current allowance;
  `tokenomics-ranking.test.ts`, `tokenomics-acceptance.test.ts`.

### Requirement: Actionable measurement gaps and initial child attribution investigation

- **The historical child attribution gap is investigated** — ranking/evidence fixture;
  `tokenomics-ranking.test.ts`, `tokenomics-acceptance.test.ts`.
- **Existing evidence resolves ownership** — evidence attribution; `episodes.test.ts`,
  `tokenomics-accounting.test.ts`.
- **Existing evidence cannot resolve ownership** — gap presentation; `tokenomics-ranking.test.ts`.
- **Only a missing event percentage is available** — measured count-only handling;
  `tokenomics-ranking.test.ts`.
- **Several measurement gaps qualify** — ranked by measured exposure;
  `tokenomics-ranking.test.ts`.
- **A missing metric has no demonstrated effect** — no gap without measured exposure;
  `tokenomics-ranking.test.ts`.

### Requirement: Canonical finding identity and existing work reconciliation

- **Observations change between days** — canonical titles/fingerprints;
  `tokenomics-publication.test.ts`.
- **Measurement enables an optimization** — distinct identities/link;
  `tokenomics-publication.test.ts`.
- **A related change fully covers the finding** — private suppression;
  `tokenomics-publication.test.ts`.
- **An eligible canonical issue already exists** — comment intent; `tokenomics-publication.test.ts`.
- **An equivalent issue belongs to another author** — foreign suppression;
  `tokenomics-publication.test.ts`.
- **A performance finding covers the same mechanism** — `[Performance]` reconciliation;
  `tokenomics-publication.test.ts`.
- **Only part of a candidate is covered** — uncovered remainder refusal;
  `tokenomics-publication.test.ts`.
- **The highest-ranked candidate has no eligible public action** — next eligible actual rank;
  `tokenomics-publication.test.ts`, `tokenomics-ranking.test.ts`.
- **A covered measurement request is not republished** — reconciliation eligibility applied to
  ranked gaps; `tokenomics-ranking.test.ts`.

### Requirement: Durable one-finding window decision

- **Two deliveries compete** — claim holder/lease; `tokenomics-window.test.ts`.
- **A publication intent is frozen** — immutable intent/digests; `tokenomics-window.test.ts`,
  `tokenomics-publication.test.ts`.
- **A canonical comment consumes the window** — confirmed comment allowance;
  `tokenomics-publication.test.ts`, `tokenomics-acceptance.test.ts`.
- **A recurrence reopens a closed issue** — reopen intent allowance; same tests.
- **A public write is interrupted** — pending/reconciliation; `tokenomics-publication.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **A draft is rejected** — `withheld` terminal and no substitute; `tokenomics-window.test.ts`,
  `tokenomics-publication.test.ts`.
- **A withheld window permits the next occurrence** — terminal withheld replay/next window;
  `tokenomics-window.test.ts`.
- **A quiet window is replayed** — terminal quiet replay; `tokenomics-window.test.ts`.
- **Tokenomics window tools require the verified scheduled delivery** — `index.ts`
  `scheduledJobPrompt` wired into `buildTokenomicsWindowTool`; `schedule.test.ts` scheduled-proof
  cases, `tokenomics-window.test.ts` unbound caller case.

### Requirement: Public evidence and private reporting

- **An optimization issue is prepared** — eight ordered sections; `tokenomics-publication.test.ts`,
  `tokenomics-skill.test.ts`.
- **A measurement issue is prepared** — unknown savings and blocked decision;
  `tokenomics-publication.test.ts`, `tokenomics-skill.test.ts`.
- **Commercial terms could be reconstructed** — disclosure checks; `tokenomics-publication.test.ts`.
- **A recurrence comment is prepared** — recurrence comment builder; `tokenomics-publication.test.ts`.
- **A private value appears in outgoing content** — sanitizer/disclosure refusal;
  `tokenomics-publication.test.ts`, `publisher.test.ts`.
- **The private report is retained** — private report/window fields; `tokenomics-window.test.ts`,
  `tokenomics-skill.test.ts`.

### Requirement: Investigation expense isolation

- **The investigation generates model usage** — research attribution/exclusion;
  `tokenomics-evidence.test.ts`.
- **An experiment contributes synthetic activity** — experiment exclusion; skill/evidence tests,
  `tokenomics-skill.test.ts`.
- **Research accounting is incomplete** — partial flag; `tokenomics-evidence.test.ts`.
- **A late investigation generates activity after the scheduled boundary** — collection cutoff and
  run binding; `tokenomics-evidence.test.ts`.
- **Operating costs use incompatible units** — no fabricated net saving;
  `tokenomics-evidence.test.ts`, `tokenomics-accounting.test.ts`.

### Requirement: Subsequent verification of completed optimizations

- **The expected improvement is verified** — `followUp` improved/stop recurrence;
  `tokenomics-ranking.test.ts`, `tokenomics-publication.test.ts`.
- **The target is missed** — remaining loss eligible; same tests.
- **A regression is demonstrated** — regressed verdict eligible; same tests.
- **Two regressions are eligible in one window** — `selectNextEligible` selects only the
  highest-ranked eligible follow-up; the other remains private/eligible;
  `tokenomics-publication.test.ts` ("selects at most one of two regressed follow-ups eligible in the
  same window").
- **Follow-up evidence is insufficient** — pending leaves issue unchanged;
  `tokenomics-ranking.test.ts`, `tokenomics-publication.test.ts`.
- **A later regression supersedes an earlier improvement** — latest-verdict order;
  `tokenomics-publication.test.ts`.
- **A pending follow-up verdict keeps the issue unchanged** — pending precedence;
  `tokenomics-publication.test.ts`.

## backlog-automation delta requirements

### Requirement: Job registry

- **A new discovery job is a configuration entry** — `config.ts`/`schedule.ts`;
  `config.test.ts`, `schedule.test.ts`.
- **A partial configuration overrides the defaults** — `config.test.ts` partial override cases.
- **A dependency job is a configuration entry** — `config.test.ts`, `schedule.test.ts`.
- **Supported optional jobs load together** — `config.test.ts` ("loads release, dependency-update,
  and tokenomics together...").
- **Performance discovery is opt-in** — `config.test.ts`, `schedule.test.ts`, `preflight.test.ts`.
- **Performance discovery is enabled** — `schedule.test.ts` ("creates exactly one enabled performance
  task...").
- **Performance discovery is synchronized** — `schedule.test.ts` ("sync updates or removes only the
  owned performance task").
- **Performance RRULE is invalid before copy or sync** — `config.test.ts` RRULE cases.
- **Only INTERVAL changes with the same DTSTART** — `config.test.ts`, `performance-acceptance.test.ts`.
- **A performance prerequisite is missing** — `preflight.test.ts` performance prerequisite case.
- **Performance does not extend the registry label map** — `config.test.ts` unknown-key cases.
- **An unknown kind is refused** — `config.test.ts` ("refuses an unknown kind...").
- **The registry requires one monitor entry** — `config.test.ts`.
- **A disabled job creates no task and removes its old task** — `schedule.test.ts`.
- **Legacy change caps do not limit selection** — `config.test.ts`, `tools.test.ts`/ranking cases.
- **Issue participation does not expand the registry** — `schedule.test.ts` issue-task tests,
  `issue-delivery` tests.
- **Tokenomics discovery is opt-in** — `config.test.ts`, `schedule.test.ts`.
- **Tokenomics discovery is enabled** — `schedule.test.ts` ("creates one fresh-session tokenomics
  task...").
- **Tokenomics bootstrap is repeated** — `schedule.test.ts` idempotence cases.
- **Tokenomics discovery is synchronized** — `schedule.test.ts` sync cases.
- **The backlog activation restriction remains in force** — `config.ts` defaults, setup composition,
  `validate-repo`/setup checks; `tokenomics-skill.test.ts` #55 guidance.
- **The tokenomics label is missing** — `preflight.test.ts` missing-label case.
- **The tokenomics approval label collides** — `preflight.test.ts` collision case.
- **A tokenomics skill or tool is unavailable** — `preflight.test.ts` missing prerequisite case.
- **The tokenomics job is disabled** — `preflight.test.ts` disabled case.
- **Tokenomics does not extend the registry schema** — `config.test.ts` tariff/unknown-key cases.
- **Tariffs are unavailable** — `tokenomics-tariffs.test.ts`, `preflight.test.ts`.
- **The publication cap is overridden** — `tokenomics-window.ts` window allowance,
  `tokenomics-publication.test.ts`, `tokenomics-acceptance.test.ts`.

### Requirement: Job registry default schedules

- **Omitted jobs use their default schedules** — `config.ts` defaults; `config.test.ts`.
- **Tokenomics has its own default schedule and cap** — `config.ts` disabled daily 04:00 UTC cap 1;
  `config.test.ts` and `schedule.test.ts`.
- **A tokenomics cap override does not replace the window rule** — `tokenomics-window.ts`/
  `tokenomics-publication.ts`; `tokenomics-window.test.ts`, `tokenomics-acceptance.test.ts`.

### Requirement: Discovery jobs

- **A bug becomes an issue** — `discovery.test.ts`, exploratory publisher tests.
- **A refactoring candidate becomes an issue** — `discovery.test.ts`.
- **Discovery writes no code** — `tokenomics-acceptance.test.ts` tracked-tree/index checks,
  `discovery.test.ts`.
- **The issue cap applies** — `published`/cap tests in `discovery.test.ts`, `tokenomics-window.test.ts`.
- **Issue-specific exploration has a separate purpose** — proposal/issue-delivery tests.
- **A verified performance candidate becomes an issue** — `performance-acceptance.test.ts`.
- **A measurement gap is the only eligible finding** — performance acceptance and `tokenomics-ranking.test.ts`.
- **A performance recurrence consumes the allowance** — `performance-acceptance.test.ts`.
- **A performance investigation finds no eligible candidate** — `performance-acceptance.test.ts`.
- **Performance discovery preserves other automation** — `performance-acceptance.test.ts`.
- **A verified tokenomics candidate becomes an issue** — `tokenomics-publication.test.ts`,
  `tools.test.ts`, `tokenomics-acceptance.test.ts`.
- **A measurement gap is the only eligible tokenomics finding** — `tokenomics-ranking.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **A tokenomics recurrence consumes the allowance** — `tokenomics-publication.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **A tokenomics investigation finds no eligible candidate** — `tokenomics-ranking.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **A proposed optimization weakens verification** — `tokenomics-ranking.test.ts`.
- **Investigation expense is isolated** — `tokenomics-evidence.test.ts`.
- **Tokenomics discovery preserves other automation** — `tokenomics-window.test.ts`,
  `tokenomics-acceptance.test.ts`.
- **Related performance work already exists** — `tokenomics-publication.test.ts`.
- **The investigation produces a recommendation** — `tokenomics-publication.test.ts`,
  `followUp` tests.

### Requirement: Issue publication and deduplication

- **A new finding creates one issue** — `publisher.test.ts`, `tools.test.ts`.
- **A repeat updates the canonical issue** — `publisher.test.ts`, `tokenomics-publication.test.ts`.
- **A confirmed occurrence is not commented again** — `publisher.test.ts`.
- **A closed recurrence reopens** — `tokenomics-publication.test.ts`, `publisher.test.ts`.
- **A replay creates no second occurrence** — `tokenomics-window.test.ts`, `publisher.test.ts`.
- **A publication result is uncertain** — `tokenomics-publication.test.ts`, `publisher.test.ts`.
- **A command succeeds without the expected resource** — `publisher.test.ts`.
- **A canonical issue description is preserved** — `publisher.test.ts`.
- **Private content blocks publication** — `publisher.test.ts`, `tokenomics-publication.test.ts`.
- **A lost create response is reconciled** — `publisher.test.ts`, `tokenomics-publication.test.ts`.
- **A lost answer is reconciled** — `publisher.test.ts`.
- **A complete absence check clears the note** — `publisher.test.ts`.
- **An unlabelled marker has incomplete author data** — `publisher.test.ts`.
- **A marker is lost after an accepted create** — `publisher.test.ts`.
- **A create never reached the server** — `publisher.test.ts`.
- **An authoritative lookup establishes absence** — `publisher.test.ts`.
- **A tokenomics caller attempts to bypass the frozen decision** — `tools.test.ts`,
  `tokenomics-publication.test.ts`, `tokenomics-window.test.ts`.
- **An interrupted tokenomics publication resumes** — `tokenomics-publication.test.ts`,
  `tokenomics-window.test.ts`.
- **An existing tokenomics issue consumes the allowance** — `tokenomics-publication.test.ts`.
- **A quiet tokenomics window cannot publish** — `tokenomics-window.test.ts`,
  `tokenomics-publication.test.ts`.
- **Commercial information blocks a tokenomics draft** — `tokenomics-publication.test.ts`.
- **Other discovery caps remain independent** — `publisher.test.ts`, `discovery.test.ts`.

## Verification

- Earlier task-approval records (51/51) and prior green check runs predate the current review
  repairs and are not claimed as fresh evidence here.
- The 2026-12-26 repair added the trusted schedule-delivery proof, the two-regression selection
  regression, the separate default-schedules delta and this reconciliation. No build, generation,
  or test command was run while another live review was active.
- Fresh final gate to record after the review gates settle: `pnpm build` -> `pnpm gen` ->
  `pnpm verify:changed` (with `VITEST_MAX_WORKERS` unset), `openspec validate
  add-tokenomics-automation --strict`, `pnpm design:mockups:check add-tokenomics-automation`, and
  `pnpm reviews:check --change add-tokenomics-automation`.
