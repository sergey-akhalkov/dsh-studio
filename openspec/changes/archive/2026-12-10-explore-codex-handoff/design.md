# Design

## Context

The OpenSpec provider loads six pinned skill bodies. It already inserts plugin-owned task-lane guidance between the stripped upstream body and the DeepSeek Harness adapter note for three skills. The upstream files are SHA-256 pinned, and the always-on `dsh-studio:change-delegation` section uses 1594 of its 1600-byte budget. The motivation for changing explore behavior is in [proposal.md](proposal.md).

## Goals / Non-Goals

**Goals.** While delegation has not been suspended, give the selected model responsibility for collecting verifiable evidence and Codex responsibility for the first substantive explore answer. Preserve that division on follow-ups.

**Non-goals.** Implementation during explore, changes to other packaged skills, and changes to the always-on delegation policy are outside scope. The existing Codex tools, row configuration, and thread lifecycle cover the handoff.

## Decisions

### Load the guidance only with `openspec-explore`

Add `packages/plugin-openspec/assets/guidance/explore-handoff.md` and list `assets/guidance/explore-handoff.md` in the plugin manifest’s `files` array. Use the same separator and plugin-ownership notice as `task-lanes.md`. Editing `assets/openspec/**` would invalidate the lock and lose the edit on refresh. Expanding the always-on section would spend idle prompt space on instructions needed only during explore. Keep both the vendored assets and `openspec.lock.json` byte-identical.

In `src/host/index.ts`, have `apply` read the second skill-guidance asset once and pass both texts to `createSkillProvider`. Keep `GUIDANCE_SKILLS` as the three task-lane targets. In the loaded-body assembly, select the handoff text for `openspec-explore` by exact name, after the stripped vendored body and before `adapterNote`. Extend `assertGuidanceTargets` to check the explore target alongside the task-lane targets so a future pin that drops or renames the skill fails at registration.

### Give Codex the evidence before either model proposes a solution

The addendum explicitly overrides “The Stance” and “Planning a Change” for the handoff. A pure fact lookup may be answered directly. If the user has not suspended delegation, the selected model gathers evidence for the first substantive answer, then starts `codex_subagent` with the user’s request verbatim in its original language, subject to existing secret redaction. The prompt specifies a read-only boundary, asks for a chat answer in the user’s language, and supplies three sections:

- `Facts` contains one workspace-verifiable claim per line, anchored to `path:line-line`, a command paired with its observable output, or a quote.
- `Constraints` gives the source of each constraint.
- `Open questions` contains questions only. Put missing information here instead of guessing.

The pack excludes unverifiable claims, analysis, recommendations, preferences, rankings, option comparisons, and proposed designs. Every other explore guardrail applies, including the prohibition on implementation and the existing confirmation rules for writing change artifacts.

### Reuse the child for the conversation

When the child returns a usable answer, present its final text verbatim beneath one line naming Codex. While delegation has not been suspended, send a substantive follow-up to the same child with `send_message` so it can continue its Codex thread. Starting a fresh child per turn would require reconstructing the evidence and prior discussion. If the user says `stop change delegation` or `normal mode`, the selected model answers directly for the rest of the session without calling `codex_subagent` or `send_message`.

Include the fallback in the explore addendum itself so it also applies with `alwaysOn: false`. If Codex fails or returns no usable answer, the selected model reports the failure in one line and gives its own answer in the user’s language. Attribute an answer to Codex only when the child returns it.

### Verify the shipped behavior

Extend `packages/plugin-openspec/test/skill-provider.test.ts` across all six loaded bodies. Assert that only explore contains the full handoff asset, that it follows the stripped upstream body, and that the adapter note still ends every body. Retain the three task-lane assertions. Cover the handoff instructions, the missing-explore-target failure, manifest inclusion, placement outside `assets/openspec/`, LF-only text, and a UTF-8 size below 4096 bytes.

In the `openspec-skills` delta, widen the release-pinned runtime-additions requirement to permit the explore addendum. Add an explore-handoff requirement with scenarios for placement and isolation, evidence-only delegation, direct lookup, verbatim attribution, same-child follow-up, direct answers after suspension, and fallback with `alwaysOn: false`. In `docs/openspec.md`, document the handoff and replace the stale claim that the plugin adds no always-on section with an accurate description of `dsh-studio:change-delegation` and its `alwaysOn` setting.

Build the plugin with `pnpm build` and regenerate the vendored setup package with `pnpm gen`. Commit the generated output after running the focused provider tests and `pnpm gen:check`.

## Risks / Trade-offs

- [A model can frame an opinion as a fact] → Require a recheckable source for each claim and move uncertainty into questions. This guarantee is instruction-level. Provider tests verify the instructions delivered to the model, while compliance depends on the model following them.
- [Delegation adds latency and model usage] → Budget one Codex turn per substantive explore answer at the row’s configured model and effort. Answer pure lookups directly and reuse the child’s context for follow-ups.

## Risk posture

Before every `codex_subagent` call and every `send_message`, the selected model replaces each occurrence of a credential, token, key, or other secret in the outgoing message with a synthetic marker. This includes a secret first supplied in a follow-up. The model identifies the redaction to the user without repeating the value. Sending a raw value to the child counts as disclosure even if the child never repeats it. P1 is the highest acceptable residual defect level. A known path that discloses a secret is unacceptable.
