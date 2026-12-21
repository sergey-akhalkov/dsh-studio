# Design

## Context

Three consecutive independent specification reviews of a workspace coordination
change ended with an explicit Codex cybersecurity policy refusal. Each review
started successfully, performed several inspection operations, and failed before
producing an acceptable verdict.

The Codex app-server supplied `cyberPolicy`. The maintained adapter converted
that value into the shared `access-policy` category and emitted `UNKNOWN` as the
failure code. DSH intentionally projects a failed local child through
`endingDiagnostic()` using its failure code and optional HTTP status while
omitting the original message. Consequently, Workflows received
`Subagent failure (code: UNKNOWN)` and could not recover the provider's
classification.

The queue already treats an unknown result as non-transient. The repeated
activations originated from separate explicit `workflows start` requests
following the generic recovery instruction. Each request received its own
attempt budget. Changing `maxAttempts` would leave this behavior intact.

The incident also exposed an opportunity to improve review preparation.
The bundled instructions and shared rubric repeat general investigation and
severity guidance across review phases. The failed specification reviews
included exploratory execution and substantial investigation output.

The evidence establishes the provider refusal and the loss of its classification.
It does not establish a causal relationship between the refusal and a particular
instruction, change artifact, security term, command, or amount of context.

The existing architecture already provides native child execution, durable
review records, scope-specific digests, reviewer thread continuity, bounded
retry scheduling, and host-mediated user questions. This change builds on
those mechanisms.

## Goals / Non-Goals

### Goals

- Preserve an explicit cybersecurity policy refusal from the Codex app-server
  through the native DSH child and the authoritative Workflows review record.
- Distinguish a confirmed policy refusal from authentication, sandbox,
  capacity, transport, configuration, and unclassified failures.
- Prevent repeated automatic and model-initiated activation against unchanged
  refused inputs, including after recovery or a reviewer configuration change.
- Provide a deliberate, host-confirmed recovery path after an external issue
  has been resolved without changing the reviewed inputs.
- Make review objectives, evidence selection, and investigation proportional
  to the engineering question and review phase.
- Preserve the complete review scope, independence, evidence requirements,
  security guarantees, digest binding, and reviewer thread continuity.
- Give authors and operators actionable guidance for preparing ordinary
  engineering changes and investigating suspected false positives.

### Non-Goals

- Predicting, reproducing, or modifying the provider's policy classifier.
- Guaranteeing that an external provider will accept every legitimate review.
- Concealing review objectives, substituting terminology to influence policy
  classification, suppressing findings, or weakening security requirements.
- Automatically redirecting refused work to another provider, model, account,
  version, or execution route.
- Changing the shipped reviewer model, reasoning effort, fallback configuration,
  queue limits, or review ownership settings.
- Introducing a second review engine, a new approval mechanism, or a separate
  policy refusal database.
- Changing DSH core, the Codex CLI, the supported DSH range, or the native
  review execution surface.
- Modifying historical review records or automatically resubmitting previous
  failures.

## Decisions

### 1. Preserve the explicit provider classification at the adapter boundary

The Codex adapter will retain the existing `access-policy` category and add
a narrow structured failure fact identifying an explicit `cyberPolicy` result.

`failureInfo()` will distinguish `cyberPolicy` from
`misalignmentPolicyViolation`, `unauthorized`, and `sandboxError`.
The terminal turn handler will propagate the new fact through
`recordFailure()`, `collectFailure()`, and the failure facts consumed by the
adapter's final error handling.

The terminal failure code selection will produce the following outcomes.

| Provider evidence | DSH failure code |
| --- | --- |
| Explicit `cyberPolicy` | `CYBER_POLICY` |
| Existing invalid credential evidence | `INVALID_CREDENTIAL` |
| Other failures | Existing applicable code or `UNKNOWN` |

Only the structured provider classification may establish `CYBER_POLICY`.
Free-form messages, reviewed content, and the shared `access-policy` category
do not establish it.

The adapter will include the specific refusal in its bounded diagnostic.
The native finish chunk will carry `CYBER_POLICY` through the existing string
`failure.code` field.

The implementation will inspect every `adapterErrorFinish()` call site.
Startup, configuration, protocol, and unrelated teardown failures retain
their existing handling. A secondary disposal failure must not erase an
already established policy refusal. Cancellation remains authoritative.

A failed turn may retain its observed progress and usage. Its partial answer
cannot become a successful completion.

The maintained fork will follow the patch and rebase procedure in
`packages/plugin-codex-subagent/README.md`, including the corresponding
failure fact declarations and maintenance documentation.

**Rationale.** DSH already transports a stable machine-readable failure code
through its native diagnostic projection. Preserving that code avoids changes
to DSH core and keeps potentially sensitive provider response bodies private.

**Alternatives considered**

- Matching the original provider message in Workflows cannot recover a message
  that DSH intentionally omits.
- Mapping every `access-policy` failure to `CYBER_POLICY` would misclassify
  credential, sandbox, and other policy failures.
- Changing the adapter's default failure code would affect unrelated failures.
- Reading private Codex rollout logs during review settlement would introduce
  an unnecessary dependency on machine-local session storage and expose
  sensitive content.

### 2. Carry trusted failure evidence through both native reviewer paths

Workflows has two native review execution paths in
`packages/plugin-workflows/src/host/subagent-adapter.ts`.

| Path | Existing settlement source | Primary failure evidence |
| --- | --- | --- |
| New local reviewer child | `activation.result` | Committed `turn/end` for the turn consuming `activation.messageId` in `activation.childId` |
| Continued local reviewer child | Accepted `sendMessage()` and `subagent/end` | Committed `turn/end` for the turn consuming the accepted message in the target child |

The supported DSH `0.2.2-rc.2` contract declares an optional
`SubagentResult.diagnostic`. Its local `captureLocalResult()` implementation
returns `output`, `stopReason`, and optionally `structured`, without a
diagnostic. `SubagentRunEndInfo` also omits the structured failure detail.

Use the same trusted terminal evidence strategy for both local reviewer
paths. Preserve their existing settlement mechanisms.

**Observation and correlation**

Register request-scoped observation before invoking `startActivation()`
or `sendMessage()`. Use the existing host event infrastructure with the
scope visibility required to observe the child Agent and its Session.

Correlate the following facts.

1. For a new local child, bind the request to the `childId` and accepted
   `messageId` returned by `startActivation()`. Retain the identity of
   that activation through its existing result promise.
2. For a continuation, bind the request to the target child and the
   accepted message id returned by `sendMessage()`.
3. Observe `agent/inbox/claimed` to associate the accepted message id
   with its consuming turn in that child.
4. Observe committed `session/event` events and match `turn/end` by
   child Session and consuming turn number.
5. Associate the evidence with the applicable activation lifecycle.
   Use the native `subagent/start` and `subagent/end` run identities
   where available to distinguish separate activations of a durable
   child. The activation receipt itself does not require a `runId`.
6. Accept terminal failure evidence only for the admitted review request
   and its corresponding failed execution.

