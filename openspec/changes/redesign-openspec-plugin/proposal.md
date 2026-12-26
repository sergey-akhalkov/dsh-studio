# Proposal

## Why

The current OpenSpec plugin combines pinned upstream skills, always-on delegation, workflow addenda, an Apply picker, and an externally installed CLI. This makes its behavior difficult to evolve and leaves the CLI and bundled instructions on separate versions.

Rebuild the plugin around two responsibilities: managing the official OpenSpec standalone CLI in a private plugin cache, and providing deliberate Explore collaboration between the current DSH model and Codex. Preserve the existing sidebar panel and its user experience. Use the archived Explore handoff and visual-report research as the starting point for the new workflow.

## What Changes

- **BREAKING — remove the existing non-panel integration:** the six pinned skill assets and their lock/update pipeline, the old skill-provider implementation, always-on change-delegation section, task-lane and Explore-handoff addenda, and `/openspec-apply` picker. Remove associated configuration, packaging, documentation, and obsolete tests. New Explore behavior replaces the old handoff rather than retaining it as a parallel policy.
- Automatically install the newest complete stable official standalone OpenSpec release into a plugin-managed private cache. Verify `SHA256SUMS`, probe the executable version, retain versioned copies and last-good recovery, and refresh periodically while DSH is running.
- Make every panel and Host CLI operation use the selected absolute executable independently of PATH and existing installations.
- Expose the managed CLI to newly launched DSH session commands, agents, and terminal shells by prepending its managed directory to the Host process environment before child creation. Refresh that process-local selection after successful updates. Explain that already running shells retain their inherited environment.
- Leave persistent user and machine PATH, shell startup files, external terminals, and other applications unchanged. Preserve the existing global npm OpenSpec 1.15.0 installation and its shims without uninstalling or overwriting them. Require no administrator privileges.
- Report runtime selection, installation/update progress, failures, recovery actions, and DSH command-exposure limitations. Preserve a working runtime when an update fails.
- Rebuild Explore as collaboration between the current DSH model and Codex. The DSH model owns the conversation, gathers repository evidence, obtains Codex's contribution, and develops a draft solution with clearly distinguished findings, proposals, and unresolved questions.
- Define Explore-specific activation, suspension, attribution, credential redaction, and fallback independently of the removed always-on delegation policy. Each substantive Codex follow-up uses a fresh call carrying necessary prior context.
- When a visual explanation is relevant, use `answer-me-with-html` to produce or refine an HTML report with a project-faithful design preview, animated transitions, and manually navigable prototype states. Preserve constraints on synthetic data, local output confinement, verification, and graceful fallback.
- Retain the sidebar panel, workspace-scoped browsing, artifact views, task presentation, and guarded Archive action. Adapt executable selection, runtime-generation invalidation, and workflow drafts to the replacement integration.
- Represent OpenSpec in the dependency dashboard as an unpinned plugin-managed runtime presence record, removing obsolete vendored-asset pins and asset/CLI agreement checks.
- Keep upstream `openspec init`, `openspec update`, and upstream skill installation explicit. Runtime management does not modify project `openspec/` data or install workflow skills. Later workflow customization remains outside this scope.

## Capabilities

### New Capabilities

- `openspec-runtime`: Private standalone runtime caching, absolute executable selection, DSH child-process exposure, automatic updates, validation, failure recovery, and coexistence with existing installations.
- `openspec-explore`: DSH-led collaboration with Codex, evidence-based draft solutions, explicit collaboration controls, and conditional HTML reports with animated design prototypes.

### Modified Capabilities

- `openspec-skills`: Remove the existing capability governing six pinned bundled skills, immutable vendored assets, delegation addenda, and the external-CLI prerequisite. Replacement runtime and Explore requirements belong to the new capabilities.
- `openspec-apply-picker`: Remove the capability and its native command, picker behavior, and picker-specific integration requirements.
- `openspec-panel`: Preserve functional requirements while changing CLI availability, executable selection, host integration, runtime warnings, and workflow entry points.
- `session-guidance`: Remove requirements and prompt-budget accounting for the always-on change-delegation section, including its associated authorship, redaction, fallback, and review-boundary contract. Scope replacement collaboration to Explore; preserve unrelated guidance.
- `dependencies-dashboard`: Replace the OpenSpec asset pin and global CLI prerequisite with an unpinned managed-runtime presence record, remove obsolete agreement checks, and use the namespaced Explore handoff.

## Impact

- **Code:** Rebuild `packages/plugin-openspec` host registration and workflow integration; retain and adapt the sidebar client and four data routes. Add private runtime management and process-local command exposure. Remove picker registration and obsolete guidance. Coordinate Explore visual-report policy with `packages/plugin-answer-page` without changing that plugin.
- **Setup and generated surfaces:** Update plugin metadata, configuration, setup defaults, observability entries, and dependency inventory. Regenerate affected bundle patches, compiled output, setup manifests, and vendored package contents through repository tooling.
- **Dependencies and tooling:** Add bounded access to official standalone releases and archive extraction. Retire the pinned OpenSpec asset updater, lock metadata, related root commands, and validation rules dedicated to those assets. Preserve the prohibition on package install-time scripts.
- **Documentation and tests:** Explain private cache ownership, DSH-only PATH exposure, existing-shell limitations, external CLI coexistence, and explicit upstream initialization. Replace obsolete skill, delegation, picker, and updater tests with runtime lifecycle and Explore-contract coverage; retain panel regression and archive-safety coverage.
- **Migration and cleanup:** Preserve projects, archives, user-owned skills, the existing global npm CLI, persistent PATH, and shell startup files. Plugin removal stops management and releases its process-local PATH contribution without deleting cached releases or user-owned files. No global installation migration is required.
