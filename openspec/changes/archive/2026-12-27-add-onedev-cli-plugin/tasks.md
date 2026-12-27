# Tasks

All implementation and verification tasks are complete. Evidence is recorded in `design.md` under
Implementation verification and in commit `def66442a`.

## 1. Establish package and contracts

- [x] 1.1 Reconcile the existing port with the GitHub CLI baseline and this design; establish the Host-only package, row `dsh-studio-onedev-cli`, metadata, icon, fragment, TypeScript configuration, and publishable assets.
- [x] 1.2 Define and validate configuration, runtime/freshness comparison, authentication projection, three-tool input/output, and failure contracts without adding fields outside the agreed scope.
- [x] 1.3 Add or verify the root TypeScript reference and lockfile importer; enforce shared version/DSH-engine rules, no install-time scripts, and no runtime npm dependency.
- [x] 1.4 Verify supported DSH tools, pre-execute decisions, monotonic guards, approval, skill-provider, subprocess, confinement, workspace, and cancellation contracts.

## 2. Implement official managed runtime

- [x] 2.1 Implement stable semantic-version selection from the official project 1076 tags array and all eight platform/architecture mappings.
- [x] 2.2 Implement bounded plain-binary and checksum downloads, strict SHA-256 verification, executable permissions, and bounded exact `tod version` probing.
- [x] 2.3 Implement immutable version directories, atomic activation, cross-process locking, interrupted-staging recovery, active/previous/leased retention, and deferred locked-file cleanup.
- [x] 2.4 Implement explicit override, managed-first selection, independent system discovery, absolute executable invocation, previous-version recovery, and unavailable diagnostics.
- [x] 2.5 Implement autoInstall/autoUpdate, stale startup refresh, six-hour scheduling with jitter/backoff, shared refresh ownership, and cancellation.
- [x] 2.6 Test tag filtering/order, mappings, missing assets, malformed checksums, transfer limits, checksum/version mismatch, mutable-site mismatch, offline fallback, locking, leases, and Windows cleanup behavior.

## 3. Implement environment and authentication

- [x] 3.1 Apply case-insensitive removal of inherited ONEDEV_* variables and owner-home XDG_CONFIG_HOME pinning to every plugin-owned tod invocation without global Host mutation.
- [x] 3.2 Implement bounded fixed config-get and get-login-name checks with the six agreed authentication states and no raw authentication-output forwarding.
- [x] 3.3 Implement the allowlisted status projection, sanitized origin/login/config path, presence booleans, storage category, runtime comparison, and freshness.
- [x] 3.4 Render shell-correct owner-terminal config-set commands with POSIX XDG pinning and PowerShell save/set/restore, using the selected executable and no credential arguments.
- [x] 3.5 Test missing config despite exit zero, valid login, invalid credentials, network failure, compatibility/unknown failure, unavailable runtime, projection secrecy, mixed-case environment keys, alternate XDG input, unchanged Host environment, and onboarding quoting.

## 4. Implement tools and installed help

- [x] 4.1 Register exactly tod_status, tod_help, and tod_run with the agreed schemas, routing descriptions, and shared visible guidance.
- [x] 4.2 Implement Cobra Available Commands parsing and root/nested help through --help without configuration-dependent tod help dispatch.
- [x] 4.3 Implement help-path validation, executable/version/path caching, invalidation, and UTF-8 byte pagination.
- [x] 4.4 Test empty status input, schema rejection, help without config, canonical root/nested discovery, multibyte pagination, cache changes, and tool teardown.

## 5. Implement runner policy and execution

