## ADDED Requirements

### Requirement: Phase-specific review evidence

The bundled review instructions SHALL identify the engineering objective, supported deployment,
expected application behavior, and observable acceptance criteria relevant to each review phase.
Reviewers SHALL select evidence appropriate to that phase and investigate concrete questions within
the approved scope. Every phase MUST preserve its required inputs, independence, evidence standards,
and verdict contract.

#### Scenario: Whole-spec review examines the plan

- **WHEN** a whole-spec reviewer receives a proposed change
- **THEN** it assesses the proposal, design, applicable delta specs, tasks, and every required finding record as a complete plan
- **AND** it checks requirements, scenarios, design decisions, implementation feasibility, and relevant existing source contracts
- **AND** it does not require the proposed implementation to exist before the plan can pass

#### Scenario: Inspection resolves a specification question

- **WHEN** the reviewed artifacts and relevant source contracts establish whether a proposed behavior is feasible
- **THEN** the reviewer uses that evidence directly without constructing an additional executable reproduction

#### Scenario: A specification question requires execution

- **WHEN** a concrete feasibility question cannot be resolved through inspection of the reviewed artifacts and relevant source contracts
- **THEN** the reviewer may perform a bounded read-only check directly related to that question
- **AND** the resulting finding identifies the supported input, observed behavior, and consequence for the proposed plan

#### Scenario: Task review verifies implemented behavior

- **WHEN** a task or section reviewer evaluates implemented behavior
- **THEN** it checks the implementation against the covered tasks, accepted requirements, and applicable tests
- **AND** it prefers existing repository tests, isolated fixtures, and deterministic assertions for behavior requiring executable evidence
- **AND** it retains the existing reproduction requirement for a blocking implementation defect

#### Scenario: Integration review verifies combined behavior

- **WHEN** an integration reviewer evaluates the combined implementation
- **THEN** it examines the interactions between the affected components, their shared contracts, and the required integration evidence
- **AND** it checks concrete failure paths introduced by their combination
- **AND** it retains the existing full or focused integration scope and conflict coverage rules

#### Scenario: Existing tests do not establish the outcome

- **WHEN** an applicable repository test does not establish whether a supported operation produces a blocking failure
- **THEN** the reviewer may perform an additional bounded reproduction using isolated inputs and observable application behavior
- **AND** the absence of an existing test does not suppress a demonstrated defect or lower its severity

#### Scenario: Investigation remains proportional

- **WHEN** the reviewer has sufficient evidence to resolve a concrete review question
- **THEN** it proceeds to the remaining required review scope without repeating equivalent probes or collecting unrelated output
- **AND** it retains the evidence necessary to support each reported finding

#### Scenario: Review constraints remain binding

- **WHEN** a proposed reproduction would require modifying the reviewed worktree, accessing unrelated live data, or exceeding the reviewer's granted permissions
- **THEN** the reviewer respects the existing read-only and trust boundaries
- **AND** it evaluates the available evidence under the existing severity rubric without claiming an unperformed reproduction

### Requirement: Review instruction consistency and context

The bundled spec, task, and integration instructions and the shared rendered rubric SHALL provide
consistent phase-specific guidance without duplicating equivalent instructions or investigation
output. Context reduction MUST preserve the review unit key, prepared digest, required artifacts,
applicable prior findings, evidence, and reviewer thread continuity.

#### Scenario: Rendered instructions agree

- **WHEN** the engine renders a bundled review prompt
- **THEN** the shared rubric and phase instruction apply the same severity thresholds, supported scope, evidence requirements, and safety constraints
- **AND** the rendered prompt contains no redundant restatement of an equivalent instruction that changes or obscures the applicable review objective

#### Scenario: Whole-spec review retains complete coverage

- **WHEN** a whole-spec review follows an earlier review of the same unit
- **THEN** the reviewer receives the complete current plan review scope and the prepared digest
- **AND** reducing redundant context does not introduce a focused whole-spec review or omit required finding records

#### Scenario: Focused review retains its evidence

- **WHEN** a task, section, or integration re-review qualifies for focused review
- **THEN** the prompt preserves the complete applicable prior-finding inventory, stable finding identities, required confirmations, and existing diff bounds
- **AND** an inventory that exceeds the existing hard safety limit retains its existing error behavior

#### Scenario: Context reduction preserves continuity

- **WHEN** a later eligible round uses a review unit with a usable child and matching reviewer identity
- **THEN** the engine continues that child and its eligible provider thread under the existing continuity rules
- **AND** instruction changes do not discard a usable thread, erase its transcript, or create a replacement child solely to reduce context

#### Scenario: Security requirements remain explicit

- **WHEN** the approved change contains a security boundary, a data-loss criterion, or another safety-critical requirement
- **THEN** the review instructions preserve its actual meaning and the evidence required to evaluate it
- **AND** no instruction directs the reviewer to conceal the objective, omit relevant terminology, suppress findings, or weaken safeguards to influence provider classification

### Requirement: Policy refusal admission

A current `CYBER_POLICY` refusal — a canonical record or confirmed failed-run diagnostic linked
to a preserved blocking verdict — SHALL prevent automatic and model-initiated redispatch of the
affected unit against unchanged reviewed inputs. Matching SHALL use actual reviewed content with
snapshot exclusions and artifact normalization. The restriction SHALL survive host restarts and
recovery, and MUST NOT approve the unit, consume another transport attempt, or block independent
units.

#### Scenario: Repeated model start is refused

- **WHEN** the model calls `workflows start` for a unit whose current reviewed inputs carry a `CYBER_POLICY` error
- **THEN** the engine returns the existing refusal with its record reference and recovery guidance
- **AND** no new review round, child activation, or provider request starts
- **AND** the rejected request does not replace the authoritative record or create an unconsumed explicit retry

#### Scenario: Automatic close cannot repeat the refusal

- **WHEN** an unchanged unit has a current `CYBER_POLICY` record and a turn close, watcher event, or automatic trigger evaluates it
- **THEN** the unit remains due and unapproved without dispatching a reviewer regardless of `reviewAutostart`
- **AND** the existing per-turn refusal delivery bound remains in effect

#### Scenario: Another session observes the refusal

