# Proposal

## Why

The Rust plugin is useful but is presented as a generic "Rust" skill. Its audit found four
misleading or incomplete recommendations in the on-demand guidance, a test that does not verify
the adapter note it names, and documentation that omits local profile disabling. Agents also still
need a few high-leverage editing rules that are missing from the playbook: target-aware checks,
ownership and error-handling discipline, minimal unsafe code, regression-test placement, conditional
feature checks, build-script invalidation, and scoped compiler experiments.

The owner asked to rename the plugin's displayed identity to **Rust Playbook**, actualize the
playbook with the most critical practices without bloating it, and design the change together with
Codex. Codex reviewed the current assets and proposed the scope and wording used by this change.

## What Changes

- The bundle SHALL present the displayed title `Rust Playbook` in its market metadata, documentation,
  README row, package description and guidance label while retaining the stable package
  `@dsh-studio/plugin-rust`, row `dsh-studio-rust`, skill `rust`, provider, rank and asset paths.
- The guidance SHALL correct the `--exact` example, the `write!` replacement for `format!` plus
  `push_str`, the `Atomic::update`/`try_update` description, the `force_mut` classification, and
  SHALL remove the nightly-only `NonZero` range recommendation.
- The skill body SHALL add conditional rules for target-aware Cargo checks, borrow and ownership
  choices, recoverable errors and invariants, minimal `unsafe` with `SAFETY:` obligations, API
  design that prevents invalid states, and regression-test placement.
- The Cargo cookbook SHALL add `--no-fail-fast`, supported feature-combination checks, build-script
  rerun declarations, and scoped `cargo rustc` experiments while consolidating duplicate build-cost
  explanations.
- The assets SHALL stay on demand and SHALL NOT grow: ceilings are 9,500 bytes for `SKILL.md`,
  16,000 for `cargo-workflows.md`, 9,000 for `std-replacements.md`, and 34,500 in total.
- Tests SHALL verify exact loaded content including the adapter note, the displayed title, and the
  byte budgets. Documentation SHALL state that the full setup enables the row by default and that a
  profile `disabled: true` override keeps it inactive.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-guidance` adds the Rust Playbook displayed identity and the compact, corrected guidance
  contract for the existing on-demand `rust` skill.

## Impact

Updates the three existing guidance assets, the Host description and adapter note, market metadata,
package description, provider tests, `docs/rust.md`, the README row and link, the setup guidance
label in `packages/setup/defaults.yml`, and generated `lib` and setup/vendor output. No new package,
runtime behavior, dependency, tool, always-on prompt contribution or client code is added. Existing
profile overrides and local `rust` skill precedence remain valid without migration.
