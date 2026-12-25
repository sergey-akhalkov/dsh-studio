# Spec Delta

## MODIFIED Requirements

### Requirement: Retro applicability

The `retro` trigger SHALL apply the workflow row's `checkpointApplicability` (`minToolCalls` default 4, `requireWrite` default true) before creating a run. In standalone legacy mode the operator MUST mirror the goal-continuity row, and docs SHALL state this; in setup controller mode the workflow row's own value governs retro applicability without requiring the legacy supervisor to mirror it. A turn below `minToolCalls`, ending in a **pending** `ask_user_question`, or, when `requireWrite` is set, with no writes or workers SHALL record `not-applicable` and create no run, except that a checkpoint naming an unresolved `user_decision` bottleneck takes precedence: the mandatory user-decision remedy keeps retro applicable and refuses the close until the answer, authenticated assumption, or amended checkpoint is recorded. A turn that is otherwise substantial and whose final ask returned an **answer** is applicable: the answer still needs its amended checkpoint, and the run refuses the close until it exists. A below-threshold turn, or a turn with neither a successful write nor a worker start when `requireWrite` is true, with a final answer creates no run; in standalone legacy mode it leaves the supervisor's withholding in charge, while in setup controller mode no supervisor withholding is invoked and the Goal Controller independently evaluates continuation and owner dependencies while preserving independent work. A retro run that later evaluates non-applicable SHALL be completed and pruned. When the `work_checkpoint` tool is unavailable (checkpoint disabled or its goal-continuity row disabled), the owned checkpoint obligation SHALL be disabled: `retro` records `not-applicable`, creates no run, and Workflows SHALL NOT demand the unavailable tool.

#### Scenario: Short turn creates no retro run

- **WHEN** a turn stops below the configured `minToolCalls`, even with a final answer, and no checkpoint records an unresolved `user_decision` bottleneck
- **THEN** the evaluation records `not-applicable` and no retro run is created

#### Scenario: Question-ending turn creates no retro run

- **WHEN** a turn's last tool is `ask_user_question`, it returned `pending`, and no checkpoint records an unresolved `user_decision` bottleneck
- **THEN** no retro run is created

#### Scenario: Final answered ask is applicable

- **WHEN** a substantial turn's final ask returned an answer and no amended checkpoint records it
- **THEN** the retro run is created and refuses the close until the amendment

#### Scenario: Read-only turn creates no retro run

- **WHEN** `requireWrite` is set and the turn has no writes or workers, even with a final answer, and no checkpoint records an unresolved `user_decision` bottleneck
- **THEN** no retro run is created

#### Scenario: Writes optional read-only final answer is applicable

- **WHEN** `requireWrite` is false, the turn meets the threshold, and the final ask returned an answer without an amended checkpoint
- **THEN** the retro run is created and refuses the close until the amendment

#### Scenario: Mirrored config applies

- **WHEN** standalone legacy mode sets the workflow row's `checkpointApplicability.minToolCalls` to a value different from goal-continuity's default
- **THEN** retro applicability uses the workflow row's value and the docs state that the goal-continuity row must mirror it

#### Scenario: Controller mode uses its own applicability

- **WHEN** setup controller mode sets `checkpointApplicability` on the workflow row
- **THEN** retro applicability uses that value without requiring the legacy supervisor to mirror it

#### Scenario: Controller mode pending ask creates no run or withholding

- **WHEN** setup controller mode has a turn whose last tool is a pending timed `ask_user_question`, no outcome checkpoint or trusted assumption exists, and no checkpoint records an unresolved `user_decision` bottleneck
- **THEN** no retro run is created, no supervisor withholding is invoked and no owner consent is fabricated, the turn closes normally, and the Goal Controller independently evaluates continuation and owner dependencies while preserving independent work

#### Scenario: Repeated non-applicable turns consume no capacity

- **WHEN** repeated short, read-only, or pending-question-ending turns stop
- **THEN** no blocked retro runs accumulate and no run-capacity slot is consumed

#### Scenario: Non-applicable run is terminal

- **WHEN** an existing retro run later evaluates as non-applicable
- **THEN** it is marked `completed` with reason `not-applicable` and is prunable

#### Scenario: Checkpoint tool unavailable

- **WHEN** setup controller mode runs with `checkpoint.enabled: false` or the goal-continuity row disabled, so the `work_checkpoint` tool is unavailable
- **THEN** `retro` records `not-applicable`, creates no run, and Workflows does not demand the unavailable tool

### Requirement: Owned checkpoint gate

