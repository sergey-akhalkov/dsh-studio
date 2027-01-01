# Spec Delta

## ADDED Requirements

### Requirement: Approved design obligations in the rulebook

The read-only rulebook SHALL describe the approved-design obligations for Explore, Propose and
Apply: Explore hands off the selected prototype and approved states for tracking; Propose records
the tracked approved reference before spec review; Apply and integration review compare final
rendered and interaction evidence with that reference. The rulebook SHALL describe workflow
obligations without claiming automatic validation.

#### Scenario: Propose rulebook names the tracked reference

- **WHEN** the rulebook displays Propose
- **THEN** its description names the tracked approved prototype reference and the independent
  spec review of it

#### Scenario: Apply rulebook names the final comparison

- **WHEN** the rulebook displays Apply
- **THEN** its description names the final rendered and interaction comparison against the
  approved prototype reference

#### Scenario: Explore rulebook names the handoff

- **WHEN** the rulebook displays Explore
- **THEN** its behavior notes name the approved prototype handoff to Propose/Update
- **AND** they preserve the rule that Explore writes no OpenSpec artifacts
