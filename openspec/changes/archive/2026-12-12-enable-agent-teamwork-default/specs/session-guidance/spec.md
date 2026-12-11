# Spec Delta

## MODIFIED Requirements

### Requirement: Delegation guidance

The always-on working contract SHALL state that one agent with its on-demand skills is the default, and SHALL name the conditions for handing work to a subagent or teammate: an independent piece with little shared context that runs in parallel and returns a compact result, or verification that needs a fresh context. For sequential or shared-context work, the contract SHALL keep one agent as the default and MUST NOT require a team or subagent.

When the live root is in Team mode, the contract SHALL direct the session to record the owner and progress of each delegated lane on the shared task board. This direction MUST NOT apply while the root has Team mode off. The delegation guidance SHALL remain in the existing working-principles section. Every policy rendering of that section, including its footer, SHALL stay within 6,300 UTF-8 bytes and 1,575 estimated tokens at four bytes per token.

#### Scenario: Default single loop

- **WHEN** a session starts with the working-principles row active with default configuration
- **THEN** the assembled prompt states the single-agent default and the delegation conditions

#### Scenario: Independent parallel piece

- **WHEN** a piece is independent, can run in parallel, and returns a compact result
- **THEN** the guidance permits a subagent or teammate for that piece

#### Scenario: Sequential work

- **WHEN** the work is sequential or shares evolving context
- **THEN** the guidance does not require a team or subagent and keeps the work in the main loop

#### Scenario: Single section

- **WHEN** the contract is assembled
- **THEN** the delegation guidance is part of the existing working-principles section, not a second always-on section

#### Scenario: Delegated lanes in Team mode

- **WHEN** the root has Team mode on and the agent delegates independent lanes
- **THEN** the contract directs the agent to record each delegated lane's owner and track its progress on the shared task board

#### Scenario: Root has Team mode off

- **WHEN** the root starts with Team mode off or turns it off during the session
- **THEN** the board direction does not apply and the contract does not direct the agent to use team tools

#### Scenario: Every policy rendering stays within budget

- **WHEN** the assembled working-principles section is measured after policy substitution and with its footer included for `enabled (operational)`, `enabled (reversible)`, and `disabled`
- **THEN** each rendering is at most 6,300 UTF-8 bytes and the largest byte count divided by four is at most 1,575 estimated tokens
