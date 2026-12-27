# Proposal

## Why

OneDev CLI has no native Configure page for entering a server URL and access token.
Owners currently need terminal configuration before using authenticated commands.
The Telegram plugin demonstrates the native settings workflow owners expect.

## What Changes

- Add a native OneDev CLI Configure page with server URL, write-only personal access
  token, optional trust-certs file path, Save/Discard controls, and English/Russian text.
- Register the page for both setup and standalone plugin rows.
- Export a Host schema covering existing options and three new volatile fields:
  `serverUrl`, `accessToken`, and `trustCertsFile`.
- Persist owner-entered settings through the native configuration form in the
  machine-local plugin row; mark the token as secret.
- Apply saved settings to every plugin-owned tod child through explicit
  `ONEDEV_SERVER_URL`, `ONEDEV_ACCESS_TOKEN`, and `ONEDEV_TRUST_CERTS_FILE` overrides.
- Continue removing inherited `ONEDEV_*` variables case-insensitively and pinning
  `XDG_CONFIG_HOME`; retain `~/.config/tod/config` as the per-field fallback.
- Apply volatile changes without restarting the Host or plugin.
- Extend sanitized credential-source reporting with `plugin-settings` and make
  native settings the primary onboarding path.
- Ship the Client bundle and schema dependency; update tests, guidance, documentation,
  and generated publishable assets.

The existing `Config-only child environment` requirement is intentionally broadened
to permit owner-saved plugin settings. Its title remains stable for delta matching.
The prohibition on credential persistence is narrowed to permit native machine-local
secret configuration, without permitting credentials in diagnostics or tool results.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `onedev-cli`: native configuration, live owner-controlled authentication overrides,
  accurate credential-source reporting, settings-first onboarding, and mixed
  Host+Client packaging.

## Impact

Affected handwritten files include:

- `packages/plugin-onedev-cli/package.json`
- `packages/plugin-onedev-cli/src/host/**`
- New `packages/plugin-onedev-cli/src/client/**`
- `packages/plugin-onedev-cli/test/**`
- `packages/plugin-onedev-cli/assets/onedev-cli/SKILL.md`
- The workspace lockfile
- `README.md`, `docs/plugins.md`, and `docs/install.md`

Build and generation commands SHALL produce the Client bundle and updated setup
vendoring. Existing setup defaults SHALL remain unchanged and contain no credentials.

Managed runtime acquisition, PATH ownership, tool names and arguments, confinement,
command exclusions, write policy, and approval behavior remain unchanged.
This change does not modify `tools/pre-execute`, tool-result, or agent lifecycle
handlers. Existing full-lifecycle multi-session coverage remains applicable.

Scope is local implementation and validation. No release, push, live profile change,
Host restart, or rollout is included.
