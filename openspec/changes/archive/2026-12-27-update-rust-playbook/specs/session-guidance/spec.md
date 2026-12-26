# Spec Delta

## ADDED Requirements

### Requirement: Rust Playbook displayed identity

The Rust guidance bundle SHALL present the displayed title `Rust Playbook` in its market metadata,
package documentation, README entry and setup guidance label while retaining the package
`@dsh-studio/plugin-rust`, row `dsh-studio-rust`, skill `rust`, provider `dsh-studio-rust`, rank
`600`, asset paths and on-demand invocation behavior. Existing profile overrides and project or user
`rust` skill precedence MUST remain valid without migration.

#### Scenario: User selects or reads about the plugin

- **WHEN** a user views the market card, README row, documentation title or setup guidance label
- **THEN** the displayed name is `Rust Playbook`

#### Scenario: Existing profile keeps its identifiers

- **WHEN** a profile already selects `@dsh-studio/plugin-rust`, overrides row `dsh-studio-rust` or
  provides a local `rust` skill
- **THEN** the package, row, skill name and provider still resolve unchanged
- **AND** the displayed rename requires no migration

### Requirement: Rust Playbook editing guidance

The on-demand `rust` skill SHALL direct target-aware Cargo checks, borrow and ownership choices,
recoverable error handling, minimal documented `unsafe`, invalid-state prevention and focused
regression tests. These rules MUST remain conditional on project conventions and gates and MUST NOT
add a tool, dependency, always-on section or mandatory project-wide command sequence.

#### Scenario: Agent chooses a focused check

- **WHEN** an edit touches tests, benches, examples or another target boundary
- **THEN** the skill advises selecting that target or using `cargo check -p CRATE --all-targets`
- **AND** an exact single-test run passes `--exact` after `--`

#### Scenario: Agent edits correctness-sensitive Rust

- **WHEN** the agent changes ownership, error paths, unsafe code, state representation or tests
- **THEN** the skill provides the corresponding conditional rule

### Requirement: Rust Playbook Cargo reference

The Cargo reference SHALL cover supported feature combinations, build-script invalidation, scoped
compiler experiments and optional collection of all test-executable failures. Guidance MUST remain
conditional on the project's supported features and gates and MUST NOT require exhaustive feature
matrices or unconditional workspace rebuilds.

#### Scenario: Agent checks feature-gated or build-script behavior

- **WHEN** an edit affects feature flags, `build.rs` inputs or a compiler flag experiment
- **THEN** the cookbook directs the supported feature combinations, explicit rerun declarations and
  a scoped `cargo rustc` experiment rather than an unconditional workspace-wide rebuild

#### Scenario: Several test executables run

- **WHEN** one selected test executable fails and results from the others are still needed
- **THEN** the cookbook offers Cargo's `--no-fail-fast` without changing assertions inside a test

### Requirement: Rust Playbook standard-library mapping

The standard-library mapping SHALL recommend direct `write!` formatting for appending to an existing
`String`, SHALL NOT classify `force_mut` as non-forcing inspection, SHALL NOT claim
`Atomic::update` or `try_update` remove ordering parameters, and SHALL NOT recommend `NonZero`
ranges as stable.

#### Scenario: Reference mapping is applied

- **WHEN** an agent consults the standard-library replacement table
- **THEN** appending formatted text names `write!`, atomic closures retain their ordering
  parameters, only `get`/`get_mut` inspect without forcing, and the nightly-only `NonZero` range
  advice is absent

### Requirement: Rust Playbook compact assets

Packaged UTF-8 LF assets SHALL NOT exceed 9,500 bytes for `SKILL.md`, 16,000 bytes for
`cargo-workflows.md`, 9,000 bytes for `std-replacements.md` or 34,500 bytes in total. A test MUST
fail when any individual asset or the total exceeds its ceiling.

#### Scenario: Guidance growth is proposed

- **WHEN** an edit makes any packaged asset or the total exceed its ceiling
- **THEN** the provider test fails and requires consolidation or deletion first

#### Scenario: Updated assets stay smaller than baseline

- **WHEN** the Rust Playbook update is implemented
- **THEN** each asset and the total are smaller than the audited baseline

### Requirement: Rust Playbook adapter and documentation accuracy

The Rust skill provider SHALL return the packaged body followed by the adapter note, verified by
exact complete-content comparison. The plugin documentation SHALL state that the full setup enables
the row by default and that a profile override with `disabled: true` keeps the packaged skill absent
from the catalog.

#### Scenario: Adapter note is removed or changed

- **WHEN** the loaded content omits or alters any part of the adapter note
- **THEN** the provider test fails

#### Scenario: Profile disables the row

- **WHEN** a profile patch sets `dsh-studio-rust` to `disabled: true`
- **THEN** the documentation explains that the row is installed but the packaged skill is absent
  from the catalog
