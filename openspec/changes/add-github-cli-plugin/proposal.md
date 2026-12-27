# Proposal

## Why

GitHub is a central part of the owner's workflow. Sessions need a reliably available, current
GitHub CLI, clear authentication onboarding, and discoverable access to its capabilities without
guessing command flags or depending on an unmanaged machine installation.

Existing solutions cover parts of this need: CLI installation, a model-facing command bridge, or
curated GitHub API tools. None of the reviewed solutions combines a verified managed runtime,
existing GitHub CLI authentication, and discovery of the full installed CLI for this setup.

This is a design-only change. It defines the proposed behavior and implementation plan; it ships
no runtime package, changes no installed configuration, and makes no implementation or validation
completion claim. All implementation tasks remain unchecked.

## What Changes

- Design the Host-only `@dsh-studio/plugin-github-cli` package at
  `packages/plugin-github-cli`, with row `dsh-studio-github-cli`.
- Manage a private, checksum-verified GitHub CLI runtime using official `cli/cli` releases,
  atomic activation, retained working versions, shared-cache locking, and background updates.
- Prefer the managed executable for tools and prepend its directory to the DSH process PATH
  while active. Preserve existing system installations and external-terminal PATH settings.
- Reuse GitHub CLI authentication and offer an owner-run browser-login command without exposing
  credentials to the model.
- Expose exactly three tools: `gh_status`, `gh_help`, and `gh_run`.
- Provide short visible-tool guidance and an on-demand `github-cli` skill with a capability map
  and practical workflows.
- Define explicit `writePolicy: allow | ask | deny`, with `allow` in setup defaults, credential
  exclusions, bounded execution, and DSH confinement.
- Plan a full-lifecycle multi-session test: concurrent tool calls, shared runtime refresh,
  cancellation, plugin replacement, and disposal without leaked handlers or PATH entries.

## Capabilities

### New Capabilities

- `github-cli`: managed GitHub CLI availability, authentication diagnostics and onboarding,
  installed-command discovery, bounded argv execution, and session-facing usage guidance.

### Modified Capabilities

None. Future implementation adds setup composition entries but does not change the documented
contracts of existing plugins.

## Impact

Future implementation will touch:

- `packages/plugin-github-cli/**`: manifest, Host code, fragment, metadata, icon, skill, and tests.
- `tsconfig.json`, `pnpm-lock.yaml`, and `packages/setup/defaults.yml`.
- Generated plugin patches, built output, setup manifest/patch, and vendored publishable files,
  produced through the repository generators and build.
- `README.md`, `docs/plugins.md`, and `docs/install.md`.

Existing issue-triage, session-retro, and backlog consumers that invoke `gh` directly may benefit
from the process PATH. Their code and authorization behavior are outside this change.

No Client half, settings page, route, or MCP server is proposed. Main-spec synchronization and
archive follow implementation; this design-only pass leaves `openspec/specs/` unchanged.