- **WHEN** another session requests the same review unit against the same reviewed inputs
- **THEN** the current policy refusal applies to that session and no replacement reviewer starts

#### Scenario: Recovery preserves the refusal

- **WHEN** the host restarts after the policy refusal record was published, including before the publishing run file was updated
- **THEN** recovery reconciles the review step as blocked with the existing record and grants no approval
- **AND** neither resume, adoption, nor an outstanding model-initiated retry activates a reviewer against the unchanged refused inputs

#### Scenario: Batch start isolates the refused unit

- **WHEN** a `workflows start` request with `all: true` selects a policy-refused unit and other eligible units
- **THEN** the batch reports the affected unit as refused with its bounded reason
- **AND** every other eligible unit follows its existing admission and concurrency rules

#### Scenario: A reviewer change does not constitute remediation

- **WHEN** the same refused review inputs are requested through a different reviewer, model, effort, or provider configuration
- **THEN** that configuration change alone does not authorize an automatic or model-initiated replacement review

#### Scenario: Revised reviewed inputs permit a new round

- **WHEN** the actual reviewed inputs change and the affected unit becomes eligible under its scope-specific review rules
- **THEN** a new review may start through the existing authorized admission path
- **AND** the prior refusal grants no approval for the revised inputs
- **AND** the existing reviewer identity, thread continuity, and snapshot rules apply

#### Scenario: Unrelated activity does not clear the refusal

- **WHEN** the host restarts, another session opens, an unrelated file changes, or a spec-review task checkbox changes without changing the normalized reviewed plan digest
- **THEN** the refusal remains effective for the unchanged review inputs

#### Scenario: Live-fallback refusal uses reviewed content identity

- **WHEN** an unscoped task or section review publishes a `CYBER_POLICY` refusal through the live-worktree fallback
- **THEN** the engine SHALL retain the refused attempt's reviewed content identity using the same worktree input selection, change-artifact normalization, and coverage rules as the corresponding snapshot review
- **AND** the authoritative verdict SHALL retain its original prepared digest
- **AND** a difference in the ordinary live worktree digest alone MUST NOT establish that the reviewed inputs changed
- **AND** switching between snapshot and live-fallback execution MUST NOT independently clear the refusal

#### Scenario: Another task's approval preserves a live-fallback refusal

- **WHEN** two already checked standalone tasks A and B have no scoped input binding, A publishes a live-fallback `CYBER_POLICY` refusal, and B subsequently publishes its portable approval under the same change's `reviews/` directory
- **AND** A's reviewed implementation and normalized change artifacts remain unchanged
- **THEN** repeated explicit `workflows start` requests for A SHALL produce zero additional reviewer activations even when the ordinary live worktree digest changes
- **AND** the engine SHALL preserve A's authoritative refusal and original verdict digest without creating an eligible pending retry
- **AND** B's valid approval SHALL remain unaffected
- **AND** the same restriction SHALL apply after host recovery

#### Scenario: A material implementation change permits a new live-fallback round

- **WHEN** an implementation input covered by a live-fallback policy refusal changes and the engine verifies the resulting difference in reviewed content
- **THEN** the next eligible explicit request SHALL permit a fresh review under the existing admission rules
- **AND** the prior refusal grants no approval for the revised inputs

#### Scenario: Unverifiable reviewed inputs preserve the refusal

- **WHEN** a confirmed policy refusal applies to the selected review unit and the engine cannot establish its refused input baseline or reliably compare the applicable current reviewed inputs
- **THEN** the engine SHALL retain the admission restriction and report the unavailable comparison
- **AND** missing digest candidates, an unreadable input tree, or an unavailable artifact digest MUST NOT establish a material input change
- **AND** no automatic or ordinary model-initiated reviewer activation SHALL occur

#### Scenario: Preserved prior verdict carries a confirmed refusal

- **WHEN** the local authoritative record is a preserved blocking `FINDINGS` or terminal `ERROR` and an authenticated failed exceptional run carries a confirmed `CYBER_POLICY` diagnostic bound to that record's path, digest, content fingerprint, and coverage for unchanged reviewed inputs
- **THEN** the engine treats that confirmed run diagnostic as the current policy refusal basis for admission and operator recovery without replacing the preserved record
- **AND** a run with missing, mismatched, stale, unsigned, or unbound diagnostic evidence does not establish a policy refusal
- **AND** a verified material change to reviewed inputs permits ordinary admission, while unavailable binding or comparison evidence retains the restriction

#### Scenario: Operator requests a review after external resolution

- **WHEN** the underlying provider issue has been addressed without a reviewed-input change and the operator deliberately authorizes a fresh review of the affected unit through a host-confirmed action
- **THEN** the engine may admit one fresh review under the existing reviewer configuration and approval rules
- **AND** a model assertion, ordinary model start, automatic trigger, or previously consumed authorization cannot supply that confirmation
- **AND** a further policy refusal restores the same admission restriction

### Requirement: Policy refusal guidance

The engine SHALL explain a confirmed cybersecurity policy refusal on the affected review's
settlement, status, and gate surfaces. Guidance SHALL identify the provider decision, review unit,
and applicable recovery action without exposing sensitive content or claiming knowledge of the
specific trigger. Documentation SHALL explain review preparation and supported investigation of
suspected false positives.

#### Scenario: Operator receives an actionable explanation

- **WHEN** a review settles with `CYBER_POLICY`
- **THEN** the diagnostic identifies the reviewer, affected change and unit, failure code, digest, and record reference
- **AND** it explains that the provider refused the review and no approval was produced
- **AND** it directs the operator to inspect the requested objective, authorized scope, expected behavior, and supporting evidence before requesting another round

#### Scenario: The exact trigger is unknown

- **WHEN** the provider supplies a policy classification without identifying the responsible input
- **THEN** the diagnostic distinguishes the confirmed refusal from any hypothesis about the prompt, terminology, reviewed artifacts, investigation, or transcript
- **AND** it does not claim that a particular file, phrase, or command caused the refusal

#### Scenario: Recovery guidance does not encourage blind retries

- **WHEN** a current policy refusal appears in a run result, status, settlement message, or turn-close refusal
- **THEN** the guidance identifies the conditions for a deliberate new review
- **AND** it does not recommend an immediate unchanged retry, automatic provider substitution, or removal of required safety checks

