## ADDED Requirements

### Requirement: Managed delegation guidance

The working-principles section SHALL direct the lead to register authorized implementation work and use observed scheduler assignments and review requests during managed execution. It MUST preserve the single-agent default for sequential work and the existing delegation guidance outside managed execution.

#### Scenario: Managed independent lanes

- **WHEN** the scheduler has assigned independent work and requested its eligible reviews
- **THEN** the guidance directs the lead to verify coverage and address gaps without repeating starts or asking the owner to schedule workers

#### Scenario: Unmanaged work

- **WHEN** the feature is disabled
- **THEN** the guidance retains the existing tagged delegation and explicit review procedure