Both paths must handle events committed before their asynchronous
admission resolves. Retain the bounded candidate correlation facts
needed to match those events after the accepted identities become
available. Discard candidates that do not belong to that request.

Ignore unrelated children, other activation epochs, earlier manual
follow-ups, unrelated turns, rejected admissions, and cancelled requests.
A child id, timestamp, or most recent failure alone cannot establish
ownership of a review failure.

**Failure evidence precedence**

For a matching committed `turn/end` with `reason.kind === 'error'`,
inspect its structured `reason.error.code`. An explicit `CYBER_POLICY`
code establishes the policy refusal even when the local activation
result contains no diagnostic.

Project that confirmed code into the bounded native failure diagnostic
consumed by the review runner. Preserve an applicable trusted HTTP
status when available. Return the diagnostic through the existing
runner error field before `review.ts` evaluates an incomplete child.

When matching structured failure evidence is unavailable, preserve
the existing trusted `result.diagnostic` propagation if the runtime
supplies that field for the failed activation. A result diagnostic
cannot override a confirmed matching structured policy refusal.

When neither source establishes a policy refusal, preserve the
applicable existing failure classification. In particular, an ordinary
provider stop without a diagnostic or matching structured failure
evidence retains its existing `provider-not-started` handling.

The observer retains only correlation identifiers and bounded terminal
failure facts. It retains no prompt, assistant output, command output,
or private session history.

Remove evidence observers and discard pending correlation state on
settlement, admission rejection, cancellation, and teardown. Preserve
existing activation ownership, interruption, thread preservation,
notice delivery, and teardown behavior. External provider execution
retains its existing result-based handling.

**Rationale.** The supported minimum DSH version exposes structured
failure evidence through committed child turn events even when local
result capture omits the diagnostic. Observing both execution paths
preserves the provider classification across initial activation and
subsequent review rounds. It also prevents a confirmed refusal from
entering the ordinary diagnostic-free transient retry path.

**Alternatives considered**

- Relying exclusively on `activation.result.diagnostic` loses confirmed
  refusals on DSH `0.2.2-rc.2`.
- Observing only continued children leaves the initial review vulnerable
  to unintended retry and fallback.
- Registering observers after admission resolves can miss a fast failure
  committed before the activation receipt becomes available.
- Taking the most recent error from a durable child can attribute an
  earlier failure to the current review.
- Parsing assistant text would let untrusted reviewer output influence
  admission and retry policy.
- Starting a new child for every round violates reviewer continuity.
- Changing the DSH lifecycle interface or raising the minimum supported
  version would introduce an unnecessary runtime dependency.


### 3. Reuse the permanent permission class and preserve a canonical diagnostic

Keep the existing `FailureClass` union and the published failure-class
allowlists unchanged.

A confirmed policy refusal has the following representation.

| Property | Value |
| --- | --- |
| Review verdict | `ERROR` |
| Failure class | `permission` |
| Provider failure code | `CYBER_POLICY` |
| Transient | `false` |
| Approval | None |
| Automatic retry | None |
| Reviewer fallback | None |

Use one shared policy refusal recognizer for trusted provider diagnostics
and one shared predicate for persisted review outcomes.

The provider recognizer accepts the native DSH failure-code representation,
including its optional HTTP status. It evaluates the provider diagnostic
belonging to a failed activation. It does not search arbitrary error prose,
review instructions, findings, task descriptions, or reviewer output.

`review.ts` will recognize the explicit refusal before constructing the
ordinary incomplete-review recovery message. It will construct the
`ProviderResultError` with the original bounded provider diagnostic and a
specific safe explanation.

`classifyFailure()` in `review-queue.ts` will recognize this evidence through
the provider cause before generic product-failure, capacity, or timeout
patterns. `resultFailure()` will consequently produce `permission` with
`transient: false`.

The canonical persisted `record.error` will retain an unambiguous
`CYBER_POLICY` diagnostic in an engine-generated form. The code must survive
existing diagnostic bounds and redaction. Operator-facing explanatory text
can be rendered separately from that stable representation.

The persisted refusal predicate requires all of the following.

- A valid review record for the expected identity.
- Verdict `ERROR`.
- Failure class `permission`.
- The canonical policy failure diagnostic.

A bare mention of `CYBER_POLICY` in arbitrary record content does not qualify.

When an owner-authorized exceptional unchanged round over a prior authoritative
`FINDINGS` or terminal `ERROR` record ends with a confirmed `CYBER_POLICY`
refusal, preserving that prior record takes precedence over publishing a new
terminal `ERROR` record. The failure diagnostic stays on the refusing run as
structured evidence bound to the preserved verdict and reviewed inputs: the
canonical policy error, actual reviewer identity, attempt count, prepared
verdict digest, reviewed content or scope identity when applicable, preserved
record path, record digest, content fingerprint, and exact covered task set.
Admission and recovery treat the authenticated failed run as the refusal source
only while the local record still matches that preserved path, digest,
fingerprint, and coverage, the run matches the review definition, rule, store,
change, and unit, and the current reviewed-input comparison is equivalent or
unavailable. A verified material input change permits ordinary admission;
missing or inconclusive evidence retains the restriction. A bare mention of
`CYBER_POLICY` in run text without this engine-generated canonical evidence
and binding does not qualify.

The scheduler's existing transient retry branch remains responsible for
ordinary transport retries and fallback selection. A policy refusal never
reaches `nextReviewer()` because its result is permanent. A transient
failure during host-confirmed policy recovery remains transient for
diagnostics and follows the single-activation restriction in Decision 7
before retry scheduling or fallback selection.

**Rationale.** `permission` already expresses the required queue behavior.
The specific code carries the additional information needed for permanent
round settlement and user guidance without expanding the public failure-class
contract.

**Alternatives considered**

- A new `policy-refusal` failure class would require changes across type
  unions, projections, status consumers, and compatibility checks.
- Treating every `permission` error as a terminal policy refusal would change
  recovery for unrelated access failures.
- Matching a code anywhere in a combined error message would allow unrelated
  text to influence classification.

### 4. Separate queue retry eligibility from review round eligibility

A non-transient queue result prevents further attempts within one scheduled
run. It does not currently prevent the parent agent from requesting another
review round.

Represent policy refusal as a terminal review outcome for its affected inputs.
Extend the existing terminal-error decision in `review.ts` to evaluate the
failure class together with the trusted persisted diagnostic.

An `invalid-output` error retains its existing terminal behavior. When an
owner-authorized exceptional unchanged round ends without a new verdict, the
prior authoritative `FINDINGS` or terminal `ERROR` record remains byte-for-byte
unchanged and the failure diagnostic stays on the run. This preservation
precedence applies to malformed output and to a confirmed `CYBER_POLICY`
refusal alike; mandatory publication of a new terminal `ERROR` record for
either case applies only when no prior blocking verdict is preserved. On a
preserved-verdict policy refusal, the confirmed run diagnostic described in
Decision 3 supplies the additional admission restriction and recovery evidence
while the prior record stays authoritative. Other permission failures retain
their existing handling.

Apply the same record-aware decision wherever terminal review state is
interpreted, including:

