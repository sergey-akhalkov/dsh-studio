# Design

## Context

The OneDev CLI plugin currently has only a Host half. Its executor removes inherited
`ONEDEV_*` variables and pins `XDG_CONFIG_HOME`, leaving the conventional tod
configuration file as the sole authentication source.

Native DSH plugin settings expose volatile schema fields. Secret fields are redacted
from form state and exports. A custom `plugins.row.config` page receives native form
state and submits revision-checked mutations.

The Telegram plugin supplies the repository pattern for Client registration,
localized settings, write-only token handling, and volatile configuration.

## Goals / Non-Goals

### Goals

- Let owners configure OneDev through Settings → Plugins → OneDev CLI.
- Preserve write-only token behavior and native secret redaction.
- Apply saved values to subsequent plugin-owned child calls without restarting.
- Preserve conventional tod configuration as a per-field fallback.
- Keep diagnostics truthful about effective settings and token storage.
- Ship equivalent settings behavior through setup and standalone installations.

### Non-Goals

- Change managed runtime acquisition, PATH ownership, policy, or confinement.
- Add tools, model-supplied environment overrides, or interactive configuration tools.
- Copy settings into the tod configuration file.
- Add a token retrieval or token deletion control.
- Introduce a separate settings route, credential store, or encryption mechanism.
- Release, push, or modify a live profile.

## Decisions

### 1. Use the native plugin configuration contract

Add a Client half with a settings component and pure draft, validation, and mutation
helpers, following the Telegram implementation and existing UI tokens.

Register `plugins.row.config` for:

- `@dsh-studio/setup#dsh-studio-onedev-cli`
- `@dsh-studio/plugin-onedev-cli#dsh-studio-onedev-cli`

Register English and Russian locale dictionaries. The page SHALL provide:

- OneDev server URL.
- Personal access token as a password input.
- Optional trust-certs file path.
- Save and Discard controls.
- Loading, read-only, validation, saving, success, and failure feedback.
- Help explaining blank-token preservation, per-field config-file fallback,
  and application to subsequent calls without a restart.

The token draft SHALL always begin empty. Existing secret values or redaction
placeholders MUST NOT populate it.

Mutations SHALL use `form.mutate(ops, expectedRevision)`. Save SHALL be unavailable
while the form is not ready, is read-only, has invalid input, has no changes, or is
already saving. Discard SHALL restore current projected non-secret values and clear
the token draft without sending mutations.

A stale revision or failed mutation SHALL show an error without claiming success
or silently retrying an overwrite. Successful saving SHALL clear the token draft.
An external revision update MUST NOT silently overwrite a dirty draft.

### 2. Export a complete Host schema

Export `Config` from the Host entry point using `@deepseek-ai/schemastery`.
Preserve existing validation and defaults for:

`autoInstall`, `autoUpdate`, `refreshHours`, `executable`, `cacheDir`, `pathMode`,
`writePolicy`, `timeoutMs`, and `maxOutputBytes`.

Add optional volatile strings:

- `serverUrl`
- `accessToken`, with `role('secret')`
- `trustCertsFile`

Existing operational fields SHALL retain their ordinary configuration semantics.
The Client SHALL mutate only the three authentication fields and MUST NOT replace
the entire configuration object.

Host handling SHALL support native volatile references through `.get()` and plain
values used by tests or direct initialization. Validation errors MUST NOT echo secret
input.

### 3. Define field semantics explicitly

A blank server URL or trust-certs path SHALL remove that field's override through an
unset operation. A nonblank value SHALL produce a set operation when changed.

An empty token draft SHALL produce no token operation. A nonempty token SHALL replace
the saved token. This page provides no token deletion operation.

Server URLs SHALL be validated as HTTP(S) origins without userinfo, non-root paths,
query strings, or fragments, matching the existing authentication projection.
Surrounding whitespace MAY be removed from URL and path inputs. Token contents
MUST NOT be silently trimmed or otherwise transformed; whitespace-only token input
SHALL be rejected.

Trust-certs is a Host filesystem path, not a browser upload. Empty input enables
fallback. Reject NUL and line breaks in submitted values; leave file accessibility
and certificate parsing to tod and report failures through sanitized diagnostics.

### 4. Resolve live settings at child invocation time

Keep static runtime configuration separate from live authentication settings.
Use a provider that reads current volatile references at each invocation boundary,
rather than resolving credentials once during `apply`.

For each plugin-owned tod child:

1. Copy the inherited environment.
2. Remove all inherited `ONEDEV_*` keys case-insensitively.
3. Pin child `XDG_CONFIG_HOME` to `homedir()/.config`.
4. Read the current owner-saved authentication settings.
5. Add nonblank saved values as `ONEDEV_SERVER_URL`, `ONEDEV_ACCESS_TOKEN`, and
   `ONEDEV_TRUST_CERTS_FILE`.
6. Spawn through the existing execution path.

This applies to configured/system/managed version probes, candidate verification,
help, authentication diagnostics, and run execution. Shared runtime services MUST
NOT capture one plugin instance's credentials for another instance.

Absent or blank saved fields SHALL leave their environment overrides absent so tod
can use the corresponding conventional config-file values. The plugin SHALL neither
modify the parent environment nor write `~/.config/tod/config`.

An already-running child retains its launch environment. A child started after a
successful save uses the new settings. No plugin restart, tool re-registration,
PATH change, or runtime reacquisition is required.

