# Tasks

All tasks are complete. Verification evidence is recorded below and in `design.md` under
Implementation verification and in commit `2594128ee3f`.

## 1. Contracts and Specification

- [x] 1.1 Review the accepted onedev-cli specification and validate this delta with the available OpenSpec CLI in strict mode.
- [x] 1.2 Define structural credentials interfaces, the fixed record key, sync-or-async provider type, token source, and HTTP response contracts.
- [x] 1.3 Confirm optional-service lifecycle and configEditor current/inherited removal semantics against installed DSH types.
- [x] 1.4 Document fixed-record sharing and the distinction between record absence, service absence, and service failure.

## 2. Host Storage and Migration

- [x] 2.1 Implement per-use DSH record resolution with legacy and tod fallback rules and sanitized failures.
- [x] 2.2 Hide the legacy secret volatile schema field while preserving existing options and validation.
- [x] 2.3 Implement serialized, create-if-absent migration that preserves concurrent record writes.
- [x] 2.4 Remove the legacy field through configEditor only after establishing a usable record and matching the captured legacy value.
- [x] 2.5 Retry pending migration and cleanup when optional services become available or credentials are next used.
- [x] 2.6 Bind migration observers and retries to plugin disposal.

## 3. Authenticated Token Route

- [x] 3.1 Register the exact token route with required DSH authentication, including late webServer availability.
- [x] 3.2 Implement GET record-presence and write-availability status without token readback.
- [x] 3.3 Implement exact-value POST replacement, JSON validation, a streaming 16 KiB body limit, and fixed sanitized errors.
- [x] 3.4 Reject unsupported methods and media types; prevent response caching and duplicate registrations.
- [x] 3.5 Preserve headless operation and unregister owned route resources on disposal.

## 4. Child Credentials and Authentication

- [x] 4.1 Await credential resolution in executor environment creation and all runtime/resolver probe paths.
- [x] 4.2 Preserve sync-provider compatibility, sanitized child environments, and launch-specific token redaction.
- [x] 4.3 Make authentication snapshots asynchronous and compare both token and provenance during checks.
- [x] 4.4 Add dsh-credentials projection and accurate messages for all four storage categories.
- [x] 4.5 Preserve explicit failure on provider errors without silently switching identities.

## 5. Client Settings

- [x] 5.1 Fetch token status on mount and add English/Russian presence, availability, and plaintext-storage text.
- [x] 5.2 Keep token drafts write-only and remove token operations from form.mutate.
- [x] 5.3 Apply only changed non-secret configuration operations and immediately advance the successful base and revision.
- [x] 5.4 POST nonempty token drafts after configuration success; skip form mutation for token-only saves.
- [x] 5.5 Preserve drafts and show partial failure when token persistence fails; retry with the current revision and base.
- [x] 5.6 Preserve blank-token behavior, exact token values, Discard semantics, and existing revision-conflict handling.
- [x] 5.7 Keep non-secret saves usable when token storage alone is unavailable and prevent duplicate submissions.

## 6. Coverage and Documentation

- [x] 6.1 Add migration tests for existing records, concurrent creation, write failures, changed legacy values, missing services, retry, and cleanup.
- [x] 6.2 Add route registration and handler tests for authentication configuration, status-only responses, valid replacement, malformed/oversized bodies, invalid tokens, unsupported methods, and provider failures.
- [x] 6.3 Add async credential propagation tests for executor, runtime probes, resolver probes, and auth snapshots.
- [x] 6.4 Test token/source changes during authentication, stable in-flight environments, ambient-variable removal, and secret redaction.
- [x] 6.5 Extend Client harness tests for status loading, save combinations, partial success, revision-safe retries, Discard, and no token readback or form mutation.
- [x] 6.6 Test optional-service lifecycle disposal, late registration, shared-record behavior, and headless operation.
- [x] 6.7 Update status/tool guidance, the on-demand skill, README, docs/plugins.md, and docs/install.md with storage precedence and honest provider limits.

## 7. Verification and Generated Output

- [x] 7.1 Finish implementation and test edits before running build or tests.
- [x] 7.2 Format touched Markdown with the repository Biome command and run strict OpenSpec validation.
- [x] 7.3 Run repository build and generation against settled inputs; inspect only intended built and vendored changes.
- [x] 7.4 Run pnpm verify:changed at the configured pool and pnpm gen:check; satisfy repository validation and built-output drift checks.
- [x] 7.5 Run composition and installer validators if their inputs changed.
- [x] 7.6 Rerun only failed or affected checks when necessary and record actual results without claiming unexecuted verification.
- [x] 7.7 Review the final diff for secrets, unrelated changes, generated-file provenance, and unchanged credential-free setup defaults.

## Scope Boundary

Do not release, bump versions, push, alter the live profile, restart a Host, or
perform a rollout. Specification synchronization and archival follow completed
implementation and verification.

## Verification

- `pnpm exec vitest run packages/plugin-onedev-cli/test`: 16 files, 141 tests passed.
- `pnpm verify:changed`: static checks passed; 55 test files with 506 tests passed.
- `pnpm validate:composition` and `pnpm validate:installer`: passed.
- `pnpm build`: 27 packages built and 8 Client bundles written; generated vendored files came from
  `pnpm gen`/repository build.
- `openspec validate move-onedev-token-to-dsh-credentials --strict`: valid.

Remaining limitations: the DSH local credentials provider writes plaintext YAML at
`~/.dsh/.credentials.yaml` with owner-only permissions; this change adds no encryption, OS-keychain
provider, token deletion control, or token readback. No release, version bump, push, live-profile
migration, or Host restart was performed by this change. Route, migration, and UI behavior were
covered by isolated tests and the Client hook harness, not a live browser session.
