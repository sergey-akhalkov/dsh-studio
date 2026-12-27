# Tasks

All tasks are complete. Evidence is recorded in `design.md` under Implementation
verification and in commit `724aa09d3e1`.

## 1. Confirm contracts

- [x] 1.1 Review native form, secret projection, volatile reference, and Client registration contracts against Telegram and installed DSH documentation.
- [x] 1.2 Inventory all plugin-owned tod spawn paths, including managed candidate verification and configured/system version probes.
- [x] 1.3 Define live authentication settings, validation, child override, and credentialStorage types without changing existing tool arguments or policy contracts.
- [x] 1.4 Validate this OpenSpec change with strict validation and keep each requirement body below 500 characters.

## 2. Host schema and live settings

- [x] 2.1 Export a schemastery Config schema covering every existing option with preserved defaults and validation.
- [x] 2.2 Add volatile serverUrl, secret accessToken, and trustCertsFile fields.
- [x] 2.3 Support plain values and native volatile references without capturing stale authentication values during apply.
- [x] 2.4 Validate saved fields without including secret input in errors.
- [x] 2.5 Read current settings at each child invocation boundary and preserve in-flight child environments.
- [x] 2.6 Verify settings updates require no Host/plugin restart, tool re-registration, PATH mutation, or runtime reacquisition.

## 3. Child environment integration

- [x] 3.1 Preserve case-insensitive removal of inherited ONEDEV_* keys and pinned XDG_CONFIG_HOME.
- [x] 3.2 Add only nonblank owner-saved ONEDEV_SERVER_URL, ONEDEV_ACCESS_TOKEN, and ONEDEV_TRUST_CERTS_FILE overrides.
- [x] 3.3 Apply the same environment policy to every probe, help, authentication, and run child path.
- [x] 3.4 Preserve per-field tod config fallback without writing its file or mutating the parent environment.
- [x] 3.5 Keep credentials isolated between plugin instances sharing runtime services.
- [x] 3.6 Ensure saved token values are redacted from child output, errors, and returned tool data.

## 4. Native Client settings

- [x] 4.1 Add Client entry point and pure settings draft, validation, and mutation helpers.
- [x] 4.2 Register plugins.row.config for both setup and standalone OneDev CLI row keys.
- [x] 4.3 Add English and Russian locale dictionaries.
- [x] 4.4 Build server URL, password token, and optional trust-certs path fields using existing UI components and tokens.
- [x] 4.5 Keep token drafts empty on initialization and preserve saved tokens when input is blank.
- [x] 4.6 Implement set/unset semantics without mutating unrelated configuration.
- [x] 4.7 Implement revision-checked Save, Discard, validation, loading, read-only, saving, success, and failure states.
- [x] 4.8 Handle external revisions and conflicts without silent overwrites; clear the token draft after successful saving.
- [x] 4.9 Explain fallback precedence, write-only token behavior, Host-local certificate paths, and application without restart.

## 5. Authentication status and onboarding

- [x] 5.1 Combine saved overrides with allowlisted fallback diagnostics instead of assuming config get reports effective environment values.
- [x] 5.2 Preserve fixed read-only login verification and existing authentication-state distinctions.
- [x] 5.3 Report plugin-settings, tod-config, or none according to effective token provenance.
- [x] 5.4 Preserve known saved-token provenance when fallback diagnostics fail and report uncertainty truthfully.
- [x] 5.5 Detect settings changes during multi-child authentication checks and avoid mixed verified results.
- [x] 5.6 Replace config-only storage claims with accurate native-settings and fallback-file messages.
- [x] 5.7 Prioritize native settings while retaining loginRequired and correctly quoted terminal fallback instructions.
- [x] 5.8 Explain that saved overrides take precedence over terminal configuration.

## 6. Packaging and documentation

- [x] 6.1 Add the repository-compatible schemastery dependency and update the workspace lockfile.
- [x] 6.2 Add the ./client export, lib/client.js publishable file, and web Client manifest declaration with plugin-manager injection.
- [x] 6.3 Update tool descriptions, visible guidance, and the on-demand onedev-cli skill.
- [x] 6.4 Update README.md, docs/plugins.md, and docs/install.md for native settings, fallback precedence, storage, and operating limits.
- [x] 6.5 Keep setup defaults unchanged and free of authentication values.
- [x] 6.6 Format touched Markdown with the repository Biome command after editing.
- [x] 6.7 Once implementation inputs are stable, run repository build and generation commands to produce all committed generated assets.

## 7. Tests

- [x] 7.1 Test schema export, existing-option compatibility, volatile metadata, secret metadata, and plain/reference value reads.
- [x] 7.2 Test settings drafts, URL/input validation, blank-token preservation, token replacement, unset operations, and unrelated-field preservation.
- [x] 7.3 Test Save/Discard behavior, read-only/loading states, failures, revision conflicts, external updates, and token draft clearing.
- [x] 7.4 Test both slot keys, locale registration, and the built Client wrapper with a fake window.__ModuleLoader__.
- [x] 7.5 Test ambient mixed-case ONEDEV_* removal, XDG pinning, partial overrides, absent settings, and unchanged parent environment.
- [x] 7.6 Test every tod child path, live saves, in-flight calls, and credential isolation between instances.
- [x] 7.7 Test effective authentication with empty, missing, unreadable, and partially populated fallback configuration.
- [x] 7.8 Test credential-source categories, storage messages, invalid credentials, transport failures, and mid-check settings changes.
- [x] 7.9 Test secret non-disclosure in form projections, exports, status, help/run results, and errors.
- [x] 7.10 Update packaging tests for mixed Host+Client assets and unchanged setup defaults.
- [x] 7.11 Retain existing policy, confinement, runner-exclusion, and full-lifecycle multi-session coverage; confirm no tool or agent hook behavior changed.

## 8. Local verification and handoff

- [x] 8.1 Run pnpm verify:changed at the configured pool after implementation and generated inputs are stable.
- [x] 8.2 Run pnpm gen:check and pnpm validate:repo; inspect generated diffs for unintended changes.
- [x] 8.3 Run pnpm validate:composition and pnpm validate:installer for the affected setup packaging.
- [x] 8.4 Confirm build output matches source and published Client files load through the expected wrapper.
- [x] 8.5 Validate add-onedev-cli-settings-ui with strict OpenSpec validation after final artifact edits.
- [x] 8.6 Inspect the final diff for credentials, machine-specific paths, accidental default changes, and hand-edited generated content.
- [x] 8.7 Record verification results and remaining limitations without release, push, live rollout, or Host restart.

## Verification

- `pnpm exec vitest run packages/plugin-onedev-cli/test`: 15 files, 125 tests passed.
- `pnpm verify:changed`: passed; static checks and 256 test files with 4427 passed, 3 skipped.
- `pnpm gen:check`: 888 generated files match; `pnpm validate:repo`: 2007 files scanned, no problems.
- `pnpm validate:composition` and `pnpm validate:installer`: passed.
- `openspec validate add-onedev-cli-settings-ui --strict`: valid.
- `pnpm build`: 26 packages built and 7 Client bundles written; generated Client output and
  published files come from the repository commands.

Remaining limitations: native secret redaction is not encryption at rest; the terminal
fallback stores its token in the plaintext tod config file; no token retrieval or deletion
control was added. No release, push, live-profile rollout, or Host restart was performed.
The UI behavior was verified through the component harness and built Client loader test, not
through a live browser session.
