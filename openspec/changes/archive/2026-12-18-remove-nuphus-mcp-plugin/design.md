# Design

## Context

The setup generator discovers repository plugin packages, composes their fragments, declares their dependencies, and vendors their publishable files. The Nuphus plugin contributes an enabled guidance row and the `nuphus-discipline` skill. Its server configuration lives separately in `packages/setup/defaults.yml`, alongside an Observability guidance signal.

The dependency inventory independently declares the global npm prerequisite and runtime presence check. The lazy MCP plugin advertises both shipped servers in its market metadata.

Removing a workspace package also changes development-profile reconciliation. The managed package list derives current and legacy names from discovered workspace packages, so a deleted package loses both derived identities unless they remain explicitly retired.

The existing market generator merges previous versions by iterating current packages. Its implementation and release documentation already omit withdrawn packages, while the accepted version-accumulation requirement is broader.

Windows desktop control is available through the experimental DSH Computer use bundle selected independently in the `desktop` profile. The setup has no ownership of that selection.

## Goals / Non-Goals

**Goals**

- Remove the entire first-party Nuphus distribution and every setup-owned runtime reference.
- Preserve Serena's configuration, guidance, proxy surface, and static-adapter conflict checks.
- Keep upgrades and development-profile reconciliation safe for profiles carrying historical package selections or row overrides.
- Keep Windows Workflows-view acceptance executable through built-in Computer use.
- Align market requirements with the existing publication behavior.

**Non-Goals**

- Installing, enabling, disabling, configuring, or distributing `@deepseek-ai/dsh-cua-bundle`.
- Editing the owner's Desktop profile, removing global npm packages, or rewriting user-owned MCP configuration.
- Fixing `ctx.tools.schemas is not a function` in `packages/plugin-mcp-lazy/src/host/index.ts`. That runtime defect affects Serena independently and requires a separate change or issue.
- Changing the DSH engine range, installer bundle lists, generic MCP adapter safety requirements, or lazy MCP runtime interfaces.
- Rewriting archived changes, historical review evidence, published release notes, or the concurrent `add-dependency-update-automation` change.

## Decisions

### Remove the package at its source

Delete `packages/plugin-nuphus-mcp/**` as a complete package, including its tracked generated output, and remove its root TypeScript project reference. Refresh the workspace lockfile from the repository root.

Remove the lazy server and Observability entries from `packages/setup/defaults.yml`. Remove both the prerequisite coverage entry and the runtime inventory row from `packages/plugin-dependencies/dependencies.yml`. Update the lazy MCP locale description.

Run `pnpm gen`, then `pnpm build`, then `pnpm gen` again. The first generation updates the inventory source consumed by the build. The final generation captures the rebuilt inventory runtime in the setup's vendored tree and prunes obsolete vendored files.

The alternative of disabling the guidance row or removing only the server would leave a publishable package, skill, dependency checks, or stale setup assets behind.

### Preserve Serena and the generic MCP contract

Keep the existing `dsh-studio-mcp-lazy` row with one stdio entry named `serena`. Preserve the `uvx` command, `serena-agent==1.7.0` pin, existing arguments, and 120000 ms timeout. Retain the enabled `dsh-studio-serena-guidance` row, `serena-discipline` skill, and associated Observability signals.

Update composition validation and fixtures to exercise one shipped server, a stale retired Serena adapter override, an empty server list, and static-adapter conflicts. Use the existing proxy test facilities for lifecycle and error handling.

The existing `ctx.tools.schemas is not a function` defect in `packages/plugin-mcp-lazy/src/host/index.ts` makes a literal live on-demand Serena smoke test unattainable in this change. Verify the Serena contract with the existing fixture and proxy tests, do not weaken those tests, and do not claim a successful live call. A live smoke test depends on a separate fix or issue for that defect.

Removing the lazy proxy or moving Serena to a static adapter would change the model-facing tool surface and startup behavior. Neither is required by this removal.

The generic strict-confirmation requirement remains applicable to any future machine-controlling adapter. Removing this server's `--confirm-write` configuration does not relax that requirement or alter user-supplied server arguments.

### Keep compatibility identifiers narrowly scoped

Extend the existing retired-row allowance in `scripts/lib/dogfood.ts` to cover the following exact identities:

- `dsh-setup-nuphus-mcp`
- `dsh-setup-nuphus-guidance`
- `dsh-studio-nuphus-guidance`
- `dsh-setup-serena`
- `dsh-setup-delegation-rules`

Keep preservation comparison for surviving rows while allowing changed inherited defaults: when an owner patch specifies only `disabled` for `dsh-studio-mcp-lazy` or `dsh-studio-observability`, preserve that owner flag and permit the inherited setup `config` to differ after the server is removed. When the owner explicitly sets `config`, compare it strictly as before. A missing active row must still fail verification, and a surviving retired row whose effective owner configuration changes must still fail.

Extend the retired standalone package set used by `managedNames` in `scripts/lib/dev-loop.ts` with both historical package identities:

- `@dsh-studio/plugin-nuphus-mcp`
- `@dsh-setup/plugin-nuphus-mcp`

Keep `@dsh-setup/plugin-delegation-rules` managed as before. Reuse the same managed-name collection for reconciliation and mirroring.

