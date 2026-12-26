# Tasks

## 1. Guidance content, identity and tests (owns `packages/plugin-rust/assets/rust/**`, `packages/plugin-rust/src/host/index.ts`, `packages/plugin-rust/test/skill-provider.test.ts`, `packages/plugin-rust/locale/en.json`, `packages/plugin-rust/package.json`, `docs/rust.md`, `README.md`, `packages/setup/defaults.yml`)

- [ ] 1.1 Update the three Rust guidance assets: rename the heading and catalog description to Rust Playbook, correct every confirmed audit defect, add the selected correctness and Cargo rules, and consolidate repeated build-cost detail so each asset and the total stay within the approved ceilings and smaller than the audited baseline. Verify the exact sizes with a byte count.
- [ ] 1.2 Rename the displayed plugin metadata, docs, README entry and guidance label to Rust Playbook while preserving stable package, row, skill, provider, rank and asset identifiers. Strengthen the provider tests to compare the complete body plus adapter note, assert the displayed title and description, and enforce the three asset ceilings and total.

## 2. Generated setup and verification (serial, owns `packages/plugin-rust/lib/**`, `packages/setup/**`, `.tmp/**`)

- [ ] 2.1 Regenerate `packages/plugin-rust/lib/**` with `pnpm build` and setup/vendored output with `pnpm gen`; run the Rust provider tests, touched-file lint, package typecheck, `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition` and the affected-module gate. Verify generated drift is reproducible, no unrelated files are changed, and the guided examples remain documentation-verified because `rustc` and `cargo` are unavailable.
