# Spec Delta

## MODIFIED Requirements

### Requirement: Version accumulation

A release SHALL preserve every previously listed installable version of each package it still publishes, alongside the released version. A package absent from the current release MUST be omitted with all its versions. Regeneration MUST read the previous published document when one exists and MUST fail publication if that document cannot be read or fails validation.

#### Scenario: Second release

- **WHEN** a newer release is published for a package that remains in the market
- **THEN** the index lists the new version and the previous installable versions, each with its original commit, publish time, and engine range

#### Scenario: Unreadable previous index

- **WHEN** the previously published document cannot be read or fails format validation
- **THEN** publication stops and the previously deployed index remains in place

#### Scenario: Package withdrawn from publication

- **WHEN** the previous index lists multiple versions of a package that the current release no longer publishes
- **THEN** the new index contains no entry or version for that package, its icon is absent from the generated publication artifact, and other currently published packages retain their eligible version history

#### Scenario: Earlier setup releases remain installable

- **WHEN** a plugin is withdrawn while the setup bundle continues to be published
- **THEN** previously listed installable setup versions retain their original immutable source references, including versions whose historical distribution contained the withdrawn plugin
