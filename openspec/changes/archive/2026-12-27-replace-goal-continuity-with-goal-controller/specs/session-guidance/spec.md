# Spec Delta

## MODIFIED Requirements

### Requirement: Goal blocker and completion evidence

The always-on working contract SHALL state that a blocker proposal requires evidence that every remaining path depends on one concrete action only the owner can perform. Eligible actions are payment or top-up, login or MFA, physical access, owner-held data or consent beyond an existing grant. Difficulty, uncertainty, technical choices, remaining work, failed checks, context loss, provider availability and internal limits MUST NOT establish a blocker. The contract SHALL require the agent to identify the action, its necessity, alternatives checked and dependent work. A `complete` proposal SHALL provide current evidence for every requirement of the accepted objective. Only the Goal Controller MAY validate a blocker or establish completion.

#### Scenario: Premature blocker

- **WHEN** the agent considers reporting `blocked` without a proven owner-only dependency, regardless of the number of preceding rounds
- **THEN** the contract directs the agent to continue authorized work or diagnosis and rejects the unsupported report

#### Scenario: Completion audit

- **WHEN** the agent considers proposing `complete`
- **THEN** the contract requires current evidence for each accepted requirement, submission for controller verification and continued work on any returned gaps

#### Scenario: Authorized means

- **WHEN** the obstacle requires a library, sibling-repository, test, testability or instrumentation change within the agent's authority
- **THEN** the contract directs the agent to make the necessary change and rejects a blocker based on that work

#### Scenario: Permission already granted

- **WHEN** runtime permissions and applicable owner authority already cover the required action
- **THEN** the contract rejects a permission blocker and directs the agent to proceed within that authority

#### Scenario: Menu of alternatives

- **WHEN** the agent identifies a viable authorized code or tool option alongside an owner-only option
- **THEN** the contract directs the agent to pursue the authorized option without requesting the owner to choose

#### Scenario: User-only obstacle

- **WHEN** all remaining work requires a proven payment, login, MFA confirmation, physical action, owner-held input or grant of additional authority
- **THEN** the contract permits a blocker proposal naming the exact action, supporting evidence, alternatives checked and work it unblocks, subject to controller validation

### Requirement: Goal round-cap discipline

The always-on working contract SHALL direct the agent to omit `max_goal_rounds` at goal creation unless the owner explicitly requests a round limit. The Goal Controller SHALL manage technical round limits automatically. Reaching an internal limit MUST NOT justify a blocker, completion report or request for manual continuation. Explicit owner limits SHALL remain binding and MUST NOT be silently extended.

#### Scenario: Default budget

- **WHEN** a goal is created without an owner-requested round limit
- **THEN** the contract directs the agent to omit `max_goal_rounds` and leaves management of technical round limits to the controller without treating their exhaustion as a stop condition

#### Scenario: Explicit limit

- **WHEN** the owner explicitly requests a round limit
- **THEN** the contract directs the agent to pass and respect that limit, continue any work still authorized and seek additional authority only through the validated owner-only dependency policy

### Requirement: Block review guidance

In the setup controller mode, the Goal Controller SHALL be the sole validator of model-proposed goal blocks; the always-on working contract MUST NOT require an independent block review and MUST NOT present such a review as a reason to ask the user for permission. The standalone legacy `goal-continuity` package, when installed without the Goal Controller, SHALL retain its independently reviewed block gate: a denied block directs the agent to continue with the review's next action and keep the goal active, and an allowed block names exactly one user-only action.

#### Scenario: Setup controller mode

- **WHEN** the setup runs the Goal Controller and the agent proposes a goal block
- **THEN** the contract directs the agent to Goal Controller validation and requires no independent block review

#### Scenario: Denied block

- **WHEN** the standalone legacy `goal-continuity` package is installed without the Goal Controller and its review rejects a proposed block
- **THEN** the package directs the agent to continue with the review's next action and keep the goal active

#### Scenario: Verified block

- **WHEN** the standalone legacy `goal-continuity` package is installed without the Goal Controller and its review confirms a blocker
- **THEN** the closing message names the exact user-only action and what it unblocks

#### Scenario: No permission request

- **WHEN** the legacy block review is available in standalone legacy mode
- **THEN** its guidance does not turn the review into a request for the user's approval

### Requirement: Goal as the work unit

The always-on working contract SHALL state that a multi-step task runs under an active goal: the agent creates a goal before the first step and treats each pause as a goal round. In the setup controller mode, the Goal Controller MUST NOT adopt a goal from a substantial turn or checkpoint; the agent remains responsible for creating the goal. The standalone legacy `goal-continuity` package, when installed without the Goal Controller, SHALL retain substantial-turn adoption only when the turn was not aborted, not a done or one-line fix, and no withholding is current: a substantial turn qualifies through a `continue` checkpoint at the configured work threshold with writes under two groups plus a `continue` checkpoint or an open todo, and a worker start alone MUST NOT qualify. A single-turn, one-line, or purely informational request MUST NOT create a goal. The clause MUST stay in the existing section and within the 1500 estimated-token budget.

#### Scenario: Multi-step task

- **WHEN** the setup runs the Goal Controller and a request needs more than one working turn
- **THEN** the contract directs the agent to create a goal before the first step, and an omitted goal is not adopted automatically

#### Scenario: Adoption covers an omitted goal

- **WHEN** the standalone legacy `goal-continuity` package is installed without the Goal Controller, an eligible substantial turn records a continue checkpoint, and the agent created no goal
- **THEN** the legacy supervisor adopts the goal and the contract does not require a restart of the work

#### Scenario: Stopped or finished work is not adopted

