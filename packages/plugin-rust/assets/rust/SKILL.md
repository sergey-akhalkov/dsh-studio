---
name: rust
description: >
  Rust playbook for Rust edits and reviews: preserve ownership and error-handling
  invariants, respect the project's MSRV, choose focused Cargo checks, and diagnose
  build, test and target-directory costs. Use for Rust work only.
---

# Rust playbook

Use this for Rust code changes, reviews and build-cost problems. The project's documented or CI
gates still decide when work is done; these rules shorten the path to them and keep new code current
without weakening them. When the project documents no gates, say so and use plain Cargo commands
instead of inventing a sequence.

Rust and Cargo behavior decays. This edition was edited on 2026-12-26; the standard-library mapping
remains a dated snapshot. Confirm version-sensitive details with `rustc --version`, `cargo --version`
and official documentation before relying on them. A mapping that contradicts the installed
toolchain is worse than no mapping.

## Gate every feature on the project's MSRV

- Read the workspace `Cargo.toml` for `edition`, `rust-version` and member overrides, plus
  `rust-toolchain.toml` when present; check `rustc --version` when the installed toolchain decides
  the answer.
- Use a stable feature only when the project's MSRV covers it. When a newer feature would clearly
  remove code, an allocation or a dependency, propose an explicit MSRV bump as its own decision and
  offer the MSRV-compatible fallback meanwhile.
- Raise `rust-version` deliberately, never as a side effect: read the compatibility notes of every
  skipped minor, expect new warning and deny lints, and finish the bump with the project's
  warning-as-error check and native tests on the new toolchain. Adopt new APIs in code you touch; a
  repository-wide rewrite needs its own change and rationale.
- Edition 2024 code can use let chains in `if` and `while`, `unsafe extern` blocks and
  `#[unsafe(...)]` attributes, and a workspace on that edition sets `resolver = "3"`. Do not use
  `static mut`; use atomics, `OnceLock`/`LazyLock` or `UnsafeCell`. Write `Iter<'_, T>` when the
  inputs use an anonymous lifetime.
- Before adding a dependency or hand-rolling logic, check the modern standard-library form. See
  [std replacements](references/std-replacements.md); the mapping is not a promise that this
  toolchain has every item, so compile it in the real crate before relying on it.

## Choose the narrowest sufficient command

Match the command to the current question; do not run a fixed format/check/clippy/test sequence after
every edit.

- Does it compile? `cargo check -p CRATE` — no codegen, no link.
- Check the targets you changed: use `--all-targets` when edits cross target boundaries, or select
  `--test NAME`, `--bench NAME` or `--example NAME`. A plain check does not cover every test-only
  configuration or run tests.
- Does one behavior hold? `cargo test -p CRATE FILTER`. Select an integration target with
  `--test NAME`; match one full test name with
  `cargo test -p CRATE --test NAME module::test_name -- --exact`. `--no-run` compiles selected tests
  without executing them.
- Lint or API risk the project gates on? `cargo clippy -p CRATE --all-targets -- -D warnings`.
- Do edits span members or a shared type? Widen `-p` to `--workspace` for that step.
- At the completion boundary? Run the project's full documented gates.

Keep `--locked` when a lockfile exists and use `--manifest-path PATH` outside the workspace root.
Package-scoped runs beat whole-workspace rebuilds; reserve broad runs for their required boundary.
Formatting belongs in the loop only where the project gates on it.

### Tests: serial targets, parallel functions

`cargo test` runs test executables serially, but libtest runs the `#[test]` functions inside one
binary in parallel. Two tests sharing a port, file, database or fixture directory can race; keep the
parallel default everywhere else. Where tests share a resource, use the project's verified locking
or scope serialization to the affected target or filter:
`cargo test -p CRATE FILTER -- --test-threads=1`. Doctests need explicit exclusivity evidence.
Details: [cargo workflows](references/cargo-workflows.md).

## Profiles: compact development, explicit full debugging

Use Cargo's build-performance recipe: `[profile.dev] debug = "line-tables-only"` and
`[profile.dev.package."*"] debug = false`, without weakening debug assertions, overflow checks or
test coverage. For a debugger, define a custom profile inheriting `dev` with full workspace and
dependency debug info, and re-enable `[profile.<name>.package."*"] debug = true`; parent package
overrides are inherited. A custom profile builds in its own target directory, so a debugging run
costs a rebuild. The TOML recipe and MSRV caveat are in
[cargo workflows](references/cargo-workflows.md).