Authentication checks involving multiple subprocesses MUST avoid reporting a mixed
configuration as a verified result if settings change during the check. Detect such
a change and return a sanitized unknown state or perform a bounded fresh read-only
check; never replay a mutating command.

### 5. Report effective authentication without exposing secrets

Extend `credentialStorage` to:

- `plugin-settings`: a nonblank saved plugin token is the effective token.
- `tod-config`: no saved plugin token applies and fixed config diagnostics establish
  a fallback token.
- `none`: no effective token is established.

A server URL or trust-certs override alone MUST NOT change token provenance to
`plugin-settings`. Unreadable fallback configuration SHALL retain an unknown
authentication state and explain that token presence could not be established.

Fixed `tod config get` and `get-login-name` remain the authentication checks.
Projection SHALL combine known saved overrides with allowlisted fallback information;
it MUST NOT assume `config get` reports environment overrides in every CLI version.

Missing file settings MUST NOT cause an unauthenticated result when saved settings
supply the required values. Authentication still requires a successful fixed login
check with a usable login.

Return only existing allowlisted diagnostics and the extended storage category.
Never return tokens, masked tokens, raw configuration, raw trust-certs paths, or
authentication transcripts. Ensure output redaction also covers the saved plugin
token when a child echoes it in help, run output, or errors.

Storage messages SHALL distinguish native machine-local plugin configuration from
the conventional tod file. Secret form redaction MUST NOT be described as encryption
at rest. Saving SHALL not copy a token into the tod file or repository defaults.

### 6. Prefer settings onboarding and preserve terminal fallback

Tool guidance, the on-demand skill, README, and installation/plugin documentation
SHALL direct owners to Settings → Plugins → OneDev CLI first.

For unauthenticated or invalid state with a usable executable, retain `loginRequired`
and the correctly quoted owner-terminal `config set` command. Continue pinning XDG
config home and restoring its previous value in PowerShell instructions.

Explain that terminal configuration updates fallback values and cannot supersede a
saved plugin override. An invalid saved token must be replaced in native settings.
Never request a token in chat or run interactive configuration through `tod_run`.

### 7. Ship a mixed Host+Client package

Add the repository-compatible `@deepseek-ai/schemastery` dependency, currently
`~3.18.5`, and update the workspace lockfile.

Add:

- Export `./client` pointing to `./lib/client.js`.
- `lib/client.js` to publishable files.
- `dsh.client` with `platform: web`, `immediately: true`,
  `inject: ["@deepseek-ai/dsh-client-ui-plugin-manager"]`, and `external: []`.

Use repository build and generation commands for all generated files.
Keep shared package versions, DSH engine ranges, setup row defaults, and the absence
of install-time scripts unchanged.

## Risks / Trade-offs

- Native secret redaction protects the settings projection, not necessarily storage
  at rest. Documentation SHALL describe the actual machine-local storage boundary.
- Per-field fallback permits mixed settings sources. Diagnostics and help SHALL make
  token provenance and override precedence explicit.
- A saved token may otherwise leak if tod echoes it. Redaction tests SHALL cover
  stdout, stderr, failures, and status projections.
- Volatile values can change between authentication subprocesses. Checks SHALL avoid
  presenting results from inconsistent settings as verified authentication.
- Version probes can bypass the normal tool executor. Tests SHALL inventory and
  cover every plugin-owned tod spawn path.
- Shared runtime state must remain independent of instance-specific credentials.

## Validation Strategy

Use pure helper tests for draft construction, validation, set/unset operations,
blank-token preservation, Discard, and revision handling.

Test both Client slot keys and locale registrations, schema metadata, Host schema
export, volatile reference reads, and the generated Client loader wrapper.

Test environment sanitization and override precedence across every tod call path,
including absence, partial overrides, mixed-case inherited keys, live updates,
in-flight calls, and isolation between plugin instances.

Test authentication provenance, missing or unreadable fallback config, login failures,
settings changes during checks, truthful storage messages, and secret non-disclosure.

Existing policy and full-lifecycle multi-session coverage remains applicable because
this change does not modify `tools/pre-execute`, tool-result, or agent hooks.

After implementation inputs are stable, run build/generation, affected-module checks,
generated drift checks, and applicable setup validators. Do not write to a live
profile or perform a release.

## Implementation verification

Implemented and verified on 2026-12-27 in commit `724aa09d3e12f1111667fa7538a1bfc49d934f28`
on branch `add-onedev-cli-plugin`.

- `pnpm exec vitest run packages/plugin-onedev-cli/test`: 15 files, 125 tests passed.
- `pnpm verify:changed`: passed; static checks and 256 test files with 4427 passed,
  3 skipped.
- `pnpm gen:check`: 888 generated files match; `pnpm validate:repo`: 2007 files scanned,
  no problems.
- `pnpm validate:composition` and `pnpm validate:installer`: passed.
- `openspec validate add-onedev-cli-settings-ui --strict`: valid.
- `pnpm build`: 26 packages built and 7 Client bundles written.

Remaining limitations: native secret redaction is not encryption at rest; the terminal
fallback stores its token in the plaintext tod config file; no token retrieval or
deletion control was added. No release, push, live-profile rollout, or Host restart was
performed. UI behavior was verified through a component harness and the built Client
loader test, not through a live browser session.