- **WHEN** the standalone legacy `goal-continuity` package is installed without the Goal Controller and the user aborts the turn or the turn records a done checkpoint or completes a one-line fix
- **THEN** no goal is adopted and the contract does not reopen the work

#### Scenario: Single-turn request

- **WHEN** the request is a one-line fix or an informational answer
- **THEN** the contract does not require a goal

#### Scenario: Pause is a goal round

- **WHEN** a goal round ends
- **THEN** the contract treats the pause as a goal round rather than a silent stop

#### Scenario: Budget preserved

- **WHEN** repository validation measures the working contract
- **THEN** the measured size stays within the documented 1500 estimated-token budget

### Requirement: Effective default policy in the prompt

The setup SHALL render the effective question-default policy into the always-on working contract through the prompt registration, including when goal-continuity is absent, and the rendered section MUST stay within the documented 1500 estimated-token budget. In setup controller mode, only while the session has an active managed goal (not absent or complete), the contract SHALL name the controller policy, allow authorized reversible in-scope defaults to continue automatically without a timeout or recorded assumption, keep protected choices unauthorized, and preserve that silence grants no owner consent or assumed answer. A session with the controller mounted but no active managed goal retains the ordinary no-goal rule: unless the effective legacy policy is enabled with its prerequisites, it SHALL name the disabled policy and direct the agent to use `timeout: -1` and withhold dependent work, without granting controller continuation defaults. In standalone legacy mode without the Goal Controller, the contract SHALL name the effective `defaultOnPending` value and its assumption policy; when the policy is disabled or its prerequisites are unavailable, it SHALL direct the agent to use `timeout: -1` and withhold dependent work.

#### Scenario: Controller mode is rendered

- **WHEN** the Goal Controller is mounted for a session with an active managed goal and the standalone legacy `defaultOnPending` status is disabled
- **THEN** the assembled contract names the controller policy, allows authorized reversible in-scope defaults without timeout or recorded assumption, and does not present the legacy disabled policy as controlling the goal

#### Scenario: Controller mounted without an active managed goal

- **WHEN** the Goal Controller is mounted but the current session has no active managed goal and the effective legacy `defaultOnPending` policy is disabled
- **THEN** the assembled contract names the disabled `timeout: -1` policy, withholds dependent work, and does not grant controller continuation defaults

#### Scenario: Policy enabled is rendered

- **WHEN** the standalone legacy package runs without the Goal Controller and enables `defaultOnPending` with its question review and checkpoint prerequisites
- **THEN** the assembled contract names the enabled legacy policy before the agent asks

#### Scenario: Prerequisites disabled render false

- **WHEN** standalone legacy `defaultOnPending` is configured true but the question review or checkpoint tool is disabled or absent
- **THEN** the assembled contract names the effective disabled policy and the `timeout: -1` route

#### Scenario: Policy disabled is rendered

- **WHEN** the standalone legacy profile disables `defaultOnPending`
- **THEN** the assembled contract names the disabled policy, directs `timeout: -1`, and withholds dependent work

#### Scenario: Goal continuity is absent

- **WHEN** neither the Goal Controller nor goal-continuity is installed
- **THEN** the working-principles section still renders the disabled policy without the plugin

#### Scenario: Budget preserved

- **WHEN** the controller and legacy renderings of the section are measured
- **THEN** each stays within the documented 1500 estimated-token budget

## REMOVED Requirements

### Requirement: Pending question policy

**Reason**: The retired supervisor's timed-question assumptions, authentication journal and checkpoint-based withholding can suspend achievable goals and conflate a reversible technical choice with owner consent. The controller evaluates actual dependencies independently of question timing.

**Migration**: Apply **Goal question continuation**. Continue authorized independent work, preserve actual owner answers and validate owner-only dependencies through the Goal Controller. Legacy assumptions and question-review records confer no execution authority.

## ADDED Requirements

### Requirement: Goal question continuation

In setup controller mode, while the session has an active managed goal, the always-on working contract SHALL direct the agent to continue independent work while a question is pending and use a reversible in-scope technical default when authorized. Silence MUST NOT count as an answer, an assumed owner answer or expanded authority. Only the Goal Controller MAY place the goal in `waiting-user` after validating an owner-only dependency. Resolving it SHALL trigger re-evaluation without a separate resume command. An ordinary turn in a session without an active managed goal keeps the previous pending-question behavior and does not gain controller continuation defaults.

#### Scenario: Reversible technical question

- **WHEN** a pending question concerns an authorized reversible technical or operational choice with a safe default
- **THEN** the contract directs the agent to use that default and continue without claiming the owner selected it

#### Scenario: Independent work remains

- **WHEN** an unanswered question affects one part of the objective while another part remains executable
- **THEN** the contract directs the agent to continue independent work and preserve the unresolved dependency

#### Scenario: Owner-only question

- **WHEN** a question requires payment, login, MFA, physical intervention, owner-held data or authority beyond an existing grant
- **THEN** the contract forbids assuming consent or performing the protected action and permits a blocker proposal only when the dependency prevents all remaining work

#### Scenario: Pending without a safe default

- **WHEN** a question remains unanswered and no safe default is available
- **THEN** the contract directs the agent to investigate authorized alternatives and prevents the pending result alone from establishing a blocker

#### Scenario: Owner answer resolves the dependency

- **WHEN** an owner reply supplies the required information or authority and no explicit pause remains
- **THEN** the contract directs automatic re-evaluation and continuation of eligible work without asking whether to continue

#### Scenario: Late answer changes the approach

- **WHEN** the owner supplies a different choice after the agent used a reversible technical default
- **THEN** the contract directs the agent to honor the actual answer and correct the affected work within the accepted objective