#### Scenario: Review authoring guidance

- **WHEN** an author reads the review preparation documentation
- **THEN** it explains how to state the engineering objective, supported deployment, application invariants, expected state transitions, and acceptance evidence
- **AND** it includes a representative ordinary application change and distinguishes specification inspection from implementation reproduction

#### Scenario: Suspected false positive investigation

- **WHEN** an operator reads the policy refusal troubleshooting documentation
- **THEN** it explains how to identify the confirmed failure code, inspect the legitimate review scope, and seek clarification through supported provider channels
- **AND** it explains that provider classification remains external and that legitimate reviews cannot be guaranteed to avoid every false positive
- **AND** it warns against sharing credentials, raw session transcripts, or private reviewed content in diagnostic reports

## MODIFIED Requirements

### Requirement: Review verdict contract

A review SHALL compute the scope digest, run the resolved reviewer with the bundled instruction
and change, task, and digest context, and accept one fenced JSON verdict echoing that digest.
The reviewer SHALL return `FINDINGS` for any reproducible in-envelope P0 or any blocking
conformance gap and `PASS` otherwise, listing remaining non-blocking P1 observations in either
case. Every conformance ledger `gap` row and every `spec-conformance` finding is a blocking
conformance gap even when its general severity is P1. The engine SHALL validate focused
confirmations and, where the review requires a conformance ledger, its complete all-`met`
coverage; reject a `PASS` containing a P0 or a blocking conformance gap; treat missing,
incomplete, or malformed required conformance coverage as invalid output; and never convert
`FINDINGS` or `ERROR` into approval.
An explicit `CYBER_POLICY` refusal SHALL settle the affected review as a terminal `ERROR` with its
confirmed policy code, actual reviewer identity, attempt count, and prepared digest without
accepting partial reviewer output as a verdict when no prior blocking verdict is preserved.

An owner-authorized exceptional unchanged round that ends without a new verdict SHALL preserve any
prior authoritative `FINDINGS` or terminal `ERROR` record byte-for-byte unchanged and SHALL record
its failure diagnostic on the run. This preservation precedence applies to malformed output and to
a confirmed `CYBER_POLICY` refusal alike. Mandatory publication of a new terminal `ERROR` record
with the `invalid-output` failure class for a malformed response, or with the confirmed policy code
for a policy refusal, applies only when no prior blocking verdict is preserved. When a prior
blocking verdict is preserved on a confirmed `CYBER_POLICY` refusal, the failed run SHALL retain
the canonical policy diagnostic, actual reviewer identity, attempt count, prepared and reviewed
content identity, and the preserved record path, digest, content fingerprint, and coverage; that
confirmed run evidence SHALL be the basis for policy refusal admission and recovery while the
preserved record remains unchanged.

When a host-confirmed policy recovery attempt fails transiently while the original refusal
remains current, the engine SHALL settle the recovery run once with its own failure diagnostics
and MUST NOT publish a replacement review record or approval. This exception takes precedence
over the general failure publication rules in `Review executor` and `Asynchronous review runs`.
The original refusal SHALL remain authoritative.

#### Scenario: Passing review

- **WHEN** the reviewer returns zero P0/P1 findings, complete all-`met` conformance coverage where required, and the matching digest in the reviewing session
- **THEN** the engine writes a `PASS` record carrying the reviewing session and settles the step from it

#### Scenario: Findings

- **WHEN** the reviewer reproduces at least one in-envelope P0 or records at least one blocking conformance gap, including a P1 `spec-conformance` finding or a conformance ledger `gap` row
- **THEN** the engine writes a `FINDINGS` record and reports every blocking P0 and conformance gap with evidence and fix
- **AND** the record retains any additional non-blocking P1 observations and the unit remains unapproved

#### Scenario: Malformed verdict

- **WHEN** the reviewer returns no single matching verdict, an invalid severity, missing, incomplete, or malformed required conformance coverage, or prose only
- **AND** no prior blocking verdict is preserved by an owner-authorized exceptional unchanged round
- **THEN** an `ERROR` record with the `invalid-output` failure class is written, no `PASS` exists, and the run names the failure and the next action

#### Scenario: Exceptional restart with a malformed response preserves the prior verdict

- **WHEN** an owner-authorized exceptional unchanged round ends without a new verdict because the reviewer returns prose only or another malformed response
- **THEN** the prior authoritative `FINDINGS` or terminal `ERROR` record remains byte-for-byte unchanged and no replacement `ERROR` record is published
- **AND** the failed run records the `invalid-output` failure diagnostic
- **AND** no subsequent ordinary start activates a reviewer for the unchanged unit
- **AND** no confirmed policy refusal basis or policy recovery is created by the malformed-output diagnostic

#### Scenario: Exceptional policy refusal preserves prior FINDINGS and remains recoverable

- **WHEN** a current authoritative `FINDINGS` or terminal `ERROR` record covers unchanged reviewed inputs, the owner authorizes one exceptional unchanged round, and the reviewer returns partial verdict-like output before terminating with a confirmed `CYBER_POLICY` refusal
- **THEN** the prior authoritative record remains byte-for-byte unchanged and no replacement `ERROR`, `PASS`, or portable approval is published
- **AND** the failed run records failure class `permission`, the canonical `CYBER_POLICY` diagnostic, the actual reviewer identity, attempt count, prepared and reviewed content identity, and the preserved record path, digest, content fingerprint, and exact coverage
- **AND** after a host restart ordinary, automatic, pending-explicit, and further exceptional requests activate no reviewer against the unchanged inputs under that confirmed refusal
- **AND** `/workflows retry-policy <refusingRunId>` validates the run-confirmed refusal linked to the preserved verdict and can admit one host-confirmed recovery round whose failure preserves the prior record and whose new verdict replaces it normally

#### Scenario: A P1 conformance gap is blocking

- **WHEN** a reviewer records a P1 `spec-conformance` finding or a conformance ledger `gap` row
- **THEN** the valid verdict is `FINDINGS` with the gap reported with evidence and fix, and the unit remains unapproved
- **AND** a `PASS` carrying that finding or gap row is rejected as invalid output and writes no `PASS`

