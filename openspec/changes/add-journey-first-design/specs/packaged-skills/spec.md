# Spec Delta

## ADDED Requirements

### Requirement: Always-on interface rule for huashu-design

The adapter bundle SHALL register a compact always-on interface rule by default, independent of
upstream presence and skill invocation. It SHALL require Don't Make Me Think, at least three
product-native user-journey variants chosen by the user before implementation, consistent UI, and
fixing visible defects before shipping; it SHALL name its session suspension phrase and fit its
documented budget. `alwaysOn: false` SHALL omit only this section.

#### Scenario: Default registration

- **WHEN** the bundle is active with default configuration and no interface skill has been invoked
- **THEN** the assembled prompt contains the interface rule
- **AND** the rule names Don't Make Me Think, the three-variant minimum, user selection and in-use
  repair

#### Scenario: Upstream package missing

- **WHEN** the upstream `huashu-design` package is absent from the profile
- **THEN** the catalog lists no skill entry
- **AND** the always-on interface rule is still registered

#### Scenario: Local skill override

- **WHEN** a project or user skill named `huashu-design` overrides the adapter's catalog entry
- **THEN** the always-on interface rule remains registered by the adapter bundle

#### Scenario: Configuration opt-out

- **WHEN** the bundle's configuration sets `alwaysOn` to false
- **THEN** the assembled prompt omits only this section
- **AND** the skill remains cataloged and loadable when upstream is installed

### Requirement: DSH interface contract on huashu-design load

The huashu-design adapter SHALL append a clearly separated English DSH interface contract after the
language directive, leaving the installed upstream body unchanged byte for byte. The contract SHALL
define one user journey, at least three complete structurally different product-native journey
variants, mandatory user selection, Don't Make Me Think, pixel-perfect product consistency, and
inspection and repair in use.

#### Scenario: Loaded contract

- **WHEN** the adapter entry is loaded with upstream installed
- **THEN** the installed upstream body remains unchanged and is followed by the separated English
  language directive and then the DSH interface contract
- **AND** the contract sets out the journey, three complete variants, user choice, Don't Make Me
  Think, pixel-perfect product consistency, and final inspection in use

#### Scenario: Three standalone prototypes

- **WHEN** the contract describes prototype submission
- **THEN** it requires at least three complete clickable variants and a user choice before
  implementation
- **AND** the single-embed report limit does not reduce the standalone prototypes

#### Scenario: Local skill override

- **WHEN** a project or user skill named `huashu-design` overrides the adapter entry
- **THEN** the local body is loaded without the adapter contract
- **AND** the adapter's always-on interface rule remains registered
