# Spec Review

- Reviewer: Codex (fresh read-only subagent, preferred reviewer tool `subagent_codex`)
- Prior Codex subagent sessions could not accept follow-up messages; each repair round used a fresh read-only Codex session.
- Redaction: no credentials, tokens, API keys, passwords, or other secret values were present in the reviewed artifacts or reviewer requests; nothing secret was transmitted or repeated.
- Reviewed commit: `a65bc6b03` (planning artifacts; repair range `479aae1b1..a65bc6b03`)
- Verdict: PASS
- Validation: `openspec validate add-automation-task-goals --strict` passed.

## Findings and closure

### Round 1 (commit `479aae1b1`) — FINDINGS, all must-fix

1. Recoverable technical states (technical pauses and retryable `queue-failed`/`prompt-rejected` blocks) could interrupt a started occurrence because recovery was limited to active/validated-stop states.
   - Closure: restored durable continuation classification covering technical pauses, retryable blocks, and validated-stop waiting; occurrence lifetime, restart recovery, and real-driver tests cover those transitions.
2. Owner Stop during the bootstrap/initial admitted turn was not durably distinguished from recoverable work and could be revived after restart.
   - Closure: durable owner-control classification now reads persisted session events, keeps owner Stop/pause non-recoverable, governs cold recovery/re-arm and the read-only `goalLoop` continuation query, and is tested across restart before/after occurrence interruption persistence.
3. Duplicate delivery of generic non-deferred scheduled tasks suppressed only the second goal, not repeated task execution.
   - Closure: added the durable `agent/pre-step` duplicate guard for target-`new` reminders using Schedule task id plus occurrence instant in durable session history, with zero repeated tool/model effects tested including after restart.
4. Finish replay after journal persistence returned `already-finished` without stored outcome evidence, stranding an already finished occurrence.
   - Closure: `already-finished` now returns persisted terminal outcome evidence; crash-after-persistence regression and standard-round completion are specified and tasked.

### Round 2 (commit `21af1dce2`) — FINDINGS, three residual must-fix

1. Restart interruption text still classified all paused goals as interrupted.
   - Closure: limited to owner-paused/non-recoverable goals and explicitly excluded recoverable technical pauses.
2. Scheduled state policy unconditionally resumed active disarmed goals, conflicting with durable owner Stop.
   - Closure: scheduled resume now requires durable recoverable classification; added a later eligible delivery scenario and task coverage.
3. Finish replay completion could include `unknown`/`interrupted` occurrences.
   - Closure: `already-finished` outcome evidence is limited to recorded terminal finishes; `unknown`/`interrupted` replay returns `recorded: false, reason: interrupted`, provides no completion evidence, and has negative test coverage.

### Round 3 (commit `a65bc6b03`) — PASS

All prior must-fix findings are closed. No new defects found. Requirements, design, lane tasks, risks, and migration remain consistent and feasible against installed DSH `0.4.0-rc.1` contracts. Approved Explore decisions are preserved in the planning artifacts.
