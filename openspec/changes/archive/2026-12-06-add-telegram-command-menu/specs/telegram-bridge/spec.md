# Spec Delta

## ADDED Requirements

### Requirement: Command menu publication

After the audience gate verifies the bound group, the bridge SHALL publish its served commands —
`/start`, `/sessions`, `/stop`, `/new` — with one short description each, scoped to the served chat.
The list MUST name only commands the bridge serves, and the bridge MUST NOT publish while unbound,
bound to a foreign chat or instance, or not yet verified.

#### Scenario: Published after verification

- **WHEN** the bridge starts with a matching binding and passes the audience check
- **THEN** it sends one command list carrying the four served commands with a description each,
  scoped to the served chat

#### Scenario: Nothing before verification

- **WHEN** the bridge is unbound, names a foreign chat or instance, or its audience check has not
  succeeded
- **THEN** it sends no command list

#### Scenario: The list matches the served commands

- **WHEN** the command list is published
- **THEN** every command it names is one the router serves and no served command is missing

### Requirement: Best-effort publication

Publishing the command menu MUST NOT change delivery or polling. A failed publication SHALL log one
warning and leave the delivery gate and the poll loop unchanged. The next successful audience
verification SHALL retry it, except after a rate-limited rejection: that retry MUST wait for
Telegram's retry deadline, and an earlier verification MUST NOT publish.

#### Scenario: Failure keeps delivery

- **WHEN** Telegram rejects the command list publication
- **THEN** delivery stays enabled, polling continues, and one warning is logged

#### Scenario: Retry on a later verification

- **WHEN** a later audience verification succeeds after a failed publication
- **THEN** the command list is published then

#### Scenario: A retry deadline defers the next attempt

- **WHEN** Telegram rejects the publication with a retry delay
- **THEN** no publication is attempted before that deadline and the first verification after it
  publishes the list

#### Scenario: One publication per chat

- **WHEN** the same chat verifies again on the same bridge instance
- **THEN** no second command list is sent