- `readSettledReviewRound()` and stored-round settlement.
- Immediate review settlement and scheduler reconciliation.
- Change intake and review-step recovery.
- Host start selection and automatic review eligibility.
- Review status, execution status, and due-unit projections.
- Turn-close and integration-readiness evaluation.

Replace direct comparisons against `invalid-output` where those comparisons
mean terminal review settlement. Keep comparisons specific to malformed
reviewer output where that distinction is intentional.

A policy refusal settles the attempt and blocks approval. It remains a due
review obligation with no live reviewer. It produces no portable approval,
synthetic finding, or successful completion evidence.

A record published immediately before a host failure retains the same meaning
when recovery reconciles the publishing run.

**Rationale.** Accounting for both levels of retry closes the observed loop
without changing transport retry budgets or turning a provider failure into
a review finding.

**Alternatives considered**

- Lowering `maxAttempts` would leave separate explicit starts unaffected.
- Adding only a warning to the prompt would rely on the model following the
  warning and would leave automatic recovery paths unchanged.
- Treating policy refusal as `invalid-output` would report an incorrect
  diagnosis and retain the ordinary fresh-round remedy.

### 5. Bind refusal admission to the actual reviewed inputs

Use the existing authoritative review record and scope-specific digest
calculations. No additional persistent refusal store is required.

The admission decision identifies the workspace, review rule and store,
change, review phase, and task or section unit. It then determines whether
the refused reviewed inputs still apply.

| Review scope | Refusal matching inputs |
| --- | --- |
| Whole specification | Current normalized change-artifact digest |
| Task | Task identity and current reviewed implementation and artifact content |
| Section | Section identity, exact covered checked-task set, and current reviewed implementation and artifact content |
| Integration | Current prepared integration digest and applicable conflict-resolution identity |

Use an existing valid `scopeDigest` when the review has a scoped input
binding. Preserve the existing scoped tree calculation and exact coverage
comparison.

For specification review, checkbox-only changes and unrelated worktree
writes retain their existing normalization and cannot clear the refusal.

**Unscoped task and section reviews**

Preserve the existing verdict digest calculations for both snapshot and
live-fallback execution. A live-fallback verdict may bind
`worktreeDigest()`, which incorporates Git status, revision information,
and changes to portable approval files. A difference in that digest alone
cannot establish that reviewed inputs changed.

For policy refusal admission, use a content identity with the same input
selection and normalization as a snapshot review.

1. For a snapshot attempt, reuse the prepared snapshot tree and frozen
   change-artifact digest.
2. For a live-fallback attempt, obtain the reviewed content tree through
   `reviewInputTree()` and the normalized change-artifact digest through
   `specDigest()` or the equivalent already prepared artifact digest.
3. Apply `preparedReviewDigest()` with that content tree, normalized
   artifact digest, and applicable section coverage. Retain the existing
   task identity and section membership checks.
4. Capture this identity from the inputs prepared for the attempt.
   Preserve existing live mutation guards and publication checks.
   Never reconstruct the refused attempt's baseline from a later
   worktree state.
5. Persist the resulting identity as an optional `refusalInputDigest`
   on the authoritative local `CYBER_POLICY` record for an unscoped
   task or section review. A snapshot attempt can reuse its existing
   equivalent prepared digest.

`reviewInputTree()` supplies the Git-visible implementation content
outside the change directory, with the existing snapshot exclusions.
The change artifacts are incorporated separately through `specDigest()`,
which excludes the change-root `reviews/` approval directory, normalizes
task checkbox state and line endings, and binds the effective
`skip_specs` declaration.

The combined identity preserves actual implementation and artifact
changes while excluding portable approval publication and other
established non-input state.

The additional refusal identity is local admission evidence. Preserve
the original `record.digest`, `scopeDigest`, reviewed revision, tree
evidence, reviewer prompt digest, and portable approval format. Do not
change `worktreeDigest()` or the existing verdict acceptance contract.

**Current-input comparison**

Before admitting another review, recompute the applicable reviewed-input
identity using the same scope, input selection, normalization, and coverage
as the refused attempt. Apply the same comparison at the scheduler's
final activation boundary using its prepared inputs.

For an unscoped task or section refusal, compare the current content
identity with the stored `refusalInputDigest`. A transition between
snapshot and live-fallback execution cannot establish a material input
change by itself.

Reuse `currentReviewUnitDigests()` and existing verdict digest comparisons
where their evidence establishes equivalence. Failure to reproduce the
original live-fallback verdict digest is insufficient evidence of changed
reviewed content.

Distinguish three comparison outcomes.

- Equivalent reviewed inputs retain the refusal.
- A verified material change to the reviewed inputs permits ordinary
  eligibility evaluation for a new round.
- Unavailable or inconclusive comparison retains the refusal and reports
  the unavailable evidence.

If a confirmed refusal lacks a usable comparison baseline, or the engine
cannot obtain the required current tree, artifacts, scope, or coverage,
retain the restriction unless existing trusted evidence establishes the
applicable comparison. Never treat missing digest candidates or a failed
read as proof of input change.

For a confirmed refusal riding on a preserved blocking verdict, the reviewed
content identity captured from the refusing run and the preserved record's
scope and digest fields define the comparison baseline. The preserved record
fingerprint, path, digest, and coverage bind that run evidence to the verdict
it accompanied; an unavailable binding or inconclusive comparison retains the
restriction.

For task and section review, the historical treatment of successful
approvals remains unchanged. A materially changed implementation can
become eligible without invalidating a historical `PASS` for another
task.

For integration review, preserve conflict identity checks. Clean integration
coverage that applies to an existing `PASS` cannot turn a refusal into
approval.

Reviewer id, provider, model, reasoning effort, owning Session, thread id,
timestamps, and run id are excluded from the input-change decision. These
values remain relevant to execution and provenance.

The restriction applies only to the affected review unit. Independent units
continue through the existing parallel admission rules.

**Rationale.** Portable approval publication changes the Git worktree
without changing the reviewed implementation or normalized change
artifacts. The snapshot content tree and artifact normalization already
define the reviewed input set. Reusing them for refusal admission allows
the engine to recognize unchanged inputs across execution modes while
preserving existing verdict and approval contracts.

**Alternatives considered**

- Comparing only the live-fallback verdict digest would allow publication
  of another task's approval to clear the refusal.
- Changing `worktreeDigest()` globally would alter unrelated worktree
  evidence and existing verdict semantics.
- Recomputing both sides of the comparison after refusal publication
  would lose the original reviewed-input baseline.
- Treating an unavailable comparison as an input change would permit
  automatic redispatch without evidence of remediation.
- A cooldown permits the same refused request after an arbitrary delay.
- A session-local counter disappears after recovery and fails across sessions.
- A restriction keyed by reviewer configuration can be cleared by a routing
  change without addressing the reviewed work.
- A workspace-wide restriction would unnecessarily block independent changes.


### 6. Enforce the admission decision before explicit-start shortcuts

Introduce one shared policy admission decision at the existing review start
boundary. All activation paths will use it when the selected review unit and
its authoritative record are known.

