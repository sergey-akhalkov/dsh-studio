# Spec Review

- **Change**: `rework-hindsight-cluster-memory`
- **Reviewer**: fresh read-only `subagent_codex` session `spec-reviewer-hindsight`; plan author is `lead`
- **Reviewed commit**: `f245ed554`
- **Verdict**: FINDINGS
- **Scope**: `proposal.md`, `design.md`, `specs/cluster-capability-failover/spec.md`, `specs/hindsight-memory/spec.md`, `specs/remote-agents/spec.md`, `specs/telegram-bridge/spec.md`, `specs/portable-setup/spec.md`, `tasks.md`, existing specs/contracts/source as needed.

## Blocking findings

1. **No executable first-initialization path.** `hindsight-memory` requires every writer to restore from remote before serving and allows export only after restore, while fresh standalone/cluster setups have no existing generation and "explicit initialization" has no operation, authorization, or task. Repair: define an owner-authorized first bootstrap that creates and publishes the first verified generation, defines standalone without remote, and forbids bootstrap during failover.
2. **Mandatory fast-forward blocks recovery after an expected divergence.** An offline writer may hold unpublished commits while another writer advances remote; activation must reconcile the histories before restore. Repair: fetch both histories, retain local generations, select the winner, and publish a full-snapshot descendant of the current remote head without force or snapshot rebase.
3. **Two-voter policy misses follower loss and cold start.** The timeout is defined only from absence of the capability owner's response. When the follower goes offline or no owner has been established after startup, it is undefined when the surviving voter gains emergency authority. Repair: define peer-contact timing for owner and non-owner, the current owner's transition after losing quorum, and cold-start behavior.
4. **Telegram assumptions conflict with existing requirements.** `cluster-mesh` requires existing Telegram mesh behavior unchanged while the plan allows two emergency Hubs, and `telegram-bridge` file sharing requires an active leader lease. Repair: add the limited capability-ownership exception to `cluster-mesh`, and define and test whether file sharing is supported or explicitly refused in emergency mode.
5. **Required independent review and delivery stages are missing.** `tasks.md` has no per-lane review tasks, conformance mapping, independent integration review, conditional GIF, or final PR task with branch refresh and mergeability check; sync/archive is assigned to workflow follow-up instead of remaining owner actions. Repair: add the required lanes/reviews and final serial delivery group.
6. **Tasks do not meet the executable task contract and gate ordering.** Behavioral tasks only say "verify with tests" without failing test first, expected RED, and concrete command/result; the cross-package suite is created after the full gate and docs follow it. Repair: name RED tests, commands and expected results in each behavior task, distribute lane tests into the owning lanes, and place integration-suite creation before conformance and the final gate.
7. **Required user settings and first-run path is undefined.** Removing installer prompts leaves no specified accessible surface for configuring remote/credentials, initializing memory, or recovering from errors; the plan also lacks the interface journey, chosen variant, and approved-reference evidence required by the delivery contract. Repair: define the user-facing settings flow, concrete config schema, owner decisions, and required references before re-review.

## Status

Open — repairs in progress; no PASS recorded.