These identifiers are compatibility data only. They register no plugin, skill, server, or fallback. Deleting every historical identifier from executable checks would allow a reused development profile to retain the removed package and could make dogfood reject an intended retirement. A broad prefix-based exemption would weaken preservation checks for unrelated rows. A retired override is inert only while the installed composition contains no such row; an independently selected standalone bundle still provides its row and remains untouched by setup until the user removes both the bundle selection and dependency.

### Leave Windows desktop control with DSH

Document built-in Computer use as the Windows desktop-control path. Its package is `@deepseek-ai/dsh-cua-bundle`, and its existing Desktop row is `ui-cua`. Setup and installer neither select, install, duplicate nor configure it. Verify on an isolated fixture that already selects the bundle that installation preserves its effective config, keeps exactly one `ui-cua` row, retains bundle order, and leaves the fixture patch byte-identical.

Update `AGENTS.md` and `docs/contributing.md` to direct the agent to inspect the Chromium accessibility tree through Computer use while Chromium displays the Workflows route of a throwaway Web host. Keep the existing requirements for a fake change, runtime records, approvals, route data, and isolation from the live Desktop profile.

The Computer use session controls the Chromium window externally. The temporary Web profile does not need a setup-provided CUA row.

Adding a CUA selection to `dsh.json`, `install.ps1`, or the setup patch would transfer ownership of an experimental profile choice to the portable setup.

### Preserve market history for continuing packages

Use the existing `mergeMarketVersions` behavior. The current package collection determines index membership. Earlier installable versions accumulate only for identities still present.

Verify the existing withdrawal behavior with a mixed previous-index fixture containing both a withdrawn package and a continuing package. Verify the generated index and icon set against the current workspace.

Keeping a historical standalone card would conflict with the requested withdrawal. Erasing earlier setup versions would break valid immutable installation pins.

### Remove obsolete guidance while retaining historical integrity

Update `README.md`, `docs/plugins.md`, `docs/install.md`, `docs/lazy-mcp.md`, `docs/setup-composition.md`, `docs/contributing.md`, `docs/serena.md`, `docs/openspec-status.md`, and `AGENTS.md`.

Remove obsolete installation commands, browser automation procedures, environment-variable examples, product listings, server-count assumptions, and current guidance-row retargeting. Use `servers: []` for the default Serena opt-out example. Keep the complete-configuration replacement rule and the generic one-home procedure.

Keep historical dates, approval counts, and archive identities accurate. Historical archive directories, immutable review records, and published release notes remain untouched. Remaining product-name literals in maintained code are restricted to exact retirement identities and focused regression assertions.

The concurrent dependency-update change remains independently owned. Its references are a coordination concern when that change integrates.

## Risk posture

The deletion boundary covers only setup-owned data: the repository package, setup defaults, dependency inventory, generated setup distribution, setup-owned guidance, and retirement compatibility data. Independently owned standalone selections and dependencies, profile patches and server definitions, global packages, and the experimental Computer use bundle remain user-owned; setup never deletes or rewrites them, and instructions describe their independent removal. Acceptance evidence is limited to sanitized throwaway-profile results with no secrets, machine paths, or session identifiers. P1 findings are addressed in-scope as hardening: close the compatibility, ownership, Serena fixture boundary, CUA preservation, task-order, and lane-ownership issues identified by the prior spec review without expanding into the separate lazy-runtime defect or the concurrent change; any residual issue becomes a separately recorded follow-up rather than a weakened check or claimed live result.

## Risks / Trade-offs

- [A deleted workspace package survives in the generated distribution] → Regenerate before and after the build, verify the manifest and vendored files, and run `pnpm gen:check`.
- [A profile-owned server still starts after an update] → Explain that a profile patch replaces the complete row configuration and can retain independently configured servers. Never rewrite it automatically.
- [A previously installed standalone bundle remains selected] → Document independent removal of its selection and dependency. Restrict automatic reconciliation to the managed development profile.
- [A stale guidance override breaks installation verification] → Allow only the exact retired identities to disappear and retain tests for missing active rows and changed surviving rows.
- [A contributor assumes Computer use is installed by the setup] → State the independent experimental-bundle prerequisite in contributor guidance and verify that setup and installer selections remain unchanged.
- [Serena discovery fails during a live smoke test] → Distinguish the existing `ctx.tools.schemas` failure from composition and proxy-contract verification. Record the separate defect without weakening assertions or claiming a successful live call.
- [Concurrent work reintroduces obsolete dependency inventory assumptions] → Verify the integrated inventory and fixtures against the pinned revision without modifying another active change.
- [The agent guide exceeds its 16000-byte limit] → Replace obsolete instructions concisely and check the final byte count.

## Migration Plan

1. Remove the workspace package and source declarations, update the inventory and documentation, and regenerate the distribution.
2. Run focused composition, dependency, market, development-profile, and dogfood tests using isolated fixtures.
3. Verify the integrated setup on throwaway profiles and inspect the Workflows view through built-in Computer use.
4. Distribute the removal through the normal next setup release. The generated index drops the standalone plugin and its versions while retaining earlier eligible setup versions.
5. Existing setup users receive the new defaults through the normal update path. Users with independently selected standalone bundles can remove those selections and dependencies separately. Existing profile-owned MCP definitions and globally installed packages remain untouched.
6. Roll back by selecting a compatible previously published setup version or its immutable source commit. A former standalone installation can use its previously recorded immutable package source. No tag rewrite, global package change, or automatic profile-patch migration is required.
