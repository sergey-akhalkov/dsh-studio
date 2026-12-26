# Tasks

Single lane: the host change, provider test, generated vendored setup copy, documentation, and spec
delta share the same plugin package and generated outputs.

## 1. Full skill as the always-on Ponytail prompt (owns `packages/plugin-ponytail/`, `packages/setup/node_modules/@dsh-studio/plugin-ponytail/`, `docs/ponytail.md`, `docs/install.md`, `docs/principles.md`, `docs/rtk.md`, `docs/serena.md`, `README.md`, `openspec/changes/always-on-full-ponytail/`)

- [x] 1.1 Register the full vendored `SKILL.md` as the default-on `dsh-studio:ponytail` system-prompt section; keep the section name and order, footer, `alwaysOn: false`, and on-demand provider; make adapter text state that `full` is the default and levels are words with no persisted state. Verify with the focused provider test that the section starts with the full skill bytes, includes the levels table and footer, and opt-out keeps only the skill.
- [x] 1.2 Update user and display documentation for the full skill, default `full` level, compaction persistence, and ~0.9k token cost; revise the `packaged-skills` delta requirements for default-on full skill and catalog-only opt-out.
- [x] 1.3 Build and regenerate the vendored setup output; run the focused Ponytail provider/provenance tests, `pnpm typecheck`, Biome on touched files, `openspec validate always-on-full-ponytail --strict`, `pnpm gen:check`, and `pnpm validate:repo`; commit and push to `main`.
