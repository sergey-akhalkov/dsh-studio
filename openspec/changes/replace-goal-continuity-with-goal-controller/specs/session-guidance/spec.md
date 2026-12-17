# Spec Delta

## MODIFIED Requirements

### Requirement: Goal blocker and completion evidence

The always-on working contract SHALL state that a blocker proposal requires evidence that every remaining path depends on one concrete action only the owner can perform. Eligible actions are payment or top-up, login or MFA, physical access, owner-held data or consent beyond an existing grant. Difficulty, uncertainty, technical choices, remaining work, failed checks, context loss, provider availability and internal limits MUST NOT establish a blocker. The contract SHALL require the agent to identify the action, its necessity, alternatives checked and dependent work. A `complete` proposal SHALL provide current structured evidence for every requirement of the accepted objective through `goal_controller_propose_completion`: workspace-relative non-empty `file` artifacts (optional sha256 digest) or Workflows `PASS` records under `.dsh/workflows/records/`; non-mechanical assessment requires the optional `goalControllerVerifier` service. Only the Goal Controller MAY validate a blocker or establish completion.

#### Scenario: Premature blocker

- **WHEN** the agent considers reporting `blocked` without a proven owner-only dependency, regardless of the number of preceding rounds
- **THEN** the contract directs the agent to continue authorized work or diagnosis and rejects the unsupported report

#### Scenario: Completion audit

- **WHEN** the agent considers proposing `complete`
- **THEN** the contract requires current evidence for each accepted requirement, submission through `goal_controller_propose_completion` for controller verification and continued work on any returned gaps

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

## REMOVED Requirements

### Requirement: Pending question policy

**Reason**: The retired supervisor's timed-question assumptions, authentication journal and checkpoint-based withholding can suspend achievable goals and conflate a reversible technical choice with owner consent. The controller evaluates actual dependencies independently of question timing.

**Migration**: Apply **Goal question continuation**. Continue authorized independent work, preserve actual owner answers and validate owner-only dependencies through the Goal Controller. Legacy assumptions and question-review records confer no execution authority.

## ADDED Requirements

### Requirement: Goal question continuation

The always-on working contract SHALL direct the agent to continue independent work while a question is pending and use a reversible in-scope technical default when authorized. Silence MUST NOT count as an answer or expand authority. Only the Goal Controller MAY place the goal in `waiting-user` after validating an owner-only dependency. Resolving it SHALL trigger re-evaluation without a separate resume command.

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