When `retro` is `own`, the workflow SHALL request `work_checkpoint` at a substantial turn close, SHALL verify the lane plan, the bottleneck remedy, and the age rule, and SHALL refuse the close until the evidence is present. For a `user_decision` bottleneck the workflow SHALL accept an `answered` decision or, in standalone legacy mode, an `assumed` decision that the checkpoint tool authenticated at write time against the session's ask and declared default, with `reversible: true` and `defaultOnPending` enabled. In setup controller mode the Goal Controller owns goal execution and no supervisor is mounted for goal execution: a last pending timed ask without an outcome checkpoint or trusted assumption MUST NOT invoke supervisor withholding or fabricate owner consent; without a checkpoint naming an unresolved `user_decision` bottleneck the turn SHALL close normally, and the Goal Controller SHALL evaluate continuation and owner dependencies independently while preserving independent work. A checkpoint naming an unresolved `user_decision` bottleneck remains binding in both modes and takes precedence over the last-pending-question rule: the close is refused until an answer, authenticated assumption, or amended checkpoint is recorded. Workflows evidence and review checks at close and explicit owner or checkpoint evidence remain binding in both modes. In standalone legacy mode, at close every saved `assumed` decision MUST be re-checked live through the goal supervisor against the current switch, goal epoch, direct-message trust, readable authentic review, and current grant eligibility (including a unique matching entry with an unchanged bound description); the write-time digest is not sufficient, and a withdrawn, changed, ambiguous, or unreadable grant, epoch, trust, or review refuses the close until an amended checkpoint carries a fresh decision. A historical `answered` settlement SHALL require the saved receipt's full ask/question key and the observed `answerSeq` and `answerDigest` matching the reply event; a keyless or partial saved record is not proof. A pending ask without an outcome MUST NOT satisfy the remedy. The age rule SHALL escape only on an answer or an authenticated assumption, never on a pending question. The `work_checkpoint` tool and record MUST remain available, and the legacy checkpoint automation MUST be off. When the tool is unavailable (checkpoint disabled or its row disabled), `retro` is `not-applicable` as specified in Retro applicability and Workflows does not demand the unavailable tool.

#### Scenario: Checkpoint is requested

- **WHEN** a substantial turn stops with `retro` in `own` mode
- **THEN** the workflow steers the checkpoint request and the turn does not close without a fresh record

#### Scenario: Remedy is verified

- **WHEN** a checkpoint names a bottleneck remedy
- **THEN** the workflow verifies the remedy evidence before the close

#### Scenario: Assumed decision is verified

- **WHEN** standalone legacy mode carries a checkpoint with an `assumed` decision the tool authenticated with its ask call and declared default
- **AND** the goal supervisor still confirms its live eligibility at close
- **THEN** the workflow passes the remedy and does not request a second question

#### Scenario: Answered decision is verified

- **WHEN** a checkpoint carries an `answered` decision with the actual answer form
- **THEN** the workflow accepts it and the age rule sees the outcome

#### Scenario: Pending answer does not pass

- **WHEN** a checkpoint names `user_decision` and a pending ask has no recorded outcome
- **THEN** the workflow refuses the close and names the missing outcome

#### Scenario: Controller mode pending checkpoint remains binding

- **WHEN** setup controller mode has a checkpoint naming `user_decision` and a pending ask with no recorded outcome or trusted assumption
- **THEN** the workflow refuses the close and names the missing outcome without invoking supervisor withholding or fabricating consent, while the Goal Controller independently evaluates continuation and owner dependencies and preserves independent work

#### Scenario: Pending ask as the last tool withholds

- **WHEN** standalone legacy mode has a timed ask as the final tool result with no outcome checkpoint
- **THEN** the supervisor writes the pending-decision withholding and the turn closes as a withheld close; the workflow verifier is not required to steer a second question

#### Scenario: Pending ask as the last tool closes normally in controller mode

- **WHEN** setup controller mode has a timed ask as the final tool result with no outcome checkpoint or trusted assumption and no checkpoint naming an unresolved `user_decision` bottleneck
- **THEN** no supervisor withholding is invoked and no owner consent is fabricated, the turn closes normally, and the Goal Controller independently evaluates continuation and owner dependencies while preserving independent work

#### Scenario: Stale record does not authorize

- **WHEN** the record file is an older revision that a failed overwrite left behind, or the file changed after write-time validation
- **THEN** the verifier reads the latest host-observed checkpoint call and its digest and does not accept the obsolete decision

#### Scenario: Aged bottleneck

- **WHEN** the same bottleneck survives the configured age
- **THEN** the workflow refuses the close until the owner, the blocking lane, or the user decision changes

#### Scenario: Tool remains

- **WHEN** the checkpoint automation is off
- **THEN** the `work_checkpoint` tool still writes its record and the workflow reads it as evidence

