# Spec Delta

## MODIFIED Requirements

### Requirement: Fallback contract precedence and budget

The bundle SHALL register one default-on section. Active workflow guidance SHALL win for workflow procedure. The section MUST NOT include OpenSpec, Workflows, checkpoint or interface rules; it MAY include only the compact goal-continuity and blocker rules required by session-guidance, which remain in the prompt while a workflow is active. Its rendered text with footer MUST stay within 1,600 bytes and 400 estimated tokens.

#### Scenario: OpenSpec workflow active

- **WHEN** an OpenSpec skill is loaded
- **THEN** its delivery guidance is authoritative for workflow procedure and the fallback contract adds no OpenSpec procedure of its own
- **AND** the compact goal-continuity and blocker rules remain in the prompt

#### Scenario: Session without an active workflow

- **WHEN** a session starts with the working-principles row active and no OpenSpec workflow loaded
- **THEN** the prompt contains the fallback contract's scope, evidence, worktree, goal-continuity, and blocker rules with its footer

#### Scenario: Contract budget exceeded

- **WHEN** an edit grows the rendered fallback contract or footer beyond the documented budget
- **THEN** repository validation or the plugin test fails and reports the measured size
