# Tasks

## 1. Host plugin and evidence collection

- [ ] 1.1 Scaffold `packages/plugin-session-retro/` using the `plugin-issue-triage` manifest and provider pattern. Add the unique fragment row, locale, icon, asset declaration, package and root TypeScript references, and workspace lockfile entry. Verify the repository version, byte-identical `engines.dsh`, Cordis `~4.1.0` peer range, and applicable DSH type dependencies pinned to `0.2.2-rc.2`.
- [ ] 1.2 Register the bundled skill and evidence tool in `src/host/index.ts`. Add provider tests modeled on `packages/plugin-issue-triage/test/skill-provider.test.ts`. Verify rank 600, matching frontmatter, adapter note, declared services, tool schema, and zero evidence reads or GitHub calls during registration.
- [ ] 1.3 Implement window selection and event reduction against a fake session-query service. Verify first-run history, the exact 24-hour boundary across two runs, same-cwd subagents, foreign cwd, open turns, inherited events, resumed sessions, and direct owner text versus injected messages.
- [ ] 1.4 Join review records, checkpoints, and active or archived change evidence. Document digest fields alongside the tool. Verify deterministic ordering, attributable findings counted once, bounded read concurrency, the combined 32 KiB limit, explicit empty and partial sources, and absence of full transcripts from the tool result.

## 2. Publication script and private run progress

- [ ] 2.1 Add `scripts/session-retro.ts` with a sanitizer that calls `scanMachinePaths` and `scanSecrets` from `scripts/lib/scan.ts`. Add focused tests in `scripts/test/` for every prohibited data class, hidden markers, unsafe paths, and an allowed tracked relative path. Verify a rejection sends no `gh` write and logs no offending value.
- [ ] 2.2 Implement repository and label preflight, complete issue and comment inventory, active-change ownership lookup, and exact-content publication and read-back. Verify with a fake `gh` that later pages, unlabeled matches, closed matches, comment-only matches, and `Fixes` versus `Refs` are handled before create. Check that the stored payload is the one the sanitizer approved.
- [ ] 2.3 Implement private cutoffs, single-publisher execution, marker reconciliation, and quiet-window accounting. Document the script inputs, outcomes, and recovery procedure. Verify empty and missed weeks, incomplete coverage, overlapping invocations, a lost create response, and interruption between comment, label, and state updates. Replaying a window must preserve counts and its three-create ceiling.

## 3. Skill and operator instructions

- [ ] 3.1 Write `packages/plugin-session-retro/assets/session-retro/SKILL.md` with preflight, bounded evidence, one synthesis, semantic dedupe, active ownership, and ranking. Add skill-content tests modeled on `packages/plugin-issue-triage/test/skill-content.test.ts`. Verify that a finding class alone cannot justify a proposal and a match in an existing comment prevents creation.
- [ ] 3.2 Include the five-section issue template, safe synthetic example, window markers, recurrence and closure rules, sanitizer step, and post-publication completeness check. Verify the skill covers an unlinked owning change, withholds unsafe or underspecified ideas, and routes every public write through the checked script.
- [ ] 3.3 Add the README plugin row and operator instructions in `docs/plugins.md`. Document activation, prerequisites, first-run coverage, the weekly new-session invocation, four quiet windows, and how to stop the task. Verify the documented invocation and label names against the skill and format the touched Markdown with Biome.

## 4. Setup composition and packaging

- [ ] 4.1 Set the complete opt-in row default in `packages/setup/defaults.yml` following `docs/contributing.md`. Verify the generated setup row is disabled by default and an explicit profile override makes the skill available without starting a scan.
- [ ] 4.2 Run `pnpm build` and `pnpm gen` after checking that no live review is using the build output. Include the generated plugin patch, Host output, setup manifest and patch, and vendored publishable files. Verify the vendored provider loads its skill, `pnpm gen:check` passes, and `pnpm validate:repo` accepts the composition.

## 5. Integration checks

- [ ] 5.1 Run the installed skill in a throwaway Harness home and fixture repository with a fake Host session corpus and fake `gh`. Exercise creation, semantic and comment duplicates, active ownership, the fourth candidate, partial evidence, repeat, hot, four quiet windows, reopen, and interrupted replay. Verify exact public call counts, labels, markers, scan coverage, and zero writes outside the specified boundary.
- [ ] 5.2 Remove the fixture’s private sessions and `.dsh` evidence after publication. Using only the captured public issue and tracked fixture files, perform its acceptance check. Verify contaminated title, body, and comment variants never reach the fake GitHub write endpoint.
- [ ] 5.3 Run `openspec validate add-session-retro --strict`, scoped Vitest and Biome checks, `pnpm check`, `pnpm gen:check`, and `pnpm validate:repo`. Verify a repeat build leaves committed generated output clean.

## Workflow follow-up

- After installation, the owner provisions `retro`, `retro:repeat`, and `retro:hot`, enables the plugin, and creates one weekly Harness task that invokes `session-retro` in a fresh session in this repository.
- Supervise the first run. Check its window and source coverage, inspect any published issue for privacy and standalone implementability, and confirm a replay adds no duplicate issue or comment.
