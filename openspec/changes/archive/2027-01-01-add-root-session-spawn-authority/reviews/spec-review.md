# Spec Review — add-root-session-spawn-authority

- Change: `add-root-session-spawn-authority`
- Worktree: repository worktree `add-root-session-spawn-authority`
- Branch: `add-root-session-spawn-authority`
- Base commit: `4959b05e0ccadb0bb2cca0c9795ef6036413d018`
- Reviewed commit: `3d27037dc9fdfc85d7e6ffd206a2b796fa35e26c`
- Reviewer route: preferred Codex, fresh independent read-only `subagent_codex` sessions
  (the Codex backend does not support follow-up messages, so each repair round used a fresh
  non-author Codex session); no credentials, tokens, keys, passwords, or cookies were included
- Reviewers: `spec-review-root-session-spawn` at `78a315fba`;
  `spec-rereview-root-session-spawn` at `b529cbc98`;
  `spec-rereview-spawn-3` at `b5df5e083`;
  `spec-rereview-spawn-4` at `2204f0468`;
  `spec-rereview-spawn-5` at `27d5e7672`;
  `spec-rereview-spawn-6` at `3d27037dc`
- Review date: 2026-12-30
- Scope: `proposal.md`, `design.md`, `tasks.md`, and delta specs
  `specs/session-spawn-authority/spec.md`, `specs/remote-agents/spec.md`,
  `specs/portable-setup/spec.md`, checked against the fresh worktree, existing main specs,
  `plugin-remote-agents`, setup/generation contracts, and installed DSH `0.4.0-rc.1` sources
- Validation: `openspec validate add-root-session-spawn-authority --strict` passed at
  `3d27037dc`

## Verdict

**PASS** at `3d27037dc9fdfc85d7e6ffd206a2b796fa35e26c`

No blocking findings remain. Reviewers made no file changes and wrote no review record.

## Review history

- `78a315fba` — **BLOCKERS** from `spec-review-root-session-spawn`: three findings (Schedule task
  retargeting could transfer a grant; finite child quotas did not bound delegation depth; queued
  prompt delivery was confused with completion after a cancelled turn).
- `b529cbc98` — **BLOCKERS** from `spec-rereview-root-session-spawn`: hidden Schedule
  retarget-then-restore before pre-step could still grant an existing session. Depth and wait
  findings were confirmed closed.
- `b5df5e083` — **BLOCKERS** from `spec-rereview-spawn-3`: retarget while the plugin was unloaded
  could restore the target before reload; persisted policies remained active. Installed-guard
  path was confirmed closed.
- `2204f0468` — **BLOCKERS** from `spec-rereview-spawn-4`: an old queued `new_once` delivery in the
  same pinned session could receive a grant after reload and owner reapproval. Unload/reload
  suspension and dynamic `new` freshness were confirmed closed.
- `27d5e7672` — **BLOCKERS** from `spec-rereview-spawn-5`: pre-step could race the Schedule
  receipt commit and refuse a fresh delivery or see a previous receipt. Receipt identity and
  freshness for both targets were confirmed closed.
- `3d27037dc` — **PASS** from `spec-rereview-spawn-6`; all prior causes were closed and no new
  blocking findings were reported.

## Closed findings

1. **Schedule target transfer.** `schedule_edit` can replace a task target with `this_session` or
   another target without owner authority. The plan now pins the owner-approved `new`/`new_once`
   target kind, workspace, preset, or reserved session id; guards the local Schedule edit/delete
   entry point synchronously and durably suspends the policy before mutation; suspends all
   persisted policies on startup/reload or guard coverage loss; and requires owner reapproval in
   the current continuous guard interval. Dynamic `new` grants require a session created after
   the latest approval; `new_once` accepts only its pinned same-id transition.
2. **Hidden retarget restored before pre-step or during unload.** The guard latches suspension
   before the write, and startup/reload suspends persisted policies before any grant path. The
   delivery itself is bound to the latest approval through the Schedule receipt's `messageId`,
   `targetSessionId`, and `deliveredAt` (with `new` session `createdAt` freshness too), so an old
   queued delivery in the same session remains refused after reapproval.
3. **Unbounded recursive delegation.** Grants carry finite remaining depth plus active/total/rate
   limits; child depth is at most parent depth minus one, expiry/scope cannot widen, depth zero
   forbids granting children, and target Hosts reject malformed or inflated forwarded grants.
   Cross-PC chain tests are required.
4. **Queued prompt mistaken for completion after cancel.** Wait requires a committed
   `user/message` with matching `source.rpcId`, terminal end of its associated turn, and no
   pending instance; queued rpcId delivery evidence and cancelled previous turns cannot satisfy
   completion. Timeout returns state/cursor without stopping.
5. **Pre-step versus receipt commit race.** Pre-step waits within one finite shared deadline for
   the specific Schedule receipt using `schedule/changed` and bounded view/history re-reads before
   returning the decision. Confirmed fresh receipts grant before the model step; timeout, cancel,
   unload, missing, mismatched, or older receipts grant nothing while preserving messages and
   other pre-step listeners.

## Verified grounds

- Installed DSH `0.4.0-rc.1` Schedule tools map `this_session` to an existing-session target,
  `schedule_edit` allows target replacement, and `ScheduleService.history` exposes delivery
  records with `messageId`, `targetSessionId`, and `deliveredAt`.
- The Schedule runtime queues a message before flushing the session and committing its receipt,
  confirming the need for bounded pre-step confirmation waiting.
- `SessionHeader.createdAt` is immutable epoch-millisecond metadata usable for dynamic `new`
  freshness; Schedule `new_once` transitions to `session` with the same reserved session id.
- Installed DSH session controller exposes `create`, `prompt`, `wait`, and cancellation semantics
  used by the Host-only lifecycle tools; DSH subagents remain caller-workspace-bound and cannot
  replace cross-workspace root spawning.
- Remote agents and setup contracts support an optional authenticated transport, owner-device
  proof forwarding, and a default-enabled Host-only plugin while keeping Remote agents disabled
  by default.
- This is a Host-only plan with no Client or CLI UI surface in scope; no visual prototype or
  journey-variant choice applies. Lane ownership, lane reviews, full lifecycle coverage,
  conformance, full gate, integration review, GIF-not-applicable note, and PR branch/mergeability
  tasks are present.
