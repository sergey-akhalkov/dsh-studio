# Design

## Context

The plugin currently reads volatile authentication settings synchronously and
passes them to execution, runtime probes, resolver probes, and authentication
diagnostics. Its native settings page writes all three authentication fields
through revision-checked form mutations.

DSH 0.4.0-rc.1 provides an optional credentials service with record reads and
atomic mutation callbacks. Its default local provider persists plaintext in
`~/.dsh/.credentials.yaml`; owner-only permissions do not constitute encryption,
and the Windows mode check is skipped. No OS-keychain provider ships.

The existing settings page already maintains the latest successful form
revision. The split configuration/token save must preserve that behavior.

## Goals

- Move new token writes out of plugin row configuration.
- Preserve existing authentication during safe migration and service delays.
- Apply current credentials at every child launch without restarting the plugin.
- Keep tokens out of readback, diagnostics, logs, and generated artifacts.
- Make partial saves recoverable without stale form revisions.
- Preserve headless operation and existing tod per-field fallback.

## Non-goals

No encryption claim, OS-keychain integration, token deletion UI, credential
namespace expansion, release, push, live profile edit, restart, or rollout.

## Decisions

### 1. Credential record and service boundary

Use the fixed key `dsh-studio-onedev-cli/access-token` and record:

    { kind: 'api-key', key: '<token>' }

Both key segments satisfy DSH's record-key grammar. Plugin instances using the
same credentials service share this record, including setup and standalone
installations. Server URL and trust-certs path remain row-specific.

Define narrow structural interfaces for the methods actually used. Access
optional services through `ctx.get`, following the existing service helper.
Do not add a package dependency solely for service types.

Treat an incompatible or unusable existing record as a sanitized configuration
error. Do not overwrite it during migration or silently use a different token.

### 2. Resolution and asynchronous boundaries

Introduce a provider type returning `TodCredentialSettings` or a promise of it.
Extend settings with:

    accessTokenSource?: 'dsh-credentials' | 'plugin-settings'

An omitted source on an explicitly supplied token means `plugin-settings` for
compatibility with existing callers and test fixtures.

Resolve the token in this order:

1. A valid DSH credentials record.
2. A nonblank legacy row token when the record is absent or the service is
   unavailable.
3. No explicit token override, allowing tod configuration fallback.

A credentials service read failure is not record absence. Fail the affected
operation with a fixed, sanitized explanation instead of switching tokens.
Do not expose provider exception text, which might contain sensitive values.

Read the record for each actual child invocation; do not cache its token for
the lifetime of the plugin. Await resolution in executor environment creation,
runtime and resolver probes, and authentication snapshots. Keep synchronous
providers supported for tests.

Every child still removes inherited `ONEDEV_*` keys case-insensitively and pins
`XDG_CONFIG_HOME` to the owner's `.config` directory. Only explicit resolved
fields become overrides. Credentials records do not layer over ambient
environment variables.

A running child retains its launch environment. Redaction uses that launch's
token, including output, spawn errors, and confinement errors.

### 3. Legacy migration

Keep `accessToken` in the Host type and schema as hidden, secret, volatile
migration input. The Client never submits it through form operations.

At Host apply, attempt migration when a legacy value exists:

1. Resolve the optional credentials service.
2. Read the target record.
3. If absent, use `modifyRecord` with a callback that writes only when the
   current record remains absent. A concurrently created record wins.
4. Establish that a usable record exists before attempting row cleanup.
5. Use `configEditor.edit(ctx.fiber.entry, ...)` to remove only `accessToken`,
   and only when its current effective value still equals the captured legacy
   value. Preserve every unrelated setting.

An already existing usable record wins even when its token differs from the
legacy value. Cleanup still compares against the captured legacy value, so a
concurrent row edit is not erased.

Use the editor's current/inherited configuration contract when removing the
field. Do not claim migration complete while the effective legacy value remains.

If credentials are unavailable, preserve and use the legacy token. If the record
was saved but the editor is unavailable or fails, use the record and retain the
legacy field until cleanup can succeed. Never delete the legacy field before a
record is established.

Serialize migration attempts per instance. Retry on optional-service availability
and subsequent credential use while migration remains pending. Retryable cleanup
must not prevent use of an established record. Credential read failures remain
visible sanitized failures.

Register service observers or child injections through the Host lifecycle and
dispose them with the plugin. Migration must not create duplicate routes or
unowned timers.

### 4. Authenticated token endpoint

Register `/plugins/dsh-studio-onedev-cli/token` through
`webServer.register` with `kind: 'exact'` and `auth: 'required'`.

Use optional webServer access and a scoped injection for late availability.
Headless operation does not require the route. Dispose the registration with its
owner; do not bypass normal DSH Peer admission in the handler.

GET returns only:

    { configured: boolean, writable: boolean }

`configured` means a usable token exists in the DSH record. It does not assert
that tod fallback or legacy configuration is absent. `writable` means the DSH
credentials write API is currently available; a subsequent write can still fail.

When credentials are unavailable, GET returns false for both fields. A provider
read failure returns a sanitized service error rather than false absence.

POST accepts a JSON object containing only a string `token`. Preserve its exact
value; reject empty strings, any whitespace, and NUL. Require JSON content type
and enforce a 16 KiB UTF-8 request-body limit while streaming, independent of
Content-Length. Reject arrays, null, wrong field types, extra fields, malformed
JSON, and aborted bodies without writing.

A valid POST replaces the record with an `api-key` record through `modifyRecord`.
Return 204 on success. Use fixed JSON errors: 400 for invalid input, 413 for an
oversized body, 415 for unsupported media type, 405 with `Allow: GET, POST` for
unsupported methods, and 503 for unavailable or failing credential storage.
Apply `Cache-Control: no-store`.

