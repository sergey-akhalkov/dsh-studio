# Spec Delta

## ADDED Requirements

### Requirement: Approved design handoff to the change

Explore SHALL keep prototypes as scratch files under `<workspace>/.tmp/answers/` and MUST NOT write
OpenSpec artifacts or project files. When the user approves a prototype or UX direction, Explore
SHALL report the selected prototype path, approved states/flows and user decision for
Propose/Update to copy into the tracked change reference.

#### Scenario: Approved prototype handoff

- **WHEN** the user approves an Explore prototype direction
- **THEN** the lead reports the selected prototype path, approved states/flows and user decision
  for Propose/Update
- **AND** Explore writes no OpenSpec artifact and leaves project files unchanged

#### Scenario: Scratch prototype remains scratch

- **WHEN** Explore renders or refines a prototype
- **THEN** it remains under `<workspace>/.tmp/answers/` until Propose/Update copies the approved
  reference into the change
