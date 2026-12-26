# Rust Playbook

The `@dsh-studio/plugin-rust` bundle packages the on-demand `rust` skill as **Rust Playbook**:
first-party guidance for safe Rust edits, MSRV-aware use of newer standard-library APIs, focused
Cargo checks, and diagnosis of slow builds, slow tests and a growing target directory. The displayed
title is `Rust Playbook`; the package name, row id `dsh-studio-rust` and skill name `rust` stay
stable, so existing profile overrides and local skill precedence keep working.

## What the plugin ships

One skill, `rust`, listed in the agent skill catalog. Its body covers the language and the Cargo side
in one place, so a session sees one catalog line instead of choosing between two skills for the same
edit. Two references ship beside it and are read only when the body points at them:
`cargo-workflows.md`, the full diagnosis cookbook, and `std-replacements.md`, the mapping from
hand-written patterns to newer standard-library APIs. The body adds concise editing rules for
ownership, errors, unsafe code, API design and regression tests, plus target-aware checks and
conditional feature, build-script and compiler-experiment guidance.

The bundle contributes nothing else: no always-on system-prompt text, no tool, and no client or
background behavior; its Host module only publishes the skill. Nothing changes in a session until
the skill is invoked.

## Prompt cost and compactness

The catalog lists only the skill name and description. The body and both references load on demand,
so the bundle costs nothing per model step beyond that one catalog line. There is no always-on text
to turn off. A test enforces ceilings of 9,500 bytes for `SKILL.md`, 16,000 for `cargo-workflows.md`,
9,000 for `std-replacements.md` and 34,500 bytes in total.

## Install

The full setup includes Rust Playbook and enables its row by default. A profile override setting
`dsh-studio-rust` to `disabled: true` keeps it disabled; while disabled, its packaged skill is absent
from the catalog. To install only this plugin, use its entry in the Discover tab, or install a
commit-pinned git specification with the application fully quit:

```sh
dsh plugin --profile desktop add "git+https://github.com/sergey-akhalkov/dsh-studio.git#<commit>&path:/packages/plugin-rust"
```

Use either the full setup or this plugin, never both: installing both mounts the same bundle twice.

## Precedence and overrides

The skill name is `rust`. A project or user skill with the same name (for example a workspace
`.dsh/skills/rust/SKILL.md`) takes precedence over the packaged one, so a local copy overrides it
without uninstalling the plugin.

## Remove the plugin

Disable the bundle's row in the profile's `cordis.patch.yml` or uninstall the plugin bundle. Either
removes the skill; no other configuration changes.
