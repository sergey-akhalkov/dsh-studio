# Proposal

## Why

Sessions need dependable access to OneDev through its official `tod` CLI, including automatic
installation and updates, installed-command discovery, authentication diagnostics, and bounded
execution.

The existing GitHub CLI plugin provides the required integration pattern. This change applies
that pattern to tod, adapting runtime acquisition, configuration, help discovery, and command
classification to the official CLI.

## What Changes

- Add the Host-only `@dsh-studio/plugin-onedev-cli` package at
  `packages/plugin-onedev-cli`, with row `dsh-studio-onedev-cli`.
- Manage a private tod runtime using official stable tags, platform binaries, SHA-256 checksums,
  bounded version probes, atomic activation, shared-cache locking, leases, and retained versions.
- Prefer the managed executable and support owned process PATH integration without changing
  system installations or persistent user PATH.
- Use only the owner's `~/.config/tod/config`: clear inherited `ONEDEV_*` variables and pin
  child `XDG_CONFIG_HOME` to the owner's `.config` directory.
- Expose exactly `tod_status`, `tod_help`, and `tod_run`.
- Return sanitized authentication diagnostics and owner-terminal `tod config set` instructions.
- Apply `writePolicy: allow | ask | deny`, conservative static command classification,
  unconditional runner exclusions for `config` and `download`, and DSH confinement.
- Provide short visible-tool guidance and an on-demand `onedev-cli` skill.
- Enable the setup row with automatic installation and updates, six-hour refresh,
  process PATH integration, and `writePolicy: allow`.
- Reproduce and verify the full-lifecycle multi-session load scenario: simultaneous
  status/help/run calls, shared refresh, cancellation, replacement/disposal, and a second active
  owner, without leaked tools, handlers, timers, children, leases, or PATH contributions.

## Capabilities

### New Capabilities

- `onedev-cli`: managed official tod availability, config-only authentication diagnostics and
  onboarding, installed-command discovery, bounded argv execution, and workflow guidance.

### Modified Capabilities

None. Setup composition gains a plugin row without changing existing plugin contracts.

## Impact

The implementation touches:

- `packages/plugin-onedev-cli/**`: manifest, Host modules, fragment, metadata, icon, skill, and tests.
- Root TypeScript references, the workspace lockfile, and `packages/setup/defaults.yml`.
- Generated plugin patches, built output, setup manifest/patch, and vendored publishable files.
- `README.md`, `docs/plugins.md`, and `docs/install.md`.

The package follows current shared-version and DSH-engine rules and adds no runtime npm
dependency or install-time script.

No Client half, settings page, route, MCP server, persistent external-terminal PATH changes,
release, push, or live rollout is included. Implementation and verification remain pending.
