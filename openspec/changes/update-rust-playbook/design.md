# Design

## Context

`@dsh-studio/plugin-rust` publishes one on-demand `rust` skill from a Host module and three packaged
Markdown assets. The audit of 2026-12-26 found no execution or packaging defect, but identified
content defects and a missing adapter-note assertion. The owner wants the displayed plugin renamed
to Rust Playbook and the playbook refreshed with the smallest set of high-leverage practices, without
growing the plugin.

An independent read-only Codex design pass inspected the three assets and proposed the rename scope,
corrections, selected additions, tests and strict byte ceilings below.

## Goals / Non-Goals

**Goals**

- Present one clear displayed name, Rust Playbook, everywhere a user selects or reads about the
  plugin.
- Correct every confirmed guidance defect and test gap from the audit.
- Add a compact set of rules that materially reduce failed edits and wasted Cargo runs.
- Keep total packaged guidance smaller than today by moving repeated detail out of the main skill
  and consolidating the cookbook.

**Non-Goals**

- Rename the package, row id, skill name, provider, rank, asset paths or exported module.
- Add runtime code, tools, dependencies, always-on prompt text, a new skill or a new reference file.
- Pin Rust or Cargo release numbers as current facts or claim unverified compilation.
- Add exhaustive Rust tutorials, async guidance, API catalogue expansion or productivity promises.

## Decisions

### 1. Display-only rename with stable identifiers

`locale/en.json` `meta.title` becomes `Rust Playbook`. The package description, README row/link,
`docs/rust.md`, `packages/setup/defaults.yml` guidance label and Host comment use the same displayed
name. `@dsh-studio/plugin-rust`, `dsh-studio-rust`, skill `rust`, provider `dsh-studio-rust`, rank
`600`, asset paths and file names stay unchanged.

This keeps every installed profile dependency, row override and project/user `rust` skill override
working without migration. The catalog identifies the skill by name `rust`; its description starts
with `Rust Playbook` so the model and user see the new identity where the catalog is rendered.

### 2. Correct the guidance at its source

- Replace the ambiguous `--exact` listing with a complete command:
  `cargo test -p CRATE --test NAME module::test_name -- --exact`.
- Replace the inline-format row with direct append guidance:
  `write!(&mut output, "{x}")` using `std::fmt::Write`, handling the result; inline format arguments
  alone do not remove the intermediate `String`.
- Describe `Atomic::update` and `Atomic::try_update` by conditional versus unconditional closure
  return. Both still take `set_order` and `fetch_order`, and the closure may run repeatedly.
- Keep only `get`/`get_mut` as non-forcing inspection. `force_mut` initializes before returning
  mutable access.
- Delete the `NonZero` range row. Stable Rust documentation still marks the needed `Step`
  implementation nightly-only.
- Match the full loaded skill content against `skillAsset + expectedAdapterNote` in the test.
- State in `docs/rust.md` that the setup enables the row by default and a profile
  `disabled: true` override keeps it inactive.

### 3. Add only high-leverage editing rules

The main skill adds a compact `Preserve correctness while editing` section:

- Borrow `&str`, `&[T]` and `&Path` when ownership is unnecessary; inspect borrow scope before
  cloning; use `mem::take` only when a default is valid, and `Cow` only for a real borrowed/owned
  split.
- Propagate recoverable errors with `?`; follow the project's error conventions; avoid `unwrap` for
  recoverable library failures; use `expect` only for an invariant with an explanatory message.
- Prefer safe code; keep necessary unsafe in small explicit blocks with adjacent `SAFETY:`
  preconditions and documented caller obligations. Edition 2024 warns by default about unsafe
  operations in unsafe functions without explicit blocks. Focused Miri runs are optional when the
  project supports nightly and are not a soundness proof.
- Use newtypes or enums for concrete invalid states and exhaustive matching for closed internal
  state machines, while respecting external non-exhaustive APIs.
- Add the smallest regression test for the changed behavior; private unit helpers live under
  `#[cfg(test)]`, integration tests exercise the public API.

Command selection adds target-aware checks: `--all-targets` when edits cross target boundaries, or
`--test NAME`, `--bench NAME`, `--example NAME`; a plain check does not cover every test-only
configuration or run tests.

The Cargo cookbook adds:

- `--no-fail-fast` to collect results from all selected test executables after one fails.
- Supported feature combinations, including `--no-default-features` and relevant `--features`, with
  additive feature design; `--all-features` does not exercise disabled-feature paths.
- Build-script `cargo:rerun-if-changed=PATH` and `cargo:rerun-if-env-changed=NAME` declarations for
  actual inputs, with the stale-output and unnecessary-rerun costs.
- Scoped compiler experiments through `cargo rustc -p CRATE --lib -- ...`, noting that `RUSTFLAGS`
  changes are build-input changes and the scoped arguments do not apply to dependencies.

The full debugging-profile TOML moves to the cookbook; the skill keeps the decision rule and links
there. Repeated sccache, nextest, target-cleanup and measurement details are reduced to decisions
and links, preserving all scoped-cleanup, active-root, doctest and required-gate safety rules.

### 4. Strict size ceilings force deletion before addition

Asset byte sizes use UTF-8 LF bytes including frontmatter:

| Asset | Before | Ceiling |
| --- | ---: | ---: |
| `SKILL.md` | 9,654 | 9,500 |
| `cargo-workflows.md` | 16,169 | 16,000 |
| `std-replacements.md` | 9,078 | 9,000 |
| Total | 34,901 | 34,500 |

The implementation must be smaller than the audited baseline in each asset and in total. A
table-driven test enforces the ceilings. No third reference or new asset is added.

### 5. Focused tests, no new harness

The existing fake-context provider tests remain. The adapter-note test compares the complete loaded
content to `skillAsset` plus an independently written adapter-note literal. A market metadata test
checks the displayed title and description, and one table-driven budget test checks the three
ceilings and total. No real-registry fixture is added because runtime code is unchanged.

### 6. Generated output and validation

Handwritten sources change, then `pnpm build` regenerates `lib/**` and `pnpm gen` regenerates package
and setup/vendored copies. `pnpm gen:check`, `pnpm validate:repo`, package tests, lint/typecheck and
the affected-module gate must pass. No dependency or lockfile change is expected.

## Risks / Trade-offs

- The byte ceilings are tight. Any later wording growth must delete or consolidate equivalent text
  first. This is intentional to prevent documentation bloat.
- Moving detailed profile and cache recipes to the cookbook means an agent must follow the on-demand
  reference for depth. The main skill keeps the default decision and safety boundaries.
- Rust examples are documentation-verified, not compiled: no `rustc` or `cargo` is installed on this
  machine. The audit already flagged this limit and the skill retains its date and toolchain-check
  caveats.
- Error, ownership and unsafe rules are conditional engineering judgment, not absolute bans on
  cloning, panics or dependencies. The wording preserves project conventions and existing gates.

## Acceptance

- All three assets are within their individual and total byte ceilings and smaller than baseline.
- All seven audit corrections are present; stable identifiers are unchanged.
- Target-aware commands, correctness rules and Cargo tricks are present without new runtime or
  always-on behavior.
- Exact adapter-note, displayed-title and budget tests pass with the existing provider tests.
- Docs, README, locale, package description and setup guidance label agree on `Rust Playbook`.
- Generated output is reproducible and the affected-module gate passes before release.