| Entry point | Matching refusal behavior |
| --- | --- |
| Model `workflows start` | Return the existing refusal and recovery conditions |
| Batch `start` with `all: true` | Report the affected unit as refused and continue other units |
| Automatic trigger or watcher | Preserve the due unit without dispatch |
| Turn close | Apply bounded refusal guidance without starting a reviewer |
| Resume or interrupted-run adoption | Reconcile existing refusal evidence before activation |
| Explicit operator recovery | Require fresh host confirmation and revalidation |
| Status or projection | Report the refusal without executing any action |

Check the refusal before the existing explicit-start bypass in
`settledAtCurrentDigest()`, before creating a fresh review run or registering
an explicit review retry, and before advancing a stored round through
`explicitReview` or `explicitReviewConsumed`.

A workflow that has legitimate earlier non-review steps may still execute
those steps. The restriction applies when it reaches the affected review
executor.

Recheck the authoritative record at the scheduler's final activation boundary
in `storedVerdictFor()` using the prepared inputs. This protects the interval
between initial selection, snapshot preparation, and reviewer dispatch.

A matching policy refusal takes precedence over every unconsumed explicit
request against unchanged reviewed inputs unless the pending activation
has a valid host-confirmed authorization bound to that admission.

Evaluate this restriction before deciding whether an interrupted review
is resumable, eligible for load-time adoption, or eligible for a fresh
replacement round. Apply it before preserving an explicit request during
coverage rebinding and before the ordinary explicit-request exception
to stored verdict settlement.

An explicit request rejected for this reason creates no pending work.
When recovery encounters an existing unconsumed request without a valid
authorization, retire its dispatch eligibility through the existing
explicit-request consumption mechanism. Do not preserve or reconstruct
that request during subsequent recovery, coverage rebinding, or turn-close
evaluation.

The interrupted run may retain its historical execution information.
It cannot provide live review coverage, authorize another activation,
or replace the authoritative refusal. Recovery must not synthesize a
verdict for an interrupted round that published no outcome.

Ordinary interrupted reviews and eligible explicit retries against
`FINDINGS` or other terminal errors retain their existing recovery rules.
A matching `PASS` continues to settle without another reviewer.

Reuse the existing admission serialization, live-review deduplication,
publication checks, and cancellation binding. A refusal discovered after
preparation releases any disposable snapshot through the normal cleanup
path and preserves the existing record.

A matching `PASS` continues to settle without another reviewer. Existing
`FINDINGS`, ordinary terminal `ERROR`, and retryable transport behavior
remain unchanged outside the host-confirmed policy recovery exception
defined in Decision 7.

**Rationale.** A check limited to the model tool would leave scheduler,
recovery, batch, and automatic entry points capable of repeating the same
request. The early check avoids unnecessary work and the final check protects
against stale decisions.

**Alternatives considered**

- A scheduler-only check would still create misleading fresh runs and
  repeated pending requests.
- A tool-only check would give different results depending on the caller.
- Persisting another explicit-retry flag without rechecking the authoritative
  record would allow stale authorization to survive a changed outcome.

### 7. Use a user-only command and host-confirmed one-round recovery

Add the user-only command:

`/workflows retry-policy <runId>`

The command identifies the original refused review through its publishing
run and authoritative record. It uses the existing `/workflows` command
registration in `commands.ts` and `host/index.ts`. It introduces no new
client interface, model tool action, or configuration setting.

An ordinary model `workflows start` request never invokes this confirmation.
Batch starts, watcher events, automatic recovery, and status reads never
invoke it either.

The command will:

1. Validate the run id and resolve the affected review in the invoking
   workspace using the existing authenticated run and review record readers.
2. Verify that the authoritative record still identifies the selected review
   unit, its reviewed inputs, and the applicable reviewer configuration, and
   that either the record itself is the canonical refusal or the record is the
   preserved blocking verdict linked by path, digest, fingerprint, and coverage
   to the authenticated refusing run's confirmed policy diagnostic.
3. Reject an absent, superseded, unrelated, invalid, or already approved
   record, a run that is not the current confirmed refusal source, or a
   preserved-verdict binding mismatch without dispatching a reviewer.
4. Ask through the existing host `userQuestions` service whether the
   underlying issue has been addressed and the operator authorizes one new
   review of the unchanged inputs.
5. Include the affected change, unit, reviewer, and digest in the bounded
   confirmation question.
6. Accept only an explicit affirmative `yes` response with no timeout.
   A missing service, rejection, cancellation, timeout, or question failure
   leaves the refusal intact.
7. Re-read the authoritative record and recompute the reviewed-input
   identity after confirmation, following the evidence revalidation pattern
   used by `adoptChange()`.
8. Under the existing admission serialization, verify that the refusal,
   selected inputs, reviewer fingerprint, and originating host context are
   still current. Reject a stale confirmation.
9. Admit one fresh round through the normal review start path with
   authorization for exactly one reviewer activation attempt.

The admitted round is a host-confirmed policy recovery round, not an
exceptional owner-authorized override; it does not inherit an expired grant
from the refusing run.

The confirmation is a host-owned, single-use authorization bound to the
specific refused record, reviewed-input identity, current reviewer
configuration, originating host lifetime, and new admission.

Keep the authorization in the active host's execution context only.
A persisted run id, explicit request marker, prior affirmative answer,
or interrupted review step cannot establish that authorization.

Carry the authorization through initial admission and the final scheduler
check for that round only. Consume it immediately before dispatching the
reviewer activation attempt. A provider rejection, diagnostic-free stop,
timeout, or other transient failure cannot restore the authorization.
Discard any unused authorization on cancellation, supersession, host
disposal, or failed admission. A host restart invalidates any remaining
authorization, including one whose reviewer had not yet activated.

Retain the association between the active recovery attempt and the
refused record in the host's execution context after consumption. This
association identifies the applicable settlement rules and cannot
authorize another activation.

The authoritative refusal remains effective while an authorized round
has not published a replacement outcome. Admission of the authorized
round does not remove or invalidate the refusal record.

**Transient failure during confirmed recovery**

Suppose run A published a `CYBER_POLICY` refusal at digest D and the
operator confirmed run B against the same reviewed inputs. If B fails
transiently while A remains current, the refusal takes precedence over
the ordinary transport retry and fallback rules in Decisions 3 and 6.

Apply this restriction at both retry decisions.

- In `review-queue.ts`, a transient rejection of B's dispatch must leave
  the retry path before scheduling another start or backoff timer.
- In `review-scheduler.ts`, a transient attempt result must leave the
  retry path before calling `nextReviewer()`, changing the reviewer
  assignment, or calling `scheduleRetry()`.

Preserve B's actual failure class and transient flag in its run
diagnostics. For example, an accepted `codex` reviewer that stops without
a diagnostic remains `provider-not-started` with `transient: true`.
The remaining `maxAttempts` budget grants no additional activation.

Settle B once as unsuccessful through the existing queue lifecycle.
Preserve ownership checks, cancellation, thread evidence, teardown,
snapshot cleanup, and protection against late results. Do not send this
transient outcome through ordinary replacement verdict publication.
B produces no authoritative review record, approval, or eligible pending
explicit retry.

