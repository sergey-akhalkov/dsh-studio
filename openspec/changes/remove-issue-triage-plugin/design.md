# Design

## Context

The setup generator discovers every repository plugin package, composes its fragment, declares its
runtime dependencies in the setup manifest, and vendors its publishable files. The issue-triage
plugin is a Host-only bundle that registers one on-demand skill backed by a bundled `SKILL.md`. Its
draft convention under `.dsh/issue-triage/drafts/<name>/interface.md` is also the only input the
design mockup checker reads as an approved original.

## Goals / Non-Goals

**Goals**

- Remove every live package, generated artifact, configuration reference, documentation row, test,
  and requirement owned by the issue-triage plugin.
- Update live consumers so no code or guidance points to the removed skill or draft path.
- Keep setup generation, lockfile, profile snapshot, and composition validation reproducible without
  the plugin.

**Non-Goals**

- Removing a user's independently installed standalone copy of the plugin or editing a profile's
  `cordis.patch.yml`.
- Changing OpenSpec propose/apply behavior, the interface contract's journey-variant workflow, or
  GitHub CLI capabilities.
- Rewriting historical archives or release notes.

## Decisions

- Delete the workspace package and let `pnpm gen` prune its vendored setup copy, setup dependency,
  setup row, and bundle patch entry instead of hand-editing generated files.
- Drop the TypeScript project reference, desktop selection snapshot entry, and README table row, and
  refresh the lockfile.
- Replace the issue-triage composition assertions with an absence check for the removed row.
- Drop the draft record from the design mockup checker because no workflow writes
  `.dsh/issue-triage/drafts` after the plugin removal; the change's `mockups/README.md` remains the
  machine-readable record and the optional `source:` line still names the approved original.
- Reword the session-retro skill's exclusion line without the removed skill name.
- Retire the `issue-triage` capability through an OpenSpec delta with `retire_capabilities: true`;
  main-spec sync and archive follow the owner's post-merge archive step, not implementation.
- The change has no visible behavior: it removes a Host-only skill bundle and updates repository
  checks, documentation, specs and generated outputs, so final motion evidence is not applicable.

## Risks / Trade-offs

- Profiles that enabled issue-triage lose the skill; the row becomes inert after the setup update,
  and a rollback to a release that still ships the standalone plugin restores it.
- The design mockup check no longer validates pre-change drafts; approved mockups are still checked
  from the promoted change's `mockups/README.md` and its tracked copy.
