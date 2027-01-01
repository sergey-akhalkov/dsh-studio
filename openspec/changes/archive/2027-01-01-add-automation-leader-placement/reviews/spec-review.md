# Spec Review — add-automation-leader-placement

- Change: `add-automation-leader-placement`
- Worktree: repository worktree `add-automation-leader-placement`
- Branch: `add-automation-leader-placement`
- Reviewed commit: `6710c08550c85bb5dada0c73f85e20f471a4da63`
- Reviewer route: preferred Codex, fresh independent read-only `subagent_codex` sessions; no credentials, tokens or keys were included
- Reviewers: `spec-review-automation-placement` at `f2ce81995`; `spec-rereview-placement` at `6710c0855`
- Review date: 2026-12-29
- Scope: `proposal.md`, `design.md`, `specs/automation-placement/spec.md`, and `tasks.md`, checked against the fresh worktree, `plugin-remote-agents` contracts, the installed DSH `0.4.0-rc.1` source, and `scripts/update-dsh.ts`
- Validation: `openspec validate add-automation-leader-placement --strict` passed at both reviewed commits

## Verdict

**PASS** at `6710c08550c85bb5dada0c73f85e20f471a4da63`

No blocking findings remain. The reviewer made no file changes and wrote no review record.

## Review history

- `f2ce81995` — **BLOCKERS** from `spec-review-automation-placement`; repaired in `6710c0855`.
- `6710c0855` — **PASS** from `spec-rereview-placement`; the reviewer confirmed both prior causes were repaired on the project level and found no new blockers.

## Closed findings

1. **Empty suppression stopped the driver before its trailing queue check.** The reviewer found that an empty `enter` at step 1 returns from the turn before the loop checks remaining inbox work, so an ordinary next-turn Message behind a suppressed leader-only reminder could wait for an external wake. The repair adds an effect-local suppressed-Agent set and an `agent/status` idle listener that calls the public `Agent.wake()` when inbox input remains. It covers input queued before suppression and input appended before idle, chains through further suppressed reminders, removes both listeners on unload, and documents that unload before idle drops the deferred wake. The spec now has explicit ordinary-message continuation scenarios, and task 1.3 requires regression tests for both arrival timings and unload cleanup.
2. **Root pnpm hooks could move the DSH pin during verification.** The reviewer found that `pnpm build` and `pnpm check` run `scripts/update-dsh.ts`, which resolves and rewrites a newer compatible DSH unless skipped. The repair makes `DSH_SKIP_UPDATE=1` mandatory for every pnpm command in the change, records the platform-pin decision in design, and requires tasks 1.4 and 2.3 to assert that `dsh.json` stays at `0.4.0-rc.1` and dependency pins do not move.

## Verified grounds

- `dsh-agent/src/runtime-types.ts` exposes public `Agent.wake()` and the `agent/status` event; the installed loop emits `idle` after committing the idle phase, allowing the deferred wake to consume pending queue input without inserting a Message.
- The reminder filter targets the pinned `schedule_id_json` and `reminders_json` framing, preserves Message id and source on mixed-batch rewrites, and documents fail-open framing and plugin-unload boundaries.
- The change is Host-only with no Client/CLI UI surface, so no visual prototype or journey-variant approval is required.
- Proposal, specs, design, and tasks are traceable, including the full-lifecycle multi-session load scenario, lane review, final serial gate, integration review, and canary follow-up.