A's refusal remains authoritative with its original publishing run
identity, digest, reviewer evidence, attempt count, failure class, and
policy diagnostic. Preserve the existing authoritative record in place.
If an eligible newer outcome has already superseded A, reconciliation
uses that outcome and must never restore A over it.

A new activation against the unchanged refused inputs requires a new
host-confirmed authorization against the current refusal. An eligible
reviewed-input change follows ordinary admission. Neither path renews
B's consumed authorization.

**Rationale.** The transient classification describes the provider
failure. The operator confirmation determines whether another activation
is permitted. Keeping those decisions separate preserves accurate
diagnostics and prevents an available transport budget from silently
expanding the operator's authorization.

**Alternative considered.** Allowing ordinary retries within B would
permit additional reviewer activations and automatic selection of
`flash` while A remains authoritative. Checking admission only when the
next attempt starts would already allow fallback selection and retry
scheduling. Enforce the restriction before either decision.

Consider the following recovery sequence.

1. Run A publishes a terminal `CYBER_POLICY` refusal at digest D.
2. The operator confirms one fresh round B at digest D through
   `/workflows retry-policy <runId>` using A's publishing run id.
3. The host restarts after B is admitted and before B publishes an
   authoritative outcome.
4. Recovery reads the authoritative record and establishes that A's
   refusal still covers the current reviewed inputs.
5. B's authorization is unavailable in the new host lifetime. Recovery
   excludes B from resume and adoption, retires any pending explicit
   retry eligibility, and starts no replacement round.
6. Subsequent close, trigger, resume, adoption, and ordinary explicit
   start evaluation produce zero additional reviewer activations for
   those unchanged refused inputs, including with `reviewAutostart`
   enabled.

The unit remains due and unapproved. A subsequent eligible reviewed-input
change or a new operator confirmation can authorize another fresh round
under the normal admission rules. Neither action revives B's expired
authorization.

If B published its authoritative outcome before the restart, recovery
uses that outcome even when the run file was not updated. The existing
record-before-run-file reconciliation rules determine the resulting
state. Recovery does not restore A's superseded refusal or replay B.

An operator-authorized round does not waive normal approval, snapshot,
reviewer continuity, cancellation, or evidence checks. It does not authorize
a provider substitution. A further policy refusal restores the same
restriction immediately.

While an authorized round is live, duplicate requests follow the existing
live-review handling. A second confirmation cannot authorize another
concurrent activation for the same unit.

If a refused publishing run is unavailable or cannot be authenticated, the
command reports that it cannot safely authorize the requested round. A
legitimate reviewed-input change remains subject to ordinary admission.

**Rationale.** External resolution can leave the reviewed artifacts unchanged.
A host-confirmed action permits deliberate recovery while keeping ordinary
agent requests incapable of supplying their own authorization.

An explicit user command also avoids repeatedly interrupting the operator
with confirmation prompts generated by a model retry loop.

**Alternatives considered**

- Requiring an artifact edit for every recovery would encourage meaningless
  changes and would mishandle issues resolved externally.
- Allowing a model-supplied override flag would defeat the admission guard.
- Reusing `/workflows resume` would conflate a published terminal outcome
  with an interrupted verdict-less run.
- A persistent approval receipt would add a reusable authorization and
  unnecessary lifecycle management.
- A new review panel control would duplicate an existing host interaction
  mechanism.

### 8. Give each review phase a concrete evidence strategy

Revise the three bundled review assets and the shared rubric in
`renderReviewPrompt()` together.

The review instructions will make each investigation answer a specific
engineering question grounded in the approved change.

| Phase | Primary evidence | Additional verification |
| --- | --- | --- |
| Whole specification | Proposal, design, delta specs, tasks, finding records, and relevant source contracts | Bounded read-only checks for unresolved feasibility questions |
| Task or section | Covered tasks, implementation, accepted requirements, and existing tests | Isolated deterministic reproduction of a specific supported failure |
| Integration | Combined behavior, component contracts, integration evidence, and applicable conflict resolution | Focused verification of interactions and combined failure paths |

#### Whole-spec review

The reviewer will examine whether the plan is internally consistent,
implementable, complete, and testable.

A specification contradiction can be established by identifying the
incompatible requirements, the same supported input to which they apply,
and the resulting failure to deliver the approved outcome.

The instructions will distinguish a planned behavior from an existing
implementation defect. A proposed implementation does not need to exist
for its specification to pass.

An executable check remains available when a specific feasibility question
cannot be established by inspection. The reviewer will identify the question
and use the smallest applicable read-only check.

#### Task and section review

The reviewer will verify implemented behavior against the approved tasks
and established application contracts.

Existing tests and isolated fixtures are the preferred starting point.
A bounded additional reproduction is appropriate when those tests leave
a concrete supported failure unresolved.

Every implementation P0 still requires the existing level of reproducible
evidence. The absence of a convenient fixture cannot justify suppressing
a demonstrated failure or claiming that an unperformed check passed.

#### Integration review

The reviewer will examine the behavior resulting from combining the
affected components, including shared state, lifecycle transitions, and
required conflict-resolution evidence.

Full and focused integration review retain their existing eligibility,
comparison bounds, prior-finding requirements, and fallback rules.

#### Shared guidance

The common rendered rubric will own the severity thresholds, repair budget,
repair order, safety constraints, and common verdict semantics.

The phase assets will own phase-specific evidence selection, required
coverage, and applicable examples. Existing output schema instructions
remain authoritative and consistent across the rendered prompt.

Remove redundant restatements where the shared rubric already supplies
the same obligation. Avoid duplicating large command outputs or equivalent
investigations once sufficient evidence exists.

Preserve without semantic changes:

- The review unit key and prepared digest.
- The snapshot or live-worktree description.
- `input.extra` and required contextual instructions.
- Section coverage and task descriptions.
- Every required change artifact and finding record.
- Complete applicable prior-finding inventories and confirmations.
- Existing diff bounds and unavailable-comparison behavior.
- Managed merge conflict evidence.
- The single fenced JSON verdict contract.
- Reviewer thread identity and existing durable conversation history.

No runtime keyword substitution, content filter, transcript deletion,
automatic thread reset, or arbitrary investigation limit is introduced.

**Rationale.** Phase-specific evidence selection improves review quality
and limits unnecessary work while making the legitimate engineering purpose
clear. It is independently useful even when the external provider's
classification does not change.

**Alternatives considered**

- A universal prohibition on executable checks would weaken implementation
  verification and some specification feasibility checks.
- Fixed token or command limits could terminate a valid review before it
  establishes required evidence.
- Removing security language or weakening the blocking rubric would reduce
  review quality and conceal relevant requirements.
- Resetting the reviewer conversation would violate unit continuity and
  lose prior review context.

### 9. Express risk posture through application invariants

Retain `## Risk posture` as the change's explicit description of its
deployment assumptions, threat model, protected state, security and
data-loss criteria, and P1 defect budget.

Encourage authors to identify the supported initial state, operation,
expected transition, observable outcome, and consequences of an incorrect
result.

