# Tasks

All implementation, verification, release, rollout, and archive items are complete.
Checked work is verified by the commits and commands recorded in `design.md` and the task history.

## 1. Establish package and contracts

- [x] 1.1 Create `packages/plugin-github-cli` as a Host-only package with manifest, `cordis.fragment.yml`, row `dsh-studio-github-cli`, `locale/en.json`, `icon.svg`, TypeScript configuration, and publishable asset declarations; follow current shared version and DSH engine rules without install-time scripts.
- [x] 1.2 Define config, runtime selection/freshness, auth projection, tool input/output, and failure types in the package source; validate the documented defaults and hard limits.
- [x] 1.3 Add the root `tsconfig.json` reference and `pnpm-lock.yaml` importer; add a packaging test for Host-only exports and required published assets.
- [x] 1.4 Verify the installed DSH tool, guard, approval, skill-provider, subprocess, confinement, and cancellation contracts against the supported version; record any implementation constraints before wiring execution.

## 2. Implement managed runtime selection and refresh

- [x] 2.1 Implement official stable release resolution and the six platform/architecture mappings in `src/host/runtime.ts`; add fixtures for missing assets, unsupported platforms, HTTP failures, and release filtering.
- [x] 2.2 Implement bounded downloads, exact checksum lookup, safe bounded extraction of only the executable, and exact-version probing; test checksum mismatch, traversal/links, malformed and oversized archives, ambiguous executables, and probe failure.
- [x] 2.3 Implement immutable version directories, atomic activation, cross-process locking, interrupted-staging recovery, retained last-good/previous versions, and safe deferred cleanup; test concurrent hosts and Windows locked-binary behavior.
- [x] 2.4 Implement explicit executable override, absolute-path selection, independent PATH-copy discovery, reported system fallback, and unavailable-runtime diagnostics; test invalid override and first-install offline behavior.
- [x] 2.5 Implement `autoInstall`, `autoUpdate`, stale startup refresh, six-hour default scheduling with jitter/backoff, and shared refresh work; test offline last-good operation and disposal during download.

## 3. Implement process PATH and lifecycle ownership

- [x] 3.1 Implement `pathMode: process | none` with process-level contribution ownership, activation replacement, and preservation of pre-existing/unrelated PATH entries; test multiple plugin owners and explicit override behavior.
- [x] 3.2 Implement disposal of registrations, timers, locks, downloads, and active subprocesses while retaining runtimes/authentication; test disable, replacement, and repeated disposal.
- [x] 3.3 Add the full-lifecycle multi-session fixture: simultaneous status/help/run, shared refresh, cancellation, replacement, and one remaining owner; assert no leaked handlers, tools, children, timers, or PATH contributions.

## 4. Implement sanitized authentication and onboarding

- [x] 4.1 Implement fixed read-only status checks and version-aware `--no-refresh` support in the authentication adapter; test structured auth failure despite exit zero and network failure distinct from invalid credentials.
- [x] 4.2 Implement the allowlisted status projection, credential-source categories, managed/system comparison, freshness, and unavailable-runtime diagnostics; test that raw auth output and fixture secrets never reach results or plugin diagnostics.
- [x] 4.3 Render correctly quoted owner-terminal web-login instructions using the selected executable and validated hostname; test preservation of account selection and reporting of plaintext fallback without enabling insecure storage.

## 5. Implement tools and execution policy