- [x] 5.1 Implement non-empty/no-NUL argv validation, literal argument preservation, invoking-workspace cwd resolution, closed stdin, no-shell spawning, and Git non-interactive controls.
- [x] 5.2 Integrate DSH confinement and analogous applicable file-effect checks; refuse execution when required confinement cannot be preserved.
- [x] 5.3 Implement unconditional config/download exclusions, unverified top-level blocking, the single-root-help exception, and complete command-path ordering before options.
- [x] 5.4 Reconcile the canonical read/write registry with observed release fixtures; keep aliases, newer unreviewed subcommands, and unrecognized flags unknown through shared conservative parsing.
- [x] 5.5 Preserve read classification for get-unit-test-report with --artifact and write classification for build check-spec, checkout, stack mutations, and build run --local.
- [x] 5.6 Implement allow/ask/deny through tools/pre-execute and the monotonic guard, preserving stricter decisions and failing closed when verification or approval is unavailable.
- [x] 5.7 Implement deadlines, cancellation, bounded combined capture/return, excess-output draining, redaction, byte/truncation metadata, lease release, and no raw-output persistence or automatic replay.
- [x] 5.8 Test the policy matrix, hard exclusions including help variants, leading/interposed options, nested stack paths, aliases/new commands, unknown and attached/repeated/short flag forms, stricter guards, approval never/missing answerers, argv fidelity, cwd/confinement, output overflow, timeout, and cancellation.

## 6. Implement PATH and lifecycle ownership

- [x] 6.1 Implement process/none PATH modes, activation replacement, explicit-override behavior, concurrent ownership, and preservation of pre-existing/unrelated PATH entries.
- [x] 6.2 Implement disposal of tools, hooks, providers, timers, downloads, active calls, locks, leases, and transient caches while retaining runtimes and authentication.
- [x] 6.3 Add the full-lifecycle multi-session load scenario: simultaneous status/help/run, shared refresh, one cancelled call, replacement/disposal, and a second active owner.
- [x] 6.4 Assert no duplicate tools, leaked handlers/guards/timers/children/locks/leases, partial activation, or removal of the surviving owner's PATH contribution.

## 7. Package guidance and documentation

- [x] 7.1 Add and register the on-demand onedev-cli skill with capability mapping and workflows for issues, PRs/reviews, builds, code comments, projects, stacks, pagination/query descriptions, onboarding, and uncertain-write recovery.
- [x] 7.2 Verify installed-help-first examples, observed approve/merge/get-patch syntax, and the distinction between released and main-only commands.
- [x] 7.3 Update README, docs/plugins.md, and docs/install.md with selection, configuration, PATH, write policy, mutable-site/checksum limits, plaintext storage, ignored overrides, blocked downloads, compatibility, offline limits, and approval/security scope.
- [x] 7.4 Test skill publication and provider lifecycle; verify no separate always-on prompt section.
- [x] 7.5 Run pnpm exec biome check --write on touched Markdown files after editing and inspect the resulting diff.

## 8. Integrate setup and generate output

- [x] 8.1 Add the enabled dsh-studio-onedev-cli setup row with complete agreed defaults, including execution timeout/output values and no machine-local overrides.
- [x] 8.2 After implementation inputs stabilize, run pnpm build and pnpm gen to produce built Host output, plugin patches, setup manifest/patch, and vendored publishable files.
- [x] 8.3 Inspect generated output and verify row uniqueness, package/version/engine consistency, required assets, and absence of credentials or machine-local absolute paths.

## 9. Verify and reconcile requirements

- [x] 9.1 Run pnpm exec vitest run packages/plugin-onedev-cli/test against built logic and isolated fixtures; record actual commands, results, and revision identity.
- [x] 9.2 Run affected integration suites and pnpm verify:changed at the configured worker pool after implementation stabilizes; rerun only failed or subsequently affected checks.
- [x] 9.3 Run pnpm gen:check, pnpm validate:repo, pnpm validate:composition, and pnpm validate:installer for the changed setup inputs.
- [x] 9.4 Verify build reproducibility with pnpm build followed by git diff --exit-code against the prepared tracked output; reconcile any generated drift.
- [x] 9.5 Run strict OpenSpec validation for add-onedev-cli-plugin and reconcile implementation, design, delta scenarios, and recorded verification evidence.
- [x] 9.6 Synchronize the verified onedev-cli delta into the main specification and validate the resulting specification before normal OpenSpec archive closeout.