For the representative workspace coordination change, the review can use
the following application-level expectations.

| Supported transition | Expected behavior |
| --- | --- |
| A manager moves to another workspace | Newly published information from the former workspace is unavailable to that manager |
| A successor becomes the current manager | Only the eligible successor receives new coordination information |
| A previously authorized session retains its history | Previously accepted messages remain readable |
| A pending delivery has not been accepted | The applicable pending state and delivery evidence remain consistent |
| A session becomes ineligible during delivery | The implementation re-evaluates eligibility before providing new information |

The reviewer checks the same invariant across all applicable delivery,
handover, follow-up, and dynamically assembled context paths.

A reproduced disclosure of newly published information to an unauthorized
session remains a blocking security failure. Previously accepted history
retained according to the approved contract remains valid behavior.

Changes affecting destructive operations, credentials, or external
boundaries retain the existing posture requirement and missing-posture
`plan-shape` finding.

**Rationale.** Explicit application behavior gives authors and reviewers a
shared basis for inspection and deterministic regression assertions.
It also distinguishes required safety checks from unsupported speculation.

**Alternatives considered**

- Removing the risk posture section would discard approved deployment and
  safety assumptions.
- Applying a generic investigation checklist without reference to the
  application's supported operations would expand review scope without
  establishing whether the actual contract holds.

### 10. Present the same recovery guidance on every workflow surface

Use a shared bounded explanation for confirmed policy refusals.

The explanation will identify the affected change, review unit, actual
reviewer, `CYBER_POLICY`, the `permission` class, the reviewed digest,
and the workspace-relative record reference.

It will communicate that:

- The provider refused the review.
- No approval was produced.
- Repeating the unchanged request is suspended.
- The operator can inspect the stated objective, authorized scope,
  application invariants, and supporting evidence.
- A revised eligible review or deliberate host-confirmed recovery after
  external resolution can start a new round.

Replace unconditional retry instructions for this outcome in immediate
failure messages, stored settlement, intake, recovery, status, review
readiness, and turn-close guidance.

The workflow status projection will carry only a validated indication
of the confirmed refusal through its existing bounded diagnostic
representation. It will preserve the `permission` failure class and
existing wire allowlists. Arbitrary persisted error strings must not
become trusted presentation fields.

The native DSH settlement notice retains its existing delivery behavior.
Workflows will not generate a second child settlement notice to compensate
for the native diagnostic format.

Ordinary `FINDINGS`, malformed reviewer output, exhausted transport errors,
and other permission failures retain their applicable existing remedies.

Update `docs/workflows.md` and `docs/codex-subagent.md` to document the
failure classification, review preparation, deliberate recovery command,
and investigation of suspected false positives through supported provider
channels.

Documentation will distinguish the observed provider decision from unknown
trigger details and explain that diagnostic reports should exclude raw
session transcripts, private source material, credentials, and tokens.

**Rationale.** Consistent guidance prevents one surface from recommending
an action another surface correctly refuses. It also makes the provider's
decision understandable without exposing its raw response.

## Risk posture

### Deployment and trust model

The supported deployment is an installed DSH setup running the shipped
Workflows plugin and native Codex adapter on a local Host. Multiple root
Sessions and concurrent independent review units may share a workspace.

The provider controls its classification decisions. The adapter may rely
on structured app-server failure facts. Workflows may rely on validated
native lifecycle evidence, its existing authoritative review records,
and host-mediated user answers within their established trust boundaries.

Reviewed files, task descriptions, assistant output, free-form provider
messages, model-supplied tool arguments, and historical transcript contents
cannot authorize a policy recovery or establish a provider refusal on
their own.

### Safety and state-loss criteria

The following reproduced failures within the supported deployment qualify
as P0 under the existing rubric.

- A policy-refused or incomplete review produces a `PASS`, portable
  approval, or successful gate evidence.
- An automatic or ordinary model-initiated request dispatches another
  reviewer against unchanged inputs covered by a current policy refusal.
- A stale, forged, cancelled, or replayed confirmation authorizes a
  review that the operator did not approve.
- A refusal is silently redirected to another provider or reviewer.
- Failure handling exposes credentials, private provider response bodies,
  or reviewed content through a newly introduced diagnostic.
- Recovery loses or overwrites authoritative review evidence and causes
  incorrect approval or unauthorized dispatch.
- Revised review guidance suppresses a demonstrated security violation,
  data-loss failure, or other existing blocking defect.
- Reviewer activation continues contrary to an applicable recorded stop.

A demonstrated non-blocking defect remains P1. Unsupported hypothetical
failures do not become findings.

### Review budget

The existing budget of one initial review and at most one repair and
re-review applies to each unit. Approval is blocked for a reproduced
in-envelope P0 or a confirmed nonconformance to approved requirements,
including a blocking conformance gap whose general severity is P1 such as a
`spec-conformance` finding or a conformance ledger `gap` row. The additional
repair budget applies only to non-blocking P1 observations and is zero.

The policy admission restriction is an outcome-specific safety rule.
It does not impose a numerical cap on otherwise eligible engine review
rounds. Only a current `PASS` satisfies the review obligation.

## Risks / Trade-offs

- [The provider continues to refuse a legitimate review] → Preserve the
  explicit diagnostic, document supported investigation and recovery, and
  evaluate acceptance through deterministic local behavior without requiring
  a particular external classification outcome.

- [An unrelated failure is classified as a cybersecurity refusal] → Require
  explicit structured provider evidence, recognize only the trusted native
  diagnostic form, and cover negative classifications with regression tests.