#### Scenario: Incomplete required conformance coverage is rejected

- **WHEN** an integration review returns `PASS` with a missing, duplicate, unknown, malformed, or evidence-free conformance row
- **THEN** the engine treats the verdict as invalid output and writes no `PASS`
- **AND** a stored `PASS` without a complete all-`met` conformance ledger cannot be reused as approval

#### Scenario: Matching verdict is reused

- **WHEN** the unit's record already holds a valid `PASS` with any required conformance coverage complete and all `met`, `FINDINGS`, or terminal `ERROR` at the current digest
- **THEN** that verdict is reused and no second reviewer starts for the same snapshot unless an eligible fresh round is admitted under the review restart rules

#### Scenario: Scheduled observations remain visible

- **WHEN** a full spec, task, section, or integration review identifies only non-blocking P1 observations outside approved-change conformance gaps and, where the review requires a conformance ledger, has complete all-`met` conformance coverage
- **THEN** the reviewer returns `PASS` and lists those observations with their evidence and fixes
- **AND** the engine retains them in the local record and settles the review step without another round
- **AND** any committed portable task approval retains its existing empty findings array

#### Scenario: A claimed PASS contains a P0

- **WHEN** a reviewer returns `PASS` with a P0 finding or a blocking conformance gap, including a conformance ledger `gap` row or a P1 `spec-conformance` finding
- **THEN** the engine rejects the verdict as invalid output and writes no `PASS`

#### Scenario: The verdict record preserves its review context

- **WHEN** the engine publishes a valid review verdict
- **THEN** it atomically writes the definition, scope, task ID when task-scoped, digest, verdict, findings, required conformance coverage, reviewer identity, time, and reviewing session

#### Scenario: A stale whole-scope record cannot approve current inputs

- **WHEN** evaluation finds a whole-scope record binding a digest different from the current reviewed inputs
- **THEN** the engine ignores that record for current approval and applies the existing review restart rules

#### Scenario: A failure without a verdict remains retryable

- **WHEN** a start, transport, or discarded-input failure produces no verdict, carries no explicit cybersecurity policy refusal, and occurs outside host-confirmed recovery of a current policy refusal
- **THEN** the engine retains the existing retry behavior
- **AND** an `ERROR` is terminal when its attempt produced unusable output or established an explicit `CYBER_POLICY` refusal

#### Scenario: Policy refusal cannot produce approval

- **WHEN** the reviewer stops with `CYBER_POLICY` after returning partial text that resembles a valid verdict and no prior blocking verdict is preserved
- **THEN** the engine records a terminal `ERROR` with the policy failure code and the prepared digest, actual reviewer identity, and attempt count
- **AND** it publishes no `PASS`, committed approval, or synthetic finding
- **AND** the review obligation remains due

#### Scenario: Transient recovery failure preserves the authoritative refusal

- **WHEN** run A publishes a `CYBER_POLICY` refusal, the operator confirms recovery run B against the same reviewed inputs, and B fails transiently before publishing an authoritative outcome
- **THEN** B settles once as unsuccessful with its actual transient failure class and attempt count in its run diagnostics
- **AND** B publishes no replacement `ERROR`, `FINDINGS`, `PASS`, or committed approval
- **AND** A's refusal record retains its publishing run identity, digest, reviewer identity, attempt count, `permission` failure class, and `CYBER_POLICY` diagnostic
- **AND** the review unit remains due and unapproved under A's refusal

### Requirement: Review failure classification and retry

The queue SHALL classify a failed start or run as transient (`child-limit`, `provider-not-started`,
`timeout`) or permanent (`invalid-output`, `config`, `permission`, `reviewed-inputs-changed`).
An unclassified failure SHALL retain its existing `unknown` classification. Outside host-confirmed
recovery of a current policy refusal, transient classes SHALL retry up to `maxAttempts` (default 3)
with bounded exponential backoff and jitter. A queued run SHALL re-check its prepared inputs and
re-prepare once before starting when they changed. A permanent class MUST NOT retry. An explicit
`CYBER_POLICY` failure SHALL be classified as permanent `permission` and SHALL retain its distinct
failure code through settlement and recovery.

One host-confirmed policy recovery authorization SHALL permit exactly one reviewer activation
attempt against the confirmed inputs and reviewer configuration. The engine SHALL consume the
authorization immediately before dispatch, including when the provider rejects the start.

While the original refusal remains current, a transient failure of that attempt SHALL retain
its actual transient classification but MUST NOT schedule a retry, select a fallback reviewer,
or authorize another activation. This restriction takes precedence over ordinary transient
retry rules for failed starts and completed attempts, including `Review queue admission`,
`Parallel review admission`, and `Owned task-review gate`.

The failed recovery SHALL preserve the authoritative refusal under the review verdict contract.
Another activation SHALL require a fresh host-confirmed authorization or an eligible change to
the reviewed inputs. Remaining transport attempts MUST NOT establish authorization.

#### Scenario: Child limit retries

- **WHEN** a start outside host-confirmed policy recovery fails with the active-child-limit error
- **THEN** the run waits with backoff, retries, and records the attempt and class

#### Scenario: Queued inputs are re-checked

- **WHEN** a queued run's prepared inputs change before a slot frees
- **THEN** the queue re-prepares once before starting and records the new digest

#### Scenario: In-run input change is terminal

- **WHEN** a run reports that its reviewed inputs changed during the run
- **THEN** it settles as `ERROR` with `reviewed-inputs-changed`, no retry starts, and the gate asks to finish the writes and re-run

#### Scenario: Native child reports a policy failure

- **WHEN** a native reviewer child fails with a confirmed structured `CYBER_POLICY` code in the committed ending of its accepted review turn or a trusted native result diagnostic `Subagent failure (code: CYBER_POLICY)` with or without an HTTP status
- **THEN** the engine SHALL classify the failure as `permission` with `transient: false`
- **AND** when no prior blocking verdict is preserved, the local record SHALL preserve `CYBER_POLICY`, the actual reviewer identity, the attempt count, and the affected review digest
- **AND** when an exceptional round preserves a prior blocking verdict, that record SHALL remain unchanged and the failed run SHALL preserve the canonical `CYBER_POLICY` diagnostic, actual reviewer identity, attempt count, prepared/input identity, and binding to the preserved record
- **AND** classification MUST NOT require the original provider message, access to private session logs, or the presence of `activation.result.diagnostic` when matching structured failure evidence exists

