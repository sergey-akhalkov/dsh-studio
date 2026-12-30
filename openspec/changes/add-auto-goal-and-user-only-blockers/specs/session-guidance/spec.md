# Spec Delta

## MODIFIED Requirements

### Requirement: Bounded prompt cost

Each always-on contribution SHALL stay within its documented budget: fallback contract with footer
1,200 UTF-8 bytes and 300 estimated tokens; RTK 300; change-delegation 800 bytes and 200 tokens;
answer-page 150. One estimated token is one quarter of the rendered UTF-8 byte count.
Validation or the owning plugin's test MUST fail over budget and report the owner and size.

#### Scenario: Within budget

- **WHEN** validation measures each packaged always-on contribution after rendering
- **THEN** it passes and reports each measured size

#### Scenario: Over budget

- **WHEN** an edit grows an always-on contribution past its documented budget
- **THEN** validation fails and reports the owning plugin and the measured size

## ADDED Requirements

### Requirement: Blocker definition in the always-on contract

The fallback contract SHALL define a blocker only as a state where no authorized agent-executable path remains and the next step requires the user's direct physical action or unique user knowledge or authority. It SHALL name review findings, missing tests, FAIL, red CI, technical failures, dependencies, rate limits, owner controls, and round limits as non-blockers.

#### Scenario: Review finding is not a blocker

- **WHEN** a session loads the always-on fallback contract
- **THEN** the contract states that a review finding or missing test is work to perform, not a blocker

#### Scenario: User-only dependency is a blocker

- **WHEN** a session loads the always-on fallback contract
- **THEN** the contract limits a blocker to an exhausted agent route that needs the user's direct action or unique knowledge or authority

#### Scenario: Owner control and technical limit are not blockers

- **WHEN** a session loads the always-on fallback contract
- **THEN** the contract distinguishes an owner pause or round limit and a technical wait from a user-only blocker

### Requirement: Direct-message goal reconciliation in the contract

The fallback contract SHALL instruct an agent to preserve an existing goal for status questions and acknowledgements, edit the objective only when a direct message changes scope or constraints, and mark a fully satisfied auto-created goal complete in the same turn.

#### Scenario: Status question preserves the goal

- **WHEN** the always-on contract is loaded and the user asks for status
- **THEN** the contract requires the agent to answer without replacing the goal objective

#### Scenario: Scope change updates the goal

- **WHEN** the user adds a constraint or changes the task in a direct message
- **THEN** the contract requires the agent to reconcile the objective while preserving the original request where it still applies

#### Scenario: Fully satisfied auto-created goal completes

- **WHEN** a direct reply fully satisfies a goal created from that message
- **THEN** the contract requires the agent to complete the goal in that turn