## Incremental reuse, caches and target directories

- Keep incremental compilation for local edit loops. `CI` makes Cargo default it off; for packaging
  or a reproducible invocation pass `CARGO_INCREMENTAL=0` instead of changing the ambient setting or
  committed config. It drops incremental state without disabling ordinary unchanged-output reuse;
  measure the edit-loop trade-off before changing defaults.
- Optional tools come only after a matched measurement shows the remaining bottleneck and the
  platform check passes. sccache cannot cache incrementally compiled crates and needs incremental
  off; nextest runs each test in its own process and skips doctests, so keep `cargo test --doc` in
  the gates. Details: [cargo workflows](references/cargo-workflows.md).
- Locate every target and intermediate build root before attributing disk growth. Cargo's global
  cache self-cleans; target directories are removed only by explicit cleanup. Preview and scope it
  with `cargo clean -p CRATE --profile NAME --dry-run --verbose`. Retire only whole roots you own
  and have verified inactive, keep the active root warm, and never hand-delete fingerprint or
  incremental internals.

## Measure before claiming an improvement

Cold compilation, warm reuse, edit feedback and test execution are separate workloads with separate
bottlenecks. Compare before and after with the same toolchain, features, profile and target root
using wall or compiler time (`cargo build --timings`) and logical bytes under the target roots you
own. Keep raw numbers in local project storage and commit only the conclusion the project needs. A
suspected regression deserves one cause-driven confirmation before changing defaults.

## Preserve correctness while editing

- Accept borrowed inputs (`&str`, `&[T]`, `&Path`) when ownership is unnecessary. Before cloning to
  resolve a borrow error, inspect the borrow scope and ownership flow. Use `mem::take` when leaving
  a default value is valid; use `Cow` only when a real borrowed/owned split justifies it.
- Propagate recoverable errors with `?` and preserve useful context using the project's existing
  error conventions. Avoid `unwrap` for recoverable failures in library code; use `expect` only for
  an invariant, with a message explaining why it holds. Follow existing test conventions.
- Prefer safe code. Keep necessary unsafe operations in small explicit blocks and explain the actual
  preconditions in adjacent `SAFETY:` comments. Document callers' obligations for unsafe APIs.
  Edition 2024 warns by default about unsafe operations inside unsafe functions without explicit
  unsafe blocks. For unsafe-sensitive changes, consider focused Miri tests when the project supports
  its nightly toolchain; passing Miri is not a proof of soundness.
- Use newtypes or enums when they prevent a concrete invalid state. Prefer exhaustive matching for
  closed internal state machines; respect external non-exhaustive APIs.
- Add the smallest regression test that exercises the changed behavior. Put private unit-test
  helpers under `#[cfg(test)]`; integration tests exercise the public API.

## Fix cost in the manifest where possible

- Keep versions in `[workspace.dependencies]` and use `dep = { workspace = true }`; keep lints in
  `[workspace.lints]` with `[lints] workspace = true`. This is maintenance hygiene, not a measured
  build-cost improvement.
- Use `cargo tree -d` for duplicate versions, `cargo tree -i CRATE` to see why a dependency is
  present, and `cargo add`/`cargo remove` to keep manifests tight. Use
  `cargo update --precise VER -p CRATE` for minimal, reviewable bumps.
- Treat unused dependencies and features as evidence to check, not as automatic removals; confirm
  the consumers still build before deleting.
- Verify experiments with an `examples/` target or a temporary filtered test in the real crate so the
  experiment keeps the same toolchain, features and dependencies; remove or promote it afterwards.
- Nightly-only options (unstable `-Z` flags, alternative codegen backends) stay out of stable
  projects.

## Portability

Use the target project's documented commands, toolchain and limits; do not require tools specific to
the environment you were invoked from. State the platform your observations came from, because
platform support governs optional tools. Keep changes scoped and reversible for the project that
adopted them, and never edit global configuration or impose concurrency or cleanup policy on other
checkouts.