#### Scenario: Initial local reviewer omits the result diagnostic

- **WHEN** an initial local `codex` reviewer on the supported DSH `0.2.2-rc.2` contract consumes its accepted review message and the matching committed child `turn/end` reports a structured `CYBER_POLICY` failure
- **AND** `activation.result` returns `stopReason: 'error'` without a `diagnostic` property, `maxAttempts` is 3, and `flash` is the configured fallback
- **THEN** the engine SHALL settle exactly one reviewer activation as `ERROR` with failure class `permission` and `transient: false`
- **AND** the authoritative record SHALL preserve `CYBER_POLICY` and an attempt count of one
- **AND** the scheduler MUST NOT schedule a retry, select a fallback reviewer, or activate `flash`
- **AND** the same outcome SHALL apply when the matching events were committed before `startActivation()` resolved

#### Scenario: Unrelated child failure cannot establish a policy refusal

- **WHEN** a local reviewer activation returns no diagnostic and a committed `CYBER_POLICY` failure belongs to another child, activation, or consuming turn
- **THEN** the engine MUST NOT attribute that failure to the current review request
- **AND** the engine SHALL retain the existing failure handling applicable to the current request

#### Scenario: Continued reviewer reports a policy failure

- **WHEN** a continued review unit child ends its accepted review turn with an explicit `CYBER_POLICY` failure
- **THEN** the engine preserves that turn's failure code and applies the same permanent classification as for a newly started child
- **AND** it does not treat the refusal as a diagnostic-free provider stop or silently start a replacement child

#### Scenario: Policy refusal takes precedence over transient wording

- **WHEN** the provider's failure evidence includes the explicit `CYBER_POLICY` code alongside generic product failure wording
- **THEN** the explicit code determines the failure classification
- **AND** no retry timer is armed and no configured fallback reviewer is selected

#### Scenario: Untrusted content cannot manufacture a policy refusal

- **WHEN** a task description, reviewed file, reviewer output, or other untrusted content contains the text `CYBER_POLICY` without a corresponding provider failure
- **THEN** the engine does not classify the attempt as a policy refusal from that content

#### Scenario: Unknown failures remain distinct

- **WHEN** a reviewer reports `Subagent failure (code: UNKNOWN)` without explicit policy evidence
- **THEN** the engine preserves the applicable existing classification and does not infer `CYBER_POLICY` from the reviewed subject or a previous refusal

#### Scenario: Other permission failures retain their classification

- **WHEN** a reviewer reports an authentication, sandbox, authorization, or generic access-policy failure without the explicit `CYBER_POLICY` code
- **THEN** the existing classification and recovery rules apply without creating a cybersecurity policy refusal record

#### Scenario: Transient fallback remains available

- **WHEN** a reviewer outside host-confirmed policy recovery encounters an eligible transient failure with attempts remaining and a configured fallback reviewer
- **THEN** the scheduler retains its existing bounded retry and fallback behavior
- **AND** the resulting record identifies the reviewer that actually executed the settled attempt

#### Scenario: Confirmed recovery stops without a diagnostic

- **WHEN** run A publishes a `CYBER_POLICY` refusal at digest D, the operator confirms run B at D, and B's first `codex` activation stops without a diagnostic with `maxAttempts` set to 3 and `flash` configured as fallback
- **THEN** B records one attempt classified as `provider-not-started` with `transient: true`
- **AND** the authorization is consumed and the scheduler selects no fallback reviewer
- **AND** no retry timer is armed, no second `codex` activation occurs, and `flash` receives zero activations
- **AND** A remains authoritative and B produces no replacement review record or eligible pending retry
- **AND** repeated close, start, and recovery evaluation permit no further activation until a new host-confirmed authorization or an eligible reviewed-input change

#### Scenario: Confirmed recovery start is rejected transiently

- **WHEN** a host-confirmed recovery consumes its authorization and the provider rejects the activation attempt with a transient start failure while the original refusal remains current
- **THEN** the queue retains the actual failure classification and settles the unsuccessful recovery once
- **AND** it schedules no retry, selects no fallback reviewer, and preserves the original refusal
- **AND** the rejected start does not restore the consumed authorization

#### Scenario: Ordinary diagnostic-free stop retains fallback

- **WHEN** an ordinary `codex` review without a current policy refusal stops without a result diagnostic or matching structured terminal failure evidence, with attempts remaining and `flash` configured as fallback
- **THEN** the failure SHALL remain transient `provider-not-started` and the scheduler SHALL select `flash` for the next eligible attempt under the existing backoff rules

#### Scenario: Policy settlement is observable once

- **WHEN** a review attempt ends in a policy refusal
- **THEN** the queue settles the run once with its permanent failure evidence and actual attempt count
- **AND** repeated status reads do not dispatch another reviewer or alter the recorded outcome

### Requirement: Review round restart eligibility

A fresh ordinary review round SHALL be eligible when the unit's applicable reviewed digest differs
from the settled verdict's digest, including a section source change with unchanged task texts,
when the unit's covered checked-task set, task text, or required integration conflict revision
changed, or when a resolved merge conflict is outside the integration verdict's coverage. An
ordinary explicit `workflows start` is a selection, not authorization, and MUST NOT start a reviewer
while a matching `FINDINGS` or terminal `ERROR` binds the unit's current inputs; one exceptional
unchanged round requires direct owner authorization. A fresh host-confirmed policy recovery may
authorize one round against the confirmed unchanged inputs. Every start SHALL satisfy the policy
refusal admission requirement. An integration round MUST also satisfy integration readiness.

A historical task or section `PASS` MUST NOT become due because a later write changed the worktree.

