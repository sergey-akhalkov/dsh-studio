# Spec Review

- **Change**: `switch-recorder-to-mp4`
- **Plan author**: `lead`
- **Verdict**: PASS
- **Reviewer**: spec-reviewer-mp4-r4 (preferred Codex via subagent_codex, fresh read-only non-author session; no fallback)
- **Session**: spec-reviewer-mp4-r4
- **Reviewed commit**: da137cbd80f9a393fc26086eb6c6df13e026ac5d
- **Current status**: plan-review PASS recorded; implementation has not started
- **Scope**: `proposal.md`, `design.md`, `tasks.md`, `specs/computer-use-recording/spec.md`, `specs/telegram-bridge/spec.md`, `specs/openspec-delivery-flow/spec.md`, plus relevant main specs, source, tests and contracts at the reviewed commit
- **Method**: static read-only review; the reviewer made no edits and ran no builds, installs or tests. This is not implementation approval.

## Round 1 — reviewer `spec-reviewer-mp4`, commit `2e07c69f295b71619a8505e814c39f6a601ff886`

Fresh read-only `subagent_codex` session; verdict: **FINDINGS**. Implementation and tests were not run.

### Must-fix findings and closure

1. **Vague task verification commands.** `tasks.md` tasks 1.2, 1.3, 2.1 and 2.2 named no concrete files/commands, and task 1.2 left the test-file choice open. **Repair:** task 1.2 now creates `packages/plugin-computer-use-recorder/test/mp4-validation.test.ts`; tasks 1.1–1.4, 2.1–2.2 and 3.1 name exact vitest commands, expected RED and expected exit 0. **Closed** in `aa4a05438`.
2. **Missing colored-text and color acceptance evidence.** `design.md` risks promised 1:1 colored-text/color comparison and a skill limitation note that tasks 1.5–1.6 did not require. **Repair:** task 1.5 requires the `SKILL.md` 4:2:0 chroma limitation and lossless-master-removal note; task 1.6 requires a disposable fixture with small saturated colored text on light/dark panels and colored shapes, a 1:1 stage-vs-MP4 frame-crop comparison, explicit legibility/no-unexplained-color-shift acceptance criteria and evidence recorded in `reviews/ui/recorder-mp4-acceptance.md`. **Closed** in `aa4a05438`.
3. **No strict rejection of decoder corruption.** `design.md` D3 and task 1.2 could accept a structurally valid MP4 with damaged H.264 payload because frame counts/duration alone do not reject recoverable decode errors. **Repair:** D3 and task 1.2 now require FFmpeg `-xerror -err_detect explode`, rejection of decoder error/corruption diagnostics, and a negative fixture with valid MP4 boxes and corrupted H.264 payload that must not be published or cause master deletion. **Closed** in `aa4a05438`.
4. **Stale motion evidence after a late tree change.** Tasks 4.6–4.7 allowed attaching a recording made before a final merge/rebase/base or code change. **Repair:** task 4.6 and 4.7 now require repeating task 4.6 after any tree change, new integration PASS and before opening/updating the PR; stale motion evidence must not be attached or retained. **Closed** in `aa4a05438`.

## Round 2 — reviewer `spec-reviewer-mp4-r2`, commit `aa4a05438c0ebf44f8d5ac8d5ff833b4188a0295`

Fresh read-only `subagent_codex` session; verdict: **FINDINGS**. Four round-1 findings were verified closed.

### Must-fix finding and closure

1. **Generated-output order.** Task 4.1 ran `pnpm gen` before `pnpm build`, but the setup vendor generator copies the already-built `packages/*/lib/**`; `gen:check` would fail after the build changes those files. **Repair:** task 4.1 and `design.md` Risks now require `pnpm build → pnpm gen → pnpm gen:check → pnpm validate:repo`, explicitly noting that a preliminary `pnpm gen` must be repeated after the build. **Closed** in `f89f5a392`.

## Round 3 — reviewer `spec-reviewer-mp4-r3`, commit `f89f5a392a7ce2c0eca7eb253408362bf855790d`

Fresh read-only `subagent_codex` session; verdict: **PASS**.

Verified all six plan documents, complete MODIFIED requirement blocks, consistency with main specs, source and test contracts: MP4 validation/publication and master deletion, Telegram animation classification and mesh MIME, prompt/guidance byte budgets, migration, RED/GREEN task shape, independent lane/final reviews, and final motion evidence with repeat-after-change rule. Confirmed the generation order repair (`build → gen → gen:check → validate:repo`) and that all prior repairs remain. No blocking findings; no new findings. Static review only; builds and tests were not run by the reviewer.

## Round 4 — reviewer `spec-reviewer-mp4-r4`, commit `da137cbd80f9a393fc26086eb6c6df13e026ac5d`

Fresh read-only `subagent_codex` session (configured Codex reviewer, no fallback); verdict: **PASS**.

Reviewed the current commit after merging `origin/main` (`0cea9cbff653ff887ec9a3170f133b7ab9358a77`) and recording `reviews/delivery.json` (`da137cbd8`). Git confirmed that all six plan documents (proposal, design, tasks and three delta specs) are unchanged since `f89f5a392a7ce2c0eca7eb253408362bf855790d`. Verified requirements and complete MODIFIED blocks, traceability, MP4 encode/validation contracts, publication and master deletion, Telegram/MIME, guidance budgets, migration, RED/GREEN tasks, independent lane/final reviews and final build/gen gates. No blocking or new findings. `spec-review.md` is consistent with current plan inputs; `delivery.json` records the open plan PR and does not authorize Apply before owner merge. Static review only; the reviewer made no edits and ran no builds, installs or tests. This is not implementation approval.
