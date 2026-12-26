# Design

## Context

`@dsh-studio/plugin-ponytail` registers the `ponytail` skill on demand and, by default, an always-on
system-prompt section named `dsh-studio:ponytail`. The section currently carries the compact upstream
`AGENTS.md` plus an adapter footer; the skill provider carries the full upstream `SKILL.md` plus an
adapter note. The full skill is 3,496 bytes, the compact ruleset 2,721 bytes, and the core rules block
from `Before you write` through `Never cut` is identical. The full file adds YAML metadata, the
session-activation line, and the `lite`/`full`/`ultra` table, where `full` is marked as the default.

DSH assembles the active system-prompt sections before a step. Ordinary requests append only changed
instructions; after context compaction the next request receives a rebuilt system head from the active
sections. An on-demand skill result is ordinary retained history and can be summarized or pruned.

## Goals / Non-Goals

**Goals:**

- Keep the full pinned Ponytail prompt in effect by default whenever the plugin row is active,
  including after context compaction.
- Make the default level explicit: `full`, as in the upstream table.
- Preserve the on-demand skill, the `alwaysOn: false` opt-out, and local skill precedence.

**Non-Goals:**

- Loading the full body only when a file edit is about to happen.
- Persisted level switching or a new DSH command.
- Tracking compaction, snapshotting responses, or adding a tool guard.
- Refreshing the upstream pin or shipping any other upstream component.

## Decisions

### D1. The always-on section carries the full `SKILL.md`

`registerAlwaysOnRuleset` reads the already vendored `SKILL.md` instead of `AGENTS.md` and keeps the
same section name, order, literal interpolation setting, footer construction, and configuration
branch. The vendored `AGENTS.md` remains pinned, shipped, and provenance-checked because it is part of
the upstream asset set; it is not read at runtime. The on-demand provider keeps loading the same
`SKILL.md` plus its adapter note. If the model or user also invokes the skill while always-on is
active, the text appears once in the system prompt and once in the loaded skill content; that is an
accepted one-time duplication.

### D2. No hook or compaction state

DSH restores the full active system head after compaction, so the always-on section needs no
compaction event subscription. A `tools/pre-execute` or `ctx.tools.guard` hook could only deny an
already-formed edit call; it would need a per-response snapshot of whether the full prompt was in the
input, invalidation on compaction and pruning, separate handling for shell/MCP writers and parallel
calls, and one extra model turn. All of that is more code and weaker coverage than the one-line
system-prompt change. The cost difference is small: relative to the compact section, the full prompt
adds 775 bytes plus the unchanged footer, roughly 0.2k tokens per model step (about 0.9k instead of
0.7k; a rough estimate, not a tokenizer measurement).

### D3. `full` stays the default level and is stated in adapter text

The upstream `SKILL.md` already marks `full` as the default. The adapter footer and skill note state
that `full` is the default, that `lite` and `ultra` are requested in words, and that this adapter
keeps no level state. The DSH `/ponytail` skill gesture may load the skill as before, but no new mode
state is introduced. `stop ponytail` and `normal mode` remain prompt-level suspension guidance.

### D4. Opt-out and local precedence are unchanged

`alwaysOn: false` skips only the system-prompt section, so the full body is loaded only on explicit
skill invocation. Disabling the row still removes both contributions. A project or user skill named
`ponytail` still outranks the packaged catalog entry; the packaged always-on section remains governed
by the row configuration.

## Risks / Trade-offs

- Every active-row model step carries roughly 0.2k more tokens than before; token counts are
  approximate and vary by model tokenizer.
- The always-on prompt is unconditional, not conditional on editing. This is deliberate: it is what
  makes the guarantee cover all tools and compaction without state.
- Existing documentation cites the compact prompt's byte and token budget; those references must be
  updated in the same change.

## Migration Plan

No configuration or data migration is required. Existing `alwaysOn: true`/omitted configurations
receive the full prompt on the next session assembly; `alwaysOn: false` and disabled rows behave as
before. Reverting the commit restores the compact always-on prompt. Users who prefer no always-on
section can set `alwaysOn: false` and invoke the skill on demand.

## Open Questions

None.