An attempt that ended without a verdict — interrupted by a host restart, cancelled, or a failed
start — MUST NOT count as a settled round. Subject to policy refusal admission, when no prior
blocking settlement exists the next start for that unit SHALL resume the interrupted verdict-less
run when it is resumable; otherwise the next eligible close starts one fresh round and supersedes
the predecessor. When a prior `FINDINGS` or terminal `ERROR` exists, an owner-authorized exceptional
round that ends without a new verdict, including a malformed response or a confirmed
`CYBER_POLICY` refusal, preserves that prior settlement and ordinary suppression; a confirmed
policy refusal additionally restricts activation and provides recovery from the failed run
diagnostic bound to that preserved verdict and its reviewed inputs.
A published round is never resumed as verdict-less, even when the crash left the run file unstamped.

A current `CYBER_POLICY` refusal without a valid host-confirmed authorization for the pending
activation SHALL take precedence over verdict-less recovery, interrupted-run resume, load-time
adoption, unconsumed explicit retry, and automatic fresh-round eligibility. An interrupted
operator-confirmed round whose authorization expired on host restart MUST NOT be resumed or
replaced by another activation against the unchanged refused inputs. Its pending explicit
request MUST NOT remain eligible for dispatch. The existing refusal SHALL remain authoritative
until an eligible subsequent review publishes a replacement outcome.

When `reviewAutostart` is false, eligibility still follows the digest and coverage above, but the
engine starts no round automatically. The due unit is reported with its explicit start command
when eligible and with its policy recovery conditions when a current refusal prevents admission.

#### Scenario: Changed whole-scope digest starts one round

- **WHEN** a whole-scope unit's reviewed worktree or change artifacts change after a settled verdict and `reviewAutostart` is true
- **THEN** the next close starts exactly one round for the unit at the new digest

#### Scenario: Changed coverage starts one round

- **WHEN** a checked task is added to a section unit after its settled verdict without changing the change-artifact digest and `reviewAutostart` is true
- **THEN** the unit is reviewed again because its covered task set changed

#### Scenario: Explicit start begins a fresh round

- **WHEN** a user or the model calls `workflows start` for a unit settled on `FINDINGS` or a terminal `ERROR` other than a current `CYBER_POLICY` refusal and the existing review restart rules authorize a new round, including owner confirmation where required for unchanged `FINDINGS` or invalid output
- **THEN** one round starts for that unit and no automatic path is required
- **AND** a unit settled on a matching `PASS` still reuses that record instead of re-reviewing it
- **AND** without the required authorization no reviewer starts

#### Scenario: An explicit start settles after its verdict

- **WHEN** an explicit `workflows start` publishes its verdict and the turn closes again without another explicit request
- **THEN** the normal settlement applies: no reviewer starts and no approval is granted
- **AND** a `FINDINGS` verdict permits a repair handoff while an `ERROR` keeps its diagnostic

#### Scenario: Verdict-less attempt is not settled

- **WHEN** a review run was interrupted, cancelled, or failed to start before any verdict, no prior blocking settlement exists for the unit, and no current policy refusal prevents admission
- **THEN** its unit stays eligible and the next start resumes it when resumable
- **AND** when `reviewAutostart` is true and the run is not resumable, the next eligible close starts one fresh round and supersedes the predecessor
- **AND** when `reviewAutostart` is false the unit stays due and the close names its explicit start

#### Scenario: Verdict-less run resumes in place

- **WHEN** the next start targets the unit of a resumable interrupted verdict-less run and policy refusal admission permits that activation
- **THEN** the run continues at its pending review step with the same id
- **AND** it uses the prior thread when a valid entry exists and the provider accepts it, otherwise a fresh thread

#### Scenario: Published round is not resumed

- **WHEN** an interrupted run's unit record names it as the publisher and its step still carries that verdict
- **THEN** the candidate is not resumed and the recovery classes apply
- **AND** a PASS approves its unit, a settling non-PASS holds it without approval, and a retryable ERROR stays eligible
- **AND** a changed digest or an eligible fresh round admitted under the review restart rules starts a new round subject to policy refusal admission

#### Scenario: A policy refusal is a published outcome

- **WHEN** the authoritative record contains an explicit `CYBER_POLICY` error at the affected unit's current reviewed inputs
- **THEN** the engine treats it as a settled non-passing outcome and does not resume it as a verdict-less failure
- **AND** the unit remains due until an eligible review produces a current `PASS`

#### Scenario: A task implementation changes after a policy refusal

- **WHEN** an explicit fresh task or section review is requested after the affected implementation inputs have changed since the policy refusal
- **THEN** admission compares the newly prepared review inputs and covered tasks with the refused inputs
- **AND** a materially changed review may proceed under the existing explicit-start rules without invalidating unrelated historical approvals

#### Scenario: Host restart interrupts a confirmed round before publication

- **WHEN** run A publishes a `CYBER_POLICY` refusal, the operator confirms one fresh round B against the same reviewed inputs, and the host restarts before B publishes an authoritative outcome
- **THEN** B's single-use authorization is unavailable after restart and B is ineligible for resume, adoption, or redispatch
- **AND** recovery preserves A's authoritative refusal without synthesizing a verdict for B or retaining an eligible pending explicit retry
- **AND** the first eligible event, subsequent turn closes, automatic triggers, and ordinary explicit starts produce zero additional reviewer activations against those unchanged inputs regardless of `reviewAutostart`
- **AND** the unit remains due and unapproved with the existing policy recovery guidance
- **AND** only an eligible reviewed-input change or a new host-confirmed authorization can admit another round

#### Scenario: Confirmed round published before host restart

- **WHEN** run B publishes an authoritative outcome replacing run A's policy refusal before the host restarts, including when B's run file has not yet been updated
- **THEN** recovery reconciles B's published outcome under the existing record and settlement rules
- **AND** recovery neither restores the superseded refusal from A nor replays B's authorization

### Requirement: Unconsumed explicit review retry

An interrupted run with an unconsumed explicit review request that is eligible under the existing
review restart rules SHALL be resumed for its unit even when an older settled record occupies the
unit path; an unchanged request against a matching `FINDINGS` or terminal `ERROR` is not eligible
without the required owner authorization. The automatic close and trigger SHALL consult the
eligible request before suppressing the unit on the older verdict. A resume SHALL preserve that
eligible unconsumed request when it rebinds coverage. A close with only the older verdict starts
nothing.

