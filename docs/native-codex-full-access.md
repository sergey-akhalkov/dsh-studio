# Native Codex subagent: opt-in full access

The stock `@deepseek-ai/dsh-subagent-codex` bundle (the **Codex subagent** entry in the
**Plugins** page) registers the `subagent-codex` row, the `codex` subagent provider, and the
`subagent_codex` tool. Its `permissionMode` row option controls the Codex approval and sandbox
fields used for every thread started by that provider instance. The plugin default is `never`;
`dangerously-bypass-approvals-and-sandbox` is the stock plugin's explicit full-access mode:

| `permissionMode`                           | Native Codex behavior                                        |
| ------------------------------------------ | ------------------------------------------------------------ |
| `never` (default)                          | Never ask for approval; Codex's native sandbox still applies |
| `approve-for-me`                           | Auto-review approvals; workspace-write sandbox               |
| `dangerously-bypass-approvals-and-sandbox` | `approvalPolicy: never` and `sandbox: danger-full-access`    |

This repository stores the owner's opt-in choice as a profile-patch fragment:
[`native-codex-full-access.cordis.patch.yml`](presets/native-codex-full-access.cordis.patch.yml).
It contains only the `subagent-codex` row override:

```yaml
- id: subagent-codex
  config:
    permissionMode: dangerously-bypass-approvals-and-sandbox
```

## Not applied automatically

The preset is not referenced by `install.ps1`, `packages/setup/defaults.yml`, `pnpm gen`, any
bundle patch, or the `@dsh-studio/setup` package. The installer installs and enables the stock
`@deepseek-ai/dsh-subagent-codex` registry bundle, but it does not apply this full-access fragment.
Installing or updating dsh-studio on another PC therefore keeps the native plugin default `never`
until the owner explicitly applies this fragment (or otherwise writes the profile override) there.

## Apply on one PC

1. Install and enable **Codex subagent** (`@deepseek-ai/dsh-subagent-codex`). The one-command
   installer does this; on a manually installed profile, enable it from the **Plugins** page. The
   native plugin is independent of the dsh-studio setup bundle.
2. Open the target profile's `cordis.patch.yml` (for the default desktop profile,
   `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`) and add the `- id: subagent-codex`
   entry above. If that file already overrides `subagent-codex`, add
   `permissionMode: dangerously-bypass-approvals-and-sandbox` inside its existing `config` object
   instead; do not add a second entry for the same row.
3. Restart DeepSeek Harness, or otherwise reload the profile, so the Host composes the updated
   profile patch. `permissionMode` is an ordinary config value, not a live setting.
4. Verify the **Codex subagent** plugin is enabled and run a small `subagent_codex` task that writes
   a marker file; a full-access run can write it, while the default sandbox may refuse.

A profile config entry replaces that row's whole `config` object. The fragment leaves
`providerName`, `model`, `env`, and `disposeGraceMs` unset, so their schema defaults (`codex`, native
model selection, `{}`, and `3000`) apply. If the profile needs any of those values, keep them beside
`permissionMode` in the same `config` object.

## Revert

Remove the `subagent-codex` override (or set `permissionMode: never`) in that profile's
`cordis.patch.yml`, then restart or reload. The native provider's default requires no approval
prompt and keeps Codex's native sandbox.

## Risk

`dangerously-bypass-approvals-and-sandbox` lets every native Codex thread from that provider
instance edit files and run commands with the user's OS privileges. Codex approvals and the Codex
sandbox are disabled, and DSH's own file-policy presets do not extend inside Codex. This mode does
not grant OS administrator rights. Apply it only on a machine where the owner deliberately wants
that behavior for all `subagent_codex` delegations.
