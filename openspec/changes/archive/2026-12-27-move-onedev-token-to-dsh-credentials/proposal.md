# Proposal

## Why

OneDev CLI currently stores its access token in the plugin row configuration.
The owner wants to use the built-in DSH credentials service instead.

Moving the token to DSH credentials removes it from profile configuration and
provides a standard service interface. The shipped local provider still stores
plaintext in a private YAML file; this change does not add encryption.

## What Changes

- Store the token in the DSH credentials record
  `dsh-studio-onedev-cli/access-token` as an `api-key` record.
- Resolve credentials asynchronously for each plugin-owned child invocation.
- Keep server URL and trust-certs path as volatile plugin settings.
- Retain the hidden legacy token field for migration and compatibility fallback.
- Migrate an existing profile token without overwriting an existing record, then
  remove the unchanged legacy field through the native configuration editor.
- Add an authenticated, bounded Host endpoint for token presence and replacement.
- Save tokens from the native settings page through that endpoint, never through
  native form mutations.
- Preserve successful configuration saves when a subsequent token save fails.
- Report DSH credentials, legacy profile settings, and tod configuration as
  distinct token sources.
- Update tests, tool guidance, the skill, README, and installation/plugin docs.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `onedev-cli`: DSH credential storage, migration, authenticated token management,
  asynchronous child credential resolution, provenance, and partial-save recovery.

Existing requirement titles remain stable for delta matching. The fixed record
is shared by plugin instances using the same DSH credentials service; it is not
a per-row credential namespace.

## Impact

Affected handwritten areas:

- `packages/plugin-onedev-cli/src/host/**`
- `packages/plugin-onedev-cli/src/client/**`
- `packages/plugin-onedev-cli/test/**`
- `packages/plugin-onedev-cli/assets/onedev-cli/SKILL.md`
- `README.md`
- `docs/plugins.md`
- `docs/install.md`

Use local structural service interfaces where practical, without adding a
credentials package dependency. Build and generation commands will produce
publishable assets and setup vendoring.

Runtime acquisition, confinement, command classification, tool arguments, write
policy, and setup defaults remain unchanged. No credential defaults are added.

Verification covers migration ordering and races, route admission and body
limits, asynchronous propagation, source changes during authentication, partial
UI saves, redaction, and optional-service lifecycle cleanup.

## Non-goals

- Encryption at rest or an OS-keychain provider.
- Token deletion controls or per-server/per-row credential records.
- Changes to tod's fallback configuration format.
- Release, version bump, push, live profile changes, restart, or rollout.

This delivery contains artifact text only. Implementation and verification are
future work; the repository and live profile remain untouched.