- [x] 5.1 Register exactly `gh_status`, `gh_help`, and `gh_run` with routing descriptions and the shared visible guidance; test registration, visibility, and teardown.
- [x] 5.2 Implement installed help discovery, command-path validation, bounded pagination, and executable/version cache invalidation; test root/nested help and activation changes.
- [x] 5.3 Implement fixed-binary argv execution, workspace-relative cwd, validated host/repository context, closed stdin, and non-interactive environment controls; test literal argv fidelity, conflicting targets, and interactive-command refusal.
- [x] 5.4 Integrate DSH confinement and file-effect checks for cwd, `@file`, `--input`, output paths, and local repository operations; test refusal when confinement cannot be preserved.
- [x] 5.5 Implement conservative command/API classification and `allow | ask | deny` through the supported monotonic guard path; test field-implied POST, GraphQL mutations, unknown commands/options, `ask` with approval `never`, missing answerers, and stricter pre-existing denials.
- [x] 5.6 Implement credential exclusions and safe diagnostic redaction at the execution boundary; test short/long/attached/repeated flag variants, token headers, credential-helper output, login/logout/account changes, secret setting, and indirection handling while preserving eligible `secret list` and `ssh-key list`.
- [x] 5.7 Implement enforced deadlines, cancellation, bounded capture/return, byte counts, truncation metadata, and excess-output draining; test that output overflow does not kill a mutation, truncated JSON stays text, and timeout/cancel never triggers automatic replay.

## 6. Package the skill and documentation

- [x] 6.1 Add the on-demand `github-cli` skill under package assets and register its provider; include the major-capability quick map, help-first discovery, JSON/jq, pagination, targeting, PR review, Actions, login, and uncertain-write recovery.
- [x] 6.2 Test skill asset publication and provider lifecycle; verify that no separate always-on prompt section is registered.
- [x] 6.3 Add the README plugin row and update `docs/plugins.md` and `docs/install.md` with runtime selection, owner login, process PATH limits, write policy, approval limitations, offline behavior, and deferred scope.
- [x] 6.4 Run `pnpm exec biome check --write <touched-markdown-files>` after documentation edits and inspect the resulting diff.

## 7. Integrate setup and generate artifacts

- [x] 7.1 Add the complete `dsh-studio-github-cli` configuration to `packages/setup/defaults.yml`, including explicit `writePolicy: allow`, without changing existing direct-`gh` consumer code.
- [x] 7.2 After source inputs are stable, run `pnpm build` and `pnpm gen` to produce plugin output, patches, setup manifest/patch, and vendored publishable files; inspect generated changes without hand-editing them.
- [x] 7.3 Verify package/version/engine consistency, skill assets, setup row uniqueness, and absence of credentials or machine-local absolute paths in tracked/generated content.

## 8. Verify implementation and close out

- [x] 8.1 Run the narrow plugin suites with `pnpm exec vitest run packages/plugin-github-cli/test` against built logic and isolated fixtures; record actual command results and commit identity when marking behavior complete.
- [x] 8.2 Run affected repository integration suites and `pnpm verify:changed` at the configured pool; run checks after implementation stabilizes and rerun only failures or checks affected by later edits.
- [x] 8.3 Run `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`, and `pnpm validate:installer` for the setup integration; verify committed build/generation output is reproducible and record evidence.
- [x] 8.4 Validate `add-github-cli-plugin` with the repository's OpenSpec strict validation command; reconcile implemented behavior with the design and delta scenarios.
- [x] 8.5 Archive the change according to the OpenSpec workflow after implementation verification and authorized review; the main spec was synced in commit `d8088fc0b`.
- [x] 8.6 For a subsequently authorized release, follow `docs/releasing.md`: prepare a new shared version, run the required release gate without bypasses, inspect/stage the intended diff, commit, push, and verify CI/release/index results. Released `11.0.0-rc35` at `a5bf70a28`; run `52089273020` was green, tag and GitHub Release exist, and the published index lists `11.0.0-rc35` while retaining previous versions.
- [x] 8.7 After a green release, run `pnpm dogfood`, back up profile files, apply the released commit through in-process `plugin_manager`, and verify version/bundle under the required live-write authorization; do not restart/reload the host or run `install.ps1` from a hosted shell. Post-release dogfood passed, backup was verified, `plugin_manager` applied `11.0.0-rc35`, and live `gh_status`/`gh_help`/`gh_run` plus the `github-cli` skill were verified.
