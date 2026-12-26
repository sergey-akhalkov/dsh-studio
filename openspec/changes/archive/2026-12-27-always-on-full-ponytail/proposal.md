# Proposal

## Why

The packaged Ponytail plugin currently puts only the compact upstream `AGENTS.md` in the always-on
system-prompt section and keeps the full `SKILL.md` on demand. In a long-lived session that loads the
skill once, context compaction can drop that tool result, and a model that never invokes the skill
never sees the full prompt's level table. The compact ruleset already contains the core engineering
guidance; the full prompt is only 775 bytes larger and also defines the `lite`, `full`, and `ultra`
levels.

## What Changes

- Replace the compact `AGENTS.md` text in the default-on `dsh-studio:ponytail` system-prompt section
  with the full pinned upstream `SKILL.md`, retaining the adapter footer.
- State explicitly in the adapter text that `full` is the default level and that levels are requested
  in words without persisted adapter state.
- Keep the on-demand `ponytail` skill and the `alwaysOn: false` opt-out unchanged: with `alwaysOn:
  false` the full body enters only on skill invocation.
- Revise the packaged-skills requirements and user documentation. Add no hook, compaction tracking,
  configuration option, dependency, or upstream pin change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `packaged-skills` — The default-on Ponytail prompt carries the full pinned `SKILL.md`, while the
  catalog remains on-demand and `alwaysOn: false` keeps the catalog-only prompt behavior.

## Impact

- The Ponytail host registration, its tests, generated build output, displayed description, and the
  vendored setup copy produced by `pnpm gen`.
- User-facing Ponytail, README, install, and prompt-budget documentation.
- A `packaged-skills` specification delta. No vendored prompt, provenance lock, upstream pin,
  dependency, DSH support range, or setup composition changes.