- [A continued child reports an earlier turn's failure] → Correlate the
  accepted message, consuming turn, target child, and applicable activation.
  Discard unrelated events and clean up observers on every exit path.

- [A supported runtime omits the local activation result diagnostic] →
  Observe committed child turn endings for initial and continued local
  reviewers before submitting their requests. Correlate the accepted
  message, consuming turn, child, and activation. Exercise the
  `0.2.2-rc.2` result shape directly and preserve ordinary failure
  handling when neither trusted source supplies policy evidence.

- [Publication of another task's approval clears an unchanged live-fallback
  refusal] → Capture the refused attempt's reviewed content identity using
  the snapshot input selection and normalized change artifacts. Compare
  that identity independently of the original live-fallback verdict
  digest. Preserve the refusal when equivalence cannot be established.

- [A legitimate repair remains blocked by historical task settlement] →
  Compare current implementation inputs during explicit policy recovery
  without changing historical task approval semantics.

- [Two sessions race to restart the same refused unit] → Revalidate under
  existing admission serialization and repeat the check before activation.
  Preserve live-run deduplication and authoritative publication ordering.

- [A confirmation becomes stale while the operator is answering] → Re-read
  the record, reviewed inputs, reviewer fingerprint, and live coverage after
  the answer. Reject changed evidence and consume authorization once.

- [A transient recovery failure consumes additional attempts or silently
  selects a fallback reviewer] → Consume the authorization before the
  first dispatch and enforce its single-activation boundary in both the
  queue's failed-start path and the scheduler's completed-attempt path.
  Preserve the transient diagnostic on the recovery run and retain the
  authoritative refusal without publishing a replacement outcome.
  A genuine temporary outage may require another operator confirmation.

- [A host restart reactivates an interrupted operator-confirmed round
  against unchanged refused inputs] → Keep authorization bound to the
  originating host lifetime and preserve the authoritative refusal until
  a replacement outcome is published. Evaluate refusal admission before
  interrupted-run recovery, adoption, explicit retry preservation, and
  replacement dispatch. Retire unauthorized pending requests and verify
  zero additional reviewer activations after restart.

- [An operator cannot recover an unchanged review because the publishing
  run is unavailable] → Fail closed for that override and report the missing
  authenticated evidence. Preserve ordinary admission for revised inputs.

- [Additional digest checks increase start latency] → Reuse prepared
  snapshot trees, normalized artifact digests, and valid scoped bindings.
  Compute the additional content identity for unscoped live-fallback
  task and section attempts during preparation. Perform subsequent
  policy-specific comparisons only for validated refusal records.

- [Shorter instructions weaken review coverage] → Test complete rendered
  prompts, preserve mandatory evidence and severity rules, and include
  positive and negative application-level review examples.

- [The maintained Codex fork diverges from upstream] → Keep the adapter
  change limited to failure fact propagation and terminal code selection.
  Record it in the existing fork maintenance procedure and protocol tests.

## Verification Strategy

### Adapter failure propagation

Extend `packages/plugin-codex-subagent/test/codex-subagent.test.ts` and the
existing protocol fixtures with synthetic app-server responses.

Verify:

- An explicit `cyberPolicy` turn produces `CYBER_POLICY`.
- Native code-only diagnostic projection preserves the classification.
- Partial progress and usage do not produce a successful completion.
- Authentication, sandbox, other policy, quota, service, and unknown
  failures remain distinguishable.
- Cancellation and disposal retain their existing behavior.
- A failed request starts no additional Codex turn.
- Diagnostics exclude raw provider bodies and sensitive fixture values.

### Native reviewer execution

Extend the existing subagent adapter and reviewer thread evidence tests.

Exercise both initial activation and continued child execution using
the supported DSH event and result contracts.

For the initial local reviewer regression, reproduce the
`@deepseek-ai/dsh-subagent` `0.2.2-rc.2` contract.

1. Start a local `spawn` reviewer and return an activation receipt with
   a child id, accepted message id, and result promise.
2. Emit the corresponding inbox claim and committed child `turn/end`
   with `reason.kind === 'error'` and `reason.error.code` equal to
   `CYBER_POLICY`.
3. Resolve the activation result with `output` and `stopReason: 'error'`
   and no `diagnostic` property.
4. Verify that the runner returns the bounded `CYBER_POLICY` failure
   diagnostic and preserves the actual child identity.
5. Exercise the review runner, classifier, and scheduler with
   `maxAttempts: 3` and the configured `codex` fallback `flash`.
6. Assert exactly one reviewer activation, one settled attempt, verdict
   `ERROR`, failure class `permission`, `transient: false`, and the
   preserved `CYBER_POLICY` diagnostic in the authoritative record.
7. Assert zero retry timers, zero fallback selections, zero `flash`
   activations, and no approval.

Repeat the initial activation case with the matching events committed
before `startActivation()` resolves. Exercise equivalent early-event
ordering for the continued child before `sendMessage()` resolves.

Verify that a runtime supplying a trusted result diagnostic still
preserves the classification when matching structured event evidence
is unavailable.

Add a control using the same diagnostic-free local result without a
matching structured policy failure. With no current policy refusal,
verify the existing transient `provider-not-started` classification,
bounded retry, and configured fallback behavior.

Cover stale manual follow-ups, unrelated child events, distinct
activation epochs, mismatched message ids, cancellation, rejected
admission, teardown, and a later successful round on the same usable
reviewer child.

Assert that only the matching failed review turn supplies structured
policy evidence and that no evidence observer survives settlement.


### Classification and scheduling

Extend the review queue and scheduler suites with the exact native
diagnostic representation, with and without HTTP status.

Assert `permission`, `transient: false`, one settled attempt, zero retry
timers, zero fallback activations, and preservation of the policy code
in the local record.

Use negative fixtures for generic `UNKNOWN`, unrelated permission errors,
untrusted text containing `CYBER_POLICY`, and ordinary transient capacity
failures. Verify that eligible ordinary transient failures still exercise
bounded retry and the configured fallback.

Add a paired regression using the shipped `codex` reviewer, its `flash`
fallback, an enabled review queue, and `maxAttempts` set to 3.

1. Publish run A's authoritative `CYBER_POLICY` refusal at digest D.
2. Obtain a fresh host confirmation and activate run B once against D.
3. End B's first `codex` activation without a provider diagnostic.
4. Assert one attempt in B with `provider-not-started` and
   `transient: true`, one unsuccessful queue settlement, and consumed
   authorization.
5. Assert zero fallback selections, zero `flash` activations, zero
   additional `codex` activations, and zero scheduled retry timers.
6. Verify that A's authoritative record remains unchanged and that B
   publishes no replacement record, approval, or eligible pending retry.
7. Advance retry timers and repeat close, ordinary start, and recovery
   evaluation. Assert zero additional activations.
8. Verify in separate cases that a fresh host confirmation or an eligible
   reviewed-input change permits a new round through normal admission.

Exercise the corresponding queue path with a transient rejection of B's
initial dispatch. Verify that the consumed authorization cannot schedule
another start and that A remains authoritative.

Run the diagnostic-free stop control without a current policy refusal.
Verify that ordinary backoff and fallback selection still dispatch
`flash` on the next eligible attempt.

### Admission, settlement, and recovery

Exercise the complete review lifecycle using temporary workspaces and
synthetic reviewer outcomes.

Cover:

- Repeated explicit model starts.
- Automatic starts with `reviewAutostart` enabled and disabled.
- Batch starts containing both refused and eligible units.
- Cross-session requests and reviewer configuration changes.
- Interrupted runs and the record-before-run-file crash window.
- Unconsumed explicit retries and load-time adoption.
- Whole-spec checkbox normalization and unrelated worktree writes.
- Changed reviewed artifacts, task implementation, section coverage,
  and integration conflict identity.
- Current `PASS` reuse and unchanged historical task approvals.
- Preservation of the refused record and absence of portable approval.
- Concurrent admission and superseded publication.
- Bounded close, status, intake, and recovery guidance.

The representative incident regression will deliver a confirmed policy
failure and then issue the ordinary explicit starts that previously created
additional review rounds. The provider activation count must remain one
for the unchanged refused inputs.

Add a live-fallback regression for independent task approval publication.

1. Create a temporary Git workspace with two already checked standalone
   tasks A and B in the same change, outside sections declaring owned
   paths. Verify that A has no scoped digest binding.
2. Force the supported live-fallback review path for A and return a
   confirmed `CYBER_POLICY` failure.
3. Retain A's original verdict digest, reviewed-input identity, refusal
   record, and provider activation count.
4. Publish B's valid portable approval under
   `openspec/changes/<change>/reviews/<taskId>.json` without changing
   the reviewed implementation or change artifacts.
5. Verify that the ordinary live worktree digest changes while A's
   reviewed content identity remains equivalent.
6. Issue repeated explicit `workflows start` requests for A. Assert zero
   additional reviewer activations, no pending explicit retry, no
   replacement review record, and preservation of A's original refusal
   and B's approval.
7. Repeat admission after host recovery and with snapshot preparation
   available again. Verify that changing the execution mode cannot clear
   A's refusal.
8. Modify an actual implementation input reviewed by A. Verify that the
   content identity changes and the next eligible explicit request
   admits one fresh round under the existing review rules.

Exercise the corresponding unscoped section comparison with unchanged
coverage. Verify separately that changed covered tasks retain their
existing eligibility behavior.

Add negative cases for unavailable `reviewInputTree()` results,
unreadable normalized artifacts, and an unavailable refusal comparison
baseline. Assert that an inconclusive comparison preserves the refusal
and produces zero additional activations.

Verify that the original verdict digest, live mutation guard, scoped
review bindings, and historical approval semantics remain unchanged.

Add a separate restart regression for an interrupted operator-confirmed
round.

1. Publish run A's terminal `CYBER_POLICY` refusal against a fixed
   reviewed digest and coverage.
2. Authorize and admit one fresh round B against those same inputs.
3. Restart the host before B publishes an authoritative outcome.
4. Exercise recovery, the first eligible adoption event, repeated turn
   closes, automatic triggers, ordinary explicit starts, and resume
   selection against the unchanged unit.
5. Assert zero additional provider activations after restart, preservation
   of A's refusal, absence of an eligible pending explicit retry, and no
   synthetic outcome or approval for B.

Run the regression with `reviewAutostart` enabled and disabled. Cover
both interruption before B's first activation and interruption after
activation but before publication. Measure the activation count relative
to the restart so that an already executed authorized activation is
distinguished from an unauthorized replay.

Repeat recovery to verify that the restriction is durable. Verify
separately that an eligible input change or a new host-confirmed
authorization permits a fresh round without reviving B.

Include control cases for a matching `PASS`, an ordinary interrupted
explicit retry against `FINDINGS` or `invalid-output`, and a published
outcome from B whose run file was not updated before the restart.

### Preserved blocking verdict with confirmed run refusal

Add a whole-spec regression starting from an authoritative `FINDINGS`
record, an owner-authorized exceptional unchanged round, and a reviewer that
returns partial verdict-like text before terminating with confirmed
`CYBER_POLICY`. Verify:

1. The prior `FINDINGS` record remains byte-for-byte unchanged and no
   replacement `ERROR`, `PASS`, or portable approval is published.
2. The failed run records `permission`, canonical `CYBER_POLICY`, the actual
   reviewer, attempt count, prepared/input identity, and the preserved record
   path, digest, content fingerprint, and coverage.
3. After host restart, ordinary, automatic, pending-explicit, and a further
   exceptional owner request produce zero reviewer activations against the
   unchanged inputs; the preserved record remains authoritative.
4. `/workflows retry-policy <refusingRunId>` validates the run-confirmed
   refusal and preserved-verdict binding, asks the host question, and admits
   exactly one recovery activation that publishes its replacement verdict.
5. Recovery failure preserves the prior `FINDINGS`; changed inputs and
   mismatched or unavailable run binding/comparison fail closed as specified.
6. A malformed-prose exceptional control still preserves the prior verdict
   with `invalid-output` and creates no policy refusal basis or recovery.

### Operator-confirmed recovery

Extend the existing user-command and host question tests.

Verify:

- A validated refused run can request confirmation.
- Ordinary model starts and status reads never request confirmation.
- Missing question service, rejection, timeout, cancellation, and invalid
  answers dispatch no reviewer.
- A stale record, changed digest, changed reviewer, or superseded run
  invalidates a pending confirmation.
- One confirmed authorization admits at most one fresh round.
- Concurrent requests cannot reuse confirmation.
- A restart before publication invalidates the authorized admission,
  preserves the previous current refusal, and leaves no eligible
  unconsumed explicit retry.
- Recovery after that restart produces zero additional activations
  against unchanged refused inputs until a new authorization is granted.
- A replacement outcome published before restart remains authoritative
  even when its publishing run file was not updated.
- A further policy refusal immediately restores the restriction.
- A successful authorized review still requires a valid digest-bound verdict.

### Review instructions and evidence quality

Extend `packages/plugin-workflows/test/assets.test.ts` and the existing
rendered prompt suites for all three review phases.

Verify phase-specific evidence selection, shared severity consistency,
read-only boundaries, required artifact coverage, digest and unit-key
placement, `input.extra`, complete prior findings, focused confirmations,
conflict evidence, and the existing verdict schema.

Prompt acceptance verifies that a single P1 `spec-conformance` finding
requires `FINDINGS` rather than `PASS`.

Use a synthetic workspace coordination example with an eligible manager,
a workspace transition, a successor, previously accepted history, and
newly published information.

The fixtures must distinguish intended historical retention from a
reproduced unauthorized disclosure. The latter remains a P0 with concrete
evidence. A supported plan contradiction must remain reviewable through
inspection without requiring an unimplemented feature to execute.

Prompt acceptance examines the resulting instructions and required
engineering behavior. It must not rely on prohibited-word lists or a
guaranteed live provider response.

### Documentation and integration

Review the updated troubleshooting and authoring examples against the
implemented diagnostics and actual user command.

Run the affected suites during implementation and handoff. Run the full
repository gate once on the integrated revision at the configured worker
pool, followed by generated-output and repository validation.

Perform any live acceptance only after the build has settled and outside
an active review. Use the supported development host and isolated test
data. Do not modify the live Desktop profile or replay private incident
transcripts.

## Migration Plan

1. Update the maintained Codex adapter fork and its protocol regression
   fixtures through the documented patch procedure.
2. Deliver native reviewer failure propagation, classification, record-aware
   settlement, admission restrictions, and host-confirmed recovery together.
3. Update the bundled review instructions, shared rubric, regression fixtures,
   and operator documentation.
4. Regenerate the shipped setup composition and vendored outputs through
   the existing generation and build commands.
5. Run the integration gate, `pnpm gen:check`, and the applicable repository
   validators before release.
6. Distribute the changes through the normal versioned setup release.

No change to `packages/setup/defaults.yml`, reviewer configuration, DSH
engine range, or external provider selection is required.

Existing records remain readable. Historical `UNKNOWN` errors retain their
existing behavior because they lack trustworthy evidence of the original
provider classification. The implementation does not inspect private
rollout logs to backfill those records.

New policy refusal records retain the existing `permission` failure class
and bounded error representation. No persistent schema migration, session
reset, thread deletion, or profile rewrite is required.

Rollback follows the existing setup version downgrade procedure. An older
version may no longer enforce the new policy-specific admission restriction
or display its recovery guidance. Existing successful approvals and review
records remain subject to their existing validity checks.