A current `CYBER_POLICY` refusal SHALL take precedence over an unconsumed explicit request
against unchanged reviewed inputs. Without a valid host-confirmed authorization for that
activation, the request MUST NOT remain eligible, be preserved as pending during recovery or
coverage rebinding, or cause a reviewer activation. A host restart MUST NOT reconstruct the
authorization from an interrupted run or its explicit request markers.

#### Scenario: Explicit retry is resumed once

- **WHEN** an older settled record occupies the unit path and an interrupted run with an unconsumed explicit review request eligible under the existing review restart rules matches the unit
- **THEN** the first close resumes that run exactly once and starts no second run

#### Scenario: Automatic resume preserves the explicit request

- **WHEN** the existing review restart rules authorize resuming an interrupted unconsumed explicit round against an older `FINDINGS` or terminal `ERROR` other than a current `CYBER_POLICY` refusal and rebind its coverage without an explicit flag in the start selection
- **THEN** the provider activates once for that run and the following close does not repeat it
- **AND** unchanged `FINDINGS` or invalid output without required owner authorization remains refused with zero activations

#### Scenario: A policy refusal prevents recovery of an explicit request

- **WHEN** an interrupted run carries an unconsumed explicit request and the authoritative record contains a current `CYBER_POLICY` refusal for the unchanged reviewed inputs without a valid host-confirmed authorization
- **THEN** recovery excludes the request from resumable and pending explicit work
- **AND** coverage rebinding, automatic close, and trigger evaluation preserve the existing refusal with zero provider activations
- **AND** repeated recovery cannot restore the excluded request as an eligible retry

### Requirement: Matching PASS settles explicit retry

An unconsumed explicit retry SHALL settle from a matching PASS at the unit's digest and coverage
without activating a reviewer. An older `FINDINGS` or terminal `ERROR` SHALL resume an explicit
retry with one activation only when the existing review restart rules make it eligible through
changed reviewed inputs or coverage, or direct owner authorization for one exceptional unchanged
round; otherwise it suppresses the retry without activating a reviewer. Policy refusal admission
applies to every activation. A current `CYBER_POLICY` refusal against unchanged reviewed inputs
MUST NOT activate an explicit retry without a valid host-confirmed authorization bound to that
activation.

#### Scenario: Matching pass uses no reviewer

- **WHEN** an unconsumed explicit retry finds a matching PASS at the unit's digest and coverage
- **THEN** the unit settles from that PASS with zero provider activations

#### Scenario: Non-pass retry activates once

- **WHEN** the existing review restart rules make an unconsumed explicit retry eligible against an older `FINDINGS` or terminal `ERROR` other than a current `CYBER_POLICY` refusal through changed reviewed inputs or coverage, or direct owner authorization for one exceptional unchanged round
- **THEN** the resumed run activates the provider once and publishes its verdict
- **AND** without that eligibility no reviewer starts

#### Scenario: Older verdict alone starts nothing

- **WHEN** only the older settled verdict exists for the unit
- **THEN** the close starts no reviewer and the unit waits for changed reviewed inputs or coverage, an owner-authorized exceptional unchanged round, or an eligible fresh round under the review restart rules, subject to policy refusal admission

#### Scenario: Current policy refusal prevents explicit retry activation

- **WHEN** an unconsumed explicit retry encounters a current `CYBER_POLICY` refusal against unchanged reviewed inputs and lacks a valid authorization for that activation
- **THEN** the engine preserves the refusal and the unit remains due and unapproved
- **AND** the retry produces zero provider activations and leaves no eligible pending explicit request
- **AND** an expired, consumed, or previously recorded operator confirmation cannot satisfy the admission requirement

### Requirement: Settled verdict surfacing

A current `FINDINGS` SHALL place the unit in `needs_repair` without approval and allow a repair
handoff close; initial and repeated `FINDINGS` messages MUST name the verdict, digest, record,
and finding counts and direct the lead to repair reproduced P0s and blocking conformance gaps and
retain only non-blocking P1 observations for local deferral, without offering an ordinary fresh
round as an alternative to repair. A terminal `ERROR` SHALL remain visible with its failure class
and bounded diagnostic without starting an ordinary unchanged round; a current `CYBER_POLICY`
refusal SHALL present its specific recovery conditions in place of an unconditional fresh-round
instruction. Refusals MUST name the verdict, digest, record, and applicable recovery action. The
per-turn delivery bound MAY end the turn with the unit still due. A pending review step without a
live executor MUST NOT justify a waiting close.

#### Scenario: FINDINGS surfaces with the next action

- **WHEN** the close evaluates a unit settled on `FINDINGS` at its current digest
- **THEN** the unit is `needs_repair` and unapproved, the close may end as a repair handoff, and the text names the verdict, digest, record, and finding counts
- **AND** the guidance directs the lead to repair reproduced P0s and blocking conformance gaps, retain and defer only non-blocking P1 observations, and re-review after the reviewed inputs change
- **AND** it does not offer an ordinary fresh start as an alternative to repair

#### Scenario: ERROR surfaces with its failure class

- **WHEN** the close evaluates a unit settled on a terminal `ERROR` other than `CYBER_POLICY` at its current digest
- **THEN** the unit is `review_error` and unapproved, and the text names the failure class, digest, and record without starting an ordinary unchanged round or offering one as a routine remedy

#### Scenario: Policy refusal surfaces with its recovery conditions

- **WHEN** the close evaluates a unit settled on a current `CYBER_POLICY` error
- **THEN** the close stays unapproved and the text names the verdict, `permission` failure class, policy code, digest, and record
- **AND** it explains the applicable recovery conditions without directing the agent to repeat the unchanged review

#### Scenario: A blocked run is not live coverage

- **WHEN** a review run's review step is pending and no executor holds it and it waits on no live covering review
- **THEN** the close does not treat that run as a live review and does not become a silent waiting close because of it

#### Scenario: A foreign verdict refuses the close without a local run

- **WHEN** another session published the settled non-`PASS` verdict and this session's close owns no review run for the unit
- **THEN** the unit remains unapproved with the verdict, digest, record, and applicable repair or recovery guidance, and no reviewer starts
- **AND** a current `FINDINGS` permits the repair handoff while a current `CYBER_POLICY` refusal presents its specific recovery conditions

#### Scenario: A settled verdict starts no reviewer

