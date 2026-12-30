# Spec Delta

## ADDED Requirements

### Requirement: Change capture hands off to Propose

When the user accepts creating an OpenSpec change from Explore, the delivered Explore guidance
SHALL require loading `openspec-propose` and following its complete planning workflow with delivery
guidance. The upstream `references/create-change.md` path MUST NOT terminate the capture or replace
Propose, and every captured change SHALL produce the full plan before review or handoff. Cached
upstream skill files remain unchanged.

#### Scenario: Create accepted from Explore

- **WHEN** the user in official Explore accepts creating an OpenSpec change
- **THEN** the delivered guidance directs the model to load `openspec-propose` and follow its complete planning workflow

#### Scenario: Create-change shortcut is not terminal

- **WHEN** the model has read `references/create-change.md` after user consent
- **THEN** it does not treat artifact `done` status as plan handoff and does not present the plan before an independent spec-review PASS

#### Scenario: Upstream cache stays untouched

- **WHEN** the plugin delivers the Explore handoff guidance
- **THEN** the cached upstream `openspec-explore` skill and its reference files remain unchanged