#### Scenario: Final pending ask with a trusted assumption is not withheld

- **WHEN** standalone legacy mode has a timed ask as the final tool result and the supervisor holds a trusted assumption
- **THEN** the supervisor writes no pending-decision withholding and no retro run is created for that
  turn

#### Scenario: Final pending ask without an assumption withholds

- **WHEN** standalone legacy mode has a timed ask as the final tool result and no outcome or trusted host assumption exists
- **THEN** the supervisor writes the pending-decision withholding and the turn closes as a withheld close

#### Scenario: Goal-less adoption checkpoint passes

- **WHEN** standalone legacy mode writes a continue checkpoint before any goal exists to enable adoption
- **THEN** it carries no assumed decision and no epoch, and the close verifies it normally

#### Scenario: Controller mode checkpoint adopts no goal

- **WHEN** setup controller mode writes a continue checkpoint and no goal exists
- **THEN** the checkpoint carries no assumed decision and no epoch, the close verifies it normally, and no goal is adopted from the checkpoint; the agent remains responsible for creating the goal

#### Scenario: Stale goal epoch refuses the close

- **WHEN** standalone legacy mode has a checkpoint whose recorded goal epoch no longer matches after a material goal change
- **THEN** the assumed decision does not pass and the close requires an amended checkpoint

#### Scenario: Merged assumption is verified at the next close

- **WHEN** in standalone legacy mode the next applicable checkpoint carries the host-merged `assumed` decision
- **AND** the goal supervisor's live re-check still confirms the switch, epoch, trust, readable review, and grant
- **THEN** the workflow accepts the decision and passes the remedy

#### Scenario: Withdrawn grant refuses the close

- **WHEN** in standalone legacy mode an assumed decision's structured grant is withdrawn or changed after the checkpoint write, so the supervisor's live re-check rejects it
- **THEN** the workflow refuses the close, names the assumption that no longer holds, and requires an amended checkpoint with a fresh decision

#### Scenario: Controller mode assumption is not trusted

- **WHEN** setup controller mode receives a checkpoint whose `user_decision` names an `assumed` decision with no trusted assumption source
- **THEN** the assumed decision does not satisfy the remedy, no supervisor withholding or owner consent is fabricated, and the Goal Controller independently evaluates the pending dependency and remaining work

#### Scenario: Independent work does not satisfy the remedy

- **WHEN** the checkpoint names `user_decision`, records independent work, and has no answer or
  authenticated assumption
- **THEN** the close is refused and ends with the visible UNCHECKED notice; in standalone legacy mode no next goal round starts, while in setup controller mode the Goal Controller independently schedules any preserved independent work

### Requirement: Configuration and off switch

The engine SHALL be configured by `enabled`, `maxBlocks`, `maxRuns`, `definitionsDir`,
`runRetentionDays`, `allowIntent`, `checkpointApplicability` (`minToolCalls` default 4,
`requireWrite` default true), `reviewers`, `reviewQueue`, and `timeouts.review` (default 600000),
validated fail-loud. In standalone legacy mode `checkpointApplicability` MUST mirror the installed
goal-continuity checkpoint settings and docs SHALL state this; in setup controller mode the workflow
row's own `checkpointApplicability` governs retro applicability independently and MUST NOT require the
legacy supervisor to mirror it. `enabled: false` SHALL stop new runs and steers while keeping existing
run records readable. A configuration error MUST fail plugin load with the field.

#### Scenario: Defaults apply

- **WHEN** the row omits the workflow config
- **THEN** the engine is enabled with the documented defaults, an empty `reviewers` map, and the default review queue

#### Scenario: Applicability defaults and override

- **WHEN** the row omits `checkpointApplicability`
- **THEN** `minToolCalls` is 4 and `requireWrite` is true; an explicit value replaces the default and an out-of-range value fails load with the field

#### Scenario: Standalone legacy settings mirror

- **WHEN** standalone legacy mode sets the workflow row's `checkpointApplicability`
- **THEN** it MUST mirror the installed goal-continuity checkpoint settings and the docs state that requirement

#### Scenario: Controller mode settings are independent

- **WHEN** setup controller mode sets `checkpointApplicability` on the workflow row
- **THEN** retro applicability uses that value without requiring the legacy goal-continuity checkpoint settings to mirror it

#### Scenario: Invalid configuration

- **WHEN** `maxBlocks` is zero, `runRetentionDays` is negative, `reviewQueue.concurrency` is outside 1 to 10, or a reviewer sets `model` for a provider without `agentOptions` support
- **THEN** plugin load fails with the field and accepted range or capability

#### Scenario: Disabled engine

- **WHEN** `enabled` is false
- **THEN** no new run or steer starts and existing run records remain readable