- **WHEN** the close evaluated a unit settled at its current digest
- **THEN** no reviewer child starts for that unit until the digest or coverage changes, an owner-authorized exceptional unchanged round is confirmed, or another eligible fresh round starts under the review restart rules

#### Scenario: Initial mixed findings distinguish repair from deferral

- **WHEN** an initial review settles on `FINDINGS` containing a reproduced P0 and a scheduled non-blocking P1
- **THEN** the settlement message directs the lead to repair the P0 and retain the non-blocking P1 for deferral in the local review record
- **AND** the message does not require the non-blocking P1 to be fixed before re-review
- **AND** the run remains blocked and no approval is published

#### Scenario: A conformance gap is a repair obligation

- **WHEN** an initial or repeated `FINDINGS` includes a blocking conformance gap whose general severity is P1
- **THEN** the message directs the lead to repair that conformance gap and does not defer it as a scheduled observation

#### Scenario: Repeated mixed findings preserve the same guidance

- **WHEN** the same mixed verdict is presented through stored settlement, scheduler reconciliation, recovery, a turn-close refusal, or an integration-readiness refusal
- **THEN** each applicable repair instruction distinguishes P0 and conformance-gap repair from non-blocking P1 deferral
- **AND** existing verdict details, finding counts, class summaries, evidence references, and explicit retry selectors are preserved where applicable
- **AND** presenting the verdict changes neither its structured settlement nor its blocking effect

#### Scenario: A historical P1-only FINDINGS remains unapproved

- **WHEN** a previously recorded `FINDINGS` contains only non-blocking P1 observations with no conformance gap
- **THEN** the engine retains the recorded verdict and places the unit in `needs_repair` without approval
- **AND** the guidance does not demand non-blocking P1 repairs, does not offer an ordinary fresh start as a remedy, and never silently converts the record into a `PASS`

#### Scenario: A historical conformance gap remains blocking

- **WHEN** a previously recorded `FINDINGS` contains a blocking conformance gap whose general severity is P1
- **THEN** the gap remains a repair obligation and deferral cannot convert the record into a `PASS`

#### Scenario: The delivery bound grants no approval

- **WHEN** the per-turn refusal delivery bound is exhausted with a settled non-passing verdict
- **THEN** the turn may end while the unit remains due and completion remains unapproved

### Requirement: Review risk posture

A change MAY declare `## Risk posture` in `design.md` with its deployment and threat model,
data loss and security criteria, and P1 defect budget. Every review instruction SHALL apply it
within the approved envelope or use the conservative rubric if absent. Reviewers SHALL evaluate
these criteria through concrete application invariants, supported state transitions, and observable
outcomes. Only a reproduced blocking failure SHALL be P0. Other demonstrated in-envelope defects
SHALL be P1. A blocking conformance gap is a separate blocking condition and forces `FINDINGS`
regardless of whether its general severity is P0 or P1. The posture MUST NOT hide findings or
downgrade safety violations. Unsupported or speculative concerns MUST NOT be findings.

#### Scenario: A real in-posture failure stays P0

- **WHEN** a change declares a risk posture that includes concurrent local modification of the managed files and a reproducible probe shows the task's behavior loses one such modification
- **THEN** the review reports the failure as P0 with its evidence and fix

#### Scenario: A real out-of-posture failure is reported as P1

- **WHEN** a supported operation produces a reproducible defect outside the declared blocking risk posture without data loss, a safety violation, or another applicable blocking failure
- **THEN** the review reports the failure as P1 with its same evidence and fix, and the finding is not dropped
- **AND** that observation alone does not block the unit unless it is a blocking conformance gap

#### Scenario: Conformance gap blocks outside the P0 rubric

- **WHEN** the delivered implementation contradicts an approved requirement, scenario, proposal goal, or design decision and its general severity is P1
- **THEN** the conformance gap forces `FINDINGS` and is not deferred as a scheduled observation

#### Scenario: No posture keeps today's behavior

- **WHEN** the reviewed change has no `## Risk posture` section
- **THEN** the review applies the current conservative rubric and its verdict is unchanged by the absence of that section, except for the separate blocking conformance gap rule

#### Scenario: An implementation blocker requires a reproduction

- **WHEN** a task or integration reviewer proposes a P0
- **THEN** the reviewer supplies a reproducible test or probe within the supported envelope showing lost or corrupted persisted state, a gate or security bypass, reviewer activation contrary to a stop recorded in the same process, or a main-path crash

#### Scenario: An unsupported scenario does not expand the review

- **WHEN** a concern depends exclusively on behavior outside the approved envelope and no supported path reproduces the failure
- **THEN** the reviewer reports no P0 or P1 finding for that concern and requests no additional round

#### Scenario: A theoretical interleaving is hardening

- **WHEN** a reviewer identifies a hypothetical ordering without a concrete reproduction
- **THEN** the concern is P2 hardening and does not enter the verdict's findings or require another review round

#### Scenario: A plan contradiction has concrete evidence

- **WHEN** two approved requirements impose mutually exclusive behavior for the same supported input
- **THEN** the spec reviewer identifies both requirements and demonstrates how the contradiction prevents the approved outcome before assigning P0

#### Scenario: Workspace coordination is reviewed through application behavior

- **WHEN** a change governs which sessions may receive workspace coordination information after a workspace transition
- **THEN** the reviewer evaluates the supported initial state, workspace transition, current recipient eligibility, newly published information, and previously accepted history
- **AND** it checks each applicable delivery and context path against the same declared application invariant
- **AND** it distinguishes intentional retention of earlier messages from delivery of newly published information to an ineligible session

#### Scenario: Concrete disclosure retains its blocking severity

- **WHEN** a supported workspace transition reproducibly exposes newly published information to a session that the approved requirements exclude
- **THEN** the reviewer reports the demonstrated security violation as P0 with its evidence and required repair
- **AND** phase-specific guidance and proportional investigation do not downgrade or suppress the finding

#### Scenario: Required posture remains mandatory

- **WHEN** a change adds or changes destructive behavior, credential handling, or an external boundary
- **THEN** the existing requirement to assess the presence and adequacy of the risk posture remains in force
- **AND** the reviewer retains the required `plan-shape` finding for an absent posture
