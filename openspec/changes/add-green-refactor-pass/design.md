# Design

## Current state and evidence

- The delivery guidance requires a failing test, expected RED, minimal implementation and
  post-fix result, but no simplification step after GREEN
  (`packages/plugin-openspec/assets/guidance/delivery-guidance.md:92-96`). The same task shape is
  specified in `openspec/specs/openspec-delivery-flow/spec.md:247-267`.
- The final serial group is conformance, full gate, integration review, GIF and PR
  (`delivery-guidance.md:112-146`, `openspec-delivery-flow/spec.md:204-245`) and contains no
  simplification pass before conformance.
- Style and optional simplification comments must not block a review
  (`openspec-delivery-flow/spec.md:102-118`), so readability and code size are not enforced by
  the review gate. The general "short and clear, prefer deletion" rule in `AGENTS.md:31` has no
  trigger point.
- New code invalidates a lane PASS (`openspec-delivery-flow/spec.md:144-149`), and code changes
  after a full gate invalidate the integration PASS (`spec.md:222-245`). A seam pass therefore
  belongs before conformance and the full gate, not between the gate and integration review.
- The existing `refactoring` skill is opt-in and explicitly excludes ordinary feature changes
  (`packages/plugin-refactoring/assets/refactoring/SKILL.md:13-27`). It requires an audit change,
  ROI selection, two user gates and a separate `refactor-*` change
  (`openspec/specs/refactoring/spec.md:140-253`).
- The delivery guidance is 10,211 UTF-8 bytes against the 10,240-byte test budget
  (`packages/plugin-openspec/test/skill-provider.test.ts:494-513`). New wording must replace or
  condense existing prose. Rulebook flow summaries are in
  `packages/plugin-openspec/src/host/rulebook.ts:82,97`; generated copies live in
  `packages/plugin-openspec/lib/**` and `packages/setup/node_modules/@dsh-studio/plugin-openspec/**`.

## Decisions

1. **Put the simplification pass inside each behavior-changing task after GREEN and before lane
   review.** The author has the task context loaded, the lane reviewer sees the final code, and no
   separate phase or artifact is created. The pass is bounded to the task and its direct
   dependencies, preserves behavior and public contracts, keeps tests green, and may conclude that
   no safe simplification exists.
2. **Put a change-scoped seam pass before conformance and the full gate.** Cross-lane duplication
   is visible only after lanes merge, while the full gate and integration review must inspect the
   final tree. If the seam pass changes code, the affected lane reviews are stale under the
   existing rule: refresh them and rerun affected checks before conformance and the full gate.
   This cost is explicit instead of hiding a late edit after review.
3. **Keep the pass small and non-blocking on taste.** The pass looks for objective removable
   things introduced by the change: duplicate mechanisms for one responsibility, duplicate state
   or rules, and unnecessary adapters. It has no line-count target, no new artifact or user gate,
   and does not make style or optional simplification comments blocking. Large architectural
   restructuring remains the separate opt-in `refactoring` change.
4. **Update the guidance by replacement and guards by tests.** Extend the delivery-guidance test
   first and expect RED, then update `delivery-guidance.md` within the existing 10,240-byte budget
   and update the Propose/Apply rulebook summaries. Extend `rulebook.test.ts` first and expect
   RED for the new summary obligations. Regenerate `lib/**` and setup-vendored copies with
   `pnpm build` and `pnpm gen`, then confirm no unrelated generated drift.

## Verification

- Test-first evidence: new assertions in `packages/plugin-openspec/test/skill-provider.test.ts`
  fail on the old guidance and pass after the wording change; new assertions in
  `packages/plugin-openspec/test/rulebook.test.ts` fail on the old summaries and pass after the
  rulebook update.
- Narrow checks: the two Vitest suites pass after the edits; the guidance stays within 10,240
  UTF-8 bytes and ends with a newline.
- Full gate: `pnpm check`, `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`,
  `openspec validate add-green-refactor-pass --strict`, and a clean `git diff --exit-code` after
  `pnpm build` on the integrated tree.
- No user-visible runtime behavior changes; GIF evidence records why it is not applicable.

## Alternatives and trade-offs

- **Only a final seam pass:** catches cross-lane duplication but leaves each task unreviewed
  before lane review and requires fixing everything late; rejected.
- **Invoke the full `refactoring` skill for every change:** too much audit, ROI and approval
  overhead for small changes; rejected.
- **Add blocking code-quality findings to reviews:** could reduce clutter but expands the
  reviewer's blocking powers and re-review cost; left as a separate future decision. The pass is
  an obligation to attempt, not a requirement to reach a negative line delta.

## Risks

- The seam pass can stale lane PASS records; the spec requires refreshing affected lane reviews
  and rerunning affected checks so this cost is visible and deterministic.
- The guidance is test-guarded as text, not runtime behavior; independent spec, lane and
  integration reviews verify the semantic contract and the recorded pass.
- Budget headroom is only 29 bytes; the guidance edit must compress existing prose without
  dropping tested obligations.
