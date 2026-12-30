# Spec Review

- **Reviewer**: Subagent (`spec-reviewer-1`; fresh read-only Subagent fallback in this session because the preferred Codex tool `subagent_codex` was not callable)
- **Session**: `spec-reviewer-1` (same reviewer for the repair round; earlier rounds used fresh read-only Codex subagents that could not accept follow-ups)
- **Reviewed commit**: f5be11b9f
- **Verdict**: PASS
- **Findings**: none open
- **Redaction**: no credentials, tokens, API keys, passwords, or other secret values were present in the reviewed artifacts or reviewer requests; nothing secret was transmitted or repeated.
- **Validation**: `openspec validate add-automation-task-goals --strict` passed.

## Findings and closure

### Round 1 (commit `479aae1b1`) — FINDINGS, all must-fix (Codex)

1. Recoverable technical states (technical pauses and retryable `queue-failed`/`prompt-rejected` blocks) could interrupt a started occurrence because recovery was limited to active/validated-stop states.
   - Closure: restored durable continuation classification covering technical pauses, retryable blocks, and validated-stop waiting; occurrence lifetime, restart recovery, and real-driver tests cover those transitions.
2. Owner Stop during the bootstrap/initial admitted turn was not durably distinguished from recoverable work and could be revived after restart.
   - Closure: durable owner-control classification now reads persisted session events, keeps owner Stop/pause non-recoverable, governs cold recovery/re-arm and the read-only `goalLoop` continuation query, and is tested across restart before/after occurrence interruption persistence.
3. Duplicate delivery of generic non-deferred scheduled tasks suppressed only the second goal, not repeated task execution.
   - Closure: added the durable `agent/pre-step` duplicate guard for target-`new` reminders using Schedule task id plus occurrence instant in durable session history, with zero repeated tool/model effects tested including after restart.
4. Finish replay after journal persistence returned `already-finished` without stored outcome evidence, stranding an already finished occurrence.
   - Closure: `already-finished` now returns persisted terminal outcome evidence; crash-after-persistence regression and standard-round completion are specified and tasked.

### Round 2 (commit `21af1dce2`) — FINDINGS, three residual must-fix (Codex)

1. Restart interruption text still classified all paused goals as interrupted.
   - Closure: limited to owner-paused/non-recoverable goals and explicitly excluded recoverable technical pauses.
2. Scheduled state policy unconditionally resumed active disarmed goals, conflicting with durable owner Stop.
   - Closure: scheduled resume now requires durable recoverable classification; added a later eligible delivery scenario and task coverage.
3. Finish replay completion could include `unknown`/`interrupted` occurrences.
   - Closure: `already-finished` outcome evidence is limited to recorded terminal finishes; `unknown`/`interrupted` replay returns `recorded: false, reason: interrupted`, provides no completion evidence, and has negative test coverage.

### Round 3 (commit `a65bc6b03`) — PASS (Codex)

All prior must-fix findings are closed. No new defects found. Requirements, design, lane tasks, risks, and migration remain consistent and feasible against installed DSH `0.4.0-rc.1` contracts. Approved Explore decisions are preserved in the planning artifacts.

### Round 4 (commit `6d4168de3`) — FINDINGS, one documentation must-fix (Subagent fallback)

1. `proposal.md:16` still claimed a bounded full-lifecycle scenario "using real Schedule" for the Dependencies lifecycle suite, contradicting `proposal.md:35` and `tasks.md:21`, which split real installed `dsh-schedule` into `schedule-service.integration.test.ts` and use the deterministic `FakeSchedule` test double in `full-lifecycle.integration.test.ts`.
   - Closure: `proposal.md:16` now describes the two-suite integration matrix accurately (real `dsh-schedule` + Dependencies in `schedule-service.integration.test.ts`; deterministic `FakeSchedule` lifecycle coverage with real DSH services in `full-lifecycle.integration.test.ts`).

### Round 5 (commit `4e3e29114`) — PASS (Subagent fallback, same reviewer)

The `proposal.md:16` repair resolves the only must-fix finding and matches `proposal.md:35`, `tasks.md:21`, and the unchanged specs and design. No must-fix or optional findings remain.

### Round 6 (commit `f5be11b9f`) — PASS after `origin/main` merge (Subagent fallback, same reviewer)

`origin/main` at `1b49ea8e2` (v11.0.0-rc125, installed DSH `0.4.0-rc.2`) was merged in `7fa55d96f`; merged vendored outputs were refreshed in `d1edca6f9`, and `design.md:5` now records the original rc123/rc.1 check and the merged rc125/rc.2 verification. The only planning change since `4e3e29114` is `design.md:5`; proposal, tasks, delta specs, and metadata are unchanged. The cited async Schedule `view`, reminder framing, goal operations, authority checks, and driver retryable codes remain available in rc.2, and the two-suite split remains consistent. No must-fix or optional findings.