Never echo the request body, token, record, or raw provider exception. Direct
handler tests cover behavior; registration tests establish required admission.
An extra `connection.requestRejection` check is unnecessary unless implementation
inspection establishes a gap in the registered route's admission contract.

### 5. Authentication provenance

Extend `AuthProjection.credentialStorage` with `dsh-credentials`.

Report:

- `dsh-credentials`: DSH credentials store.
- `plugin-settings`: legacy profile settings.
- `tod-config`: tod configuration file.
- `none`: no effective token established.

Retain the existing distinction between confirmed absence and unreadable or
unknown fallback configuration.

Authentication snapshots become asynchronous. Compare token value and source,
in addition to existing effective settings, around the configuration and login
checks. A change produces `unknown`, including migration that changes only the
source while preserving the token.

Keep the allowlisted projection and redaction rules. Provider failures cannot
be interpreted as successful authentication or as permission to use another
token.

### 6. Native Client save flow

Retain both registered row keys, server/trust inputs, write-only password input,
Save/Discard controls, and English/Russian feedback.

Fetch token status with same-origin credentials on mount. Show DSH-record
presence and availability without reading any token. A failed status request
shows unavailable status, not confirmed absence. Do not prevent an otherwise
valid non-secret configuration save solely because token storage is unavailable.

On Save:

1. Validate local drafts without including secret values in feedback.
2. Compute only server URL and trust-certs configuration operations.
3. If configuration changes exist, apply revision-checked `form.mutate`.
4. Immediately update the successful configuration base and latest revision.
5. If the token draft is nonempty, POST it through the authenticated route.
6. On full success, clear the token draft and mark the form saved.

A token-only save skips `form.mutate`. Blank token input never sends a POST.
A configuration failure stops before the token POST.

After configuration success and token failure, retain the successful base and
revision, preserve the token draft, and show that token saving failed without
claiming overall success. Retrying unchanged configuration sends only the token
request. Token POST success is authoritative even if a later status refresh
fails; do not restore an already saved draft because of that refresh.

Discard restores the latest successful non-secret base and clears the token
draft. It does not reverse persisted configuration from a partial save.

Token storage availability controls token submission; native form writability
controls configuration operations. Disable duplicate submissions while saving.
Keep existing revision-conflict handling.

### 7. Guidance and generated assets

Update status messages, tool guidance, the on-demand skill, README,
`docs/plugins.md`, and `docs/install.md`.

Explain settings-first onboarding, record precedence, legacy migration,
per-field tod fallback, blank-preserves behavior, and the absence of token
readback or deletion controls. Identify the local provider as plaintext YAML
with no shipped OS-keychain provider or encryption guarantee.

Generate built and vendored outputs through repository commands only. Keep setup
defaults credential-free and unchanged.

## Risks and Tradeoffs

- A fixed record shares a token across instances backed by the same credentials
  service. This intentionally replaces the old per-row token isolation.
- Migration may temporarily leave two stored copies when row cleanup is delayed.
  Record precedence and retryable cleanup avoid authentication loss.
- Configuration and token writes are separate transactions. Immediate revision
  advancement makes partial success recoverable without rolling configuration
  back or overwriting newer edits.
- Optional-service and provider failures must be distinguished from absent
  records to avoid silently authenticating as a different identity.
- DSH credentials improve storage separation, not encryption at rest.

## Verification Strategy

Implement source and tests before running build or tests. Use fake credentials,
configuration editor, HTTP requests, and isolated configuration directories;
never inspect or modify the live profile.

Cover record precedence, atomic create-if-absent migration, write-before-cleanup,
changed-value protection, missing and late services, failures, retries, and
disposal. Verify the route registration requires authentication and test bounded
body parsing, validation, method handling, status-only responses, and sanitized
errors.

Exercise asynchronous providers through runtime probes, resolver probes,
execution, and authentication. Verify credential changes between invocations,
launch-environment retention, ambient-variable removal, redaction, and
token/source changes during authentication.

Extend the existing Client hook harness and built-loader tests for status
fetching, token-only saves, config-only saves, combined saves, partial failures,
revision advancement, retry, Discard, localization, and no secret form mutations.

After implementation stabilizes, format touched Markdown, validate OpenSpec
strictly using the available repository CLI, and run the repository batch gate.
Run build and generation only against settled inputs; check generated drift
and inspect intended generated changes before any future commit. Run composition
and installer validators only if their inputs changed.

No commands or checks are executed as part of this artifact-only delivery.

## Implementation verification

Implemented and verified on 2026-12-27 in commit `2594128ee3f8f49628209c670ee3b523a6f22ca2`
on branch `add-onedev-cli-plugin`.

- `pnpm exec vitest run packages/plugin-onedev-cli/test`: 16 files, 141 tests passed.
- `pnpm verify:changed`: static checks passed; 55 test files with 506 tests passed.
- `pnpm validate:composition` and `pnpm validate:installer`: passed.
- `pnpm build`: 27 packages built and 8 Client bundles written; `pnpm gen:check` matched
  939 generated files.
- `pnpm validate:repo`: 2136 files scanned, no problems.
- `openspec validate move-onedev-token-to-dsh-credentials --strict` and the archived
  `onedev-cli` specification strict validation: valid.

Remaining limitations: the DSH local credentials provider writes plaintext YAML at
`~/.dsh/.credentials.yaml`; this change adds no encryption, OS-keychain provider, token deletion
control, or token readback. No release, version bump, push, live-profile migration, or Host
restart was performed by this change. Route, migration, and UI behavior were covered by isolated
tests and the Client hook harness, not by a live browser session.
