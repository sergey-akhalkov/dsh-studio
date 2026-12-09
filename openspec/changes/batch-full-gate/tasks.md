# Tasks

The lead supplies the `session-guidance` delta with the proposal before implementation. Each change retains its normal review and archive evidence.

## 1. Repository guidance (`AGENTS.md`, `docs/contributing.md`, `docs/releasing.md`)

- [x] 1.1 Update the `pnpm check` comment and handoff sentence in “First commands,” the batch sentence in “Release,” and the local cadence in “CI gate” in `AGENTS.md`. Verify: all three sections direct scoped handoffs and a full gate per batch, retain owner-only release authorization, and fit the 16,000-byte file cap.
- [x] 1.2 Update the `pnpm test` and `pnpm check` table rows, both cadence paragraphs, the plugin regeneration example and definition of done, and the local CI summary in `docs/contributing.md`. Describe the cutoff, concurrent merges, failed-batch diagnosis, the revision-bound result, and the pinned commit plus running job handle a second session joins instead of starting another gate, in the cadence section. Verify: the examples agree on the commands for a shared-code handoff, a plugin-only handoff, and a merged batch, including the configured-command exception.
- [x] 1.3 Update the opening “Procedure” paragraph in `docs/releasing.md` to identify `pnpm validate` on the prepared release tree as the batch gate for an authorized release. Verify: the documented procedure retains every release check and adds no standalone full-gate run. Run `pnpm exec biome check --write AGENTS.md docs/contributing.md docs/releasing.md` and check LF.

## 2. Shipped contract and prompt assertions (`packages/plugin-working-principles/assets/working-principles/contract.md`, `packages/plugin-working-principles/test/prompt.test.ts`, `packages/plugin-working-principles/test/budget.test.ts`)

- [x] 2.1 Replace the cadence prefix of the `Check cost:` bullet with `a narrow check per commit and handoff, one full gate per integration batch on its pinned revision`, keeping `Check cost:` and the rest of the bullet from “each reused for verdict-only rounds” onward. Verify: the edit stays in the existing claims section and retains verdict-only reuse, reruns after code or asset changes, same-handle observation, and foreground precedence.
- [x] 2.2 Update the cadence assertions in the assembled-prompt test and the claims-section budget test. Verify: `pnpm exec vitest run packages/plugin-working-principles/test/prompt.test.ts packages/plugin-working-principles/test/budget.test.ts` passes with the new handoff and batch phrases and the existing budget limits.

## 3. Integration and spec verification (serial, `resource: integrated checkout`, owns `openspec/changes/batch-full-gate/specs/session-guidance/spec.md`, `packages/setup/node_modules/@dsh-studio/plugin-working-principles/assets/working-principles/contract.md`)

- [x] 3.1 Check the complete delta against the accepted “Verification cost per round” requirement, including its timeout scenarios. Verify: `openspec validate batch-full-gate --strict` passes and the only modified capability is `session-guidance`.
- [x] 3.2 Use `pnpm gen` to refresh the shipped contract and include it before pinning the combined revision. Verify: the vendored contract matches the source byte for byte and the intended change accounts for all generated differences.
- [ ] 3.3 After live reviews settle, run the integration batch's `pnpm check` once on the pinned combined revision, plus `pnpm gen:check` and `pnpm validate:repo`. If an authorized release closes this batch, use its existing `pnpm validate` on the prepared tree to cover these checks. Verify: all required checks pass, the built and generated output has no unexplained drift, the integration handoff identifies the tested revision and result, and a second session querying the same pinned commit reuses the running job instead of starting another.

Sync the reviewed delta into `openspec/specs/session-guidance/spec.md` through the normal OpenSpec sync and archive flow.
