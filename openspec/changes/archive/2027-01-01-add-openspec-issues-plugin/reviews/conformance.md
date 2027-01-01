# Conformance — add-openspec-issues-plugin

Final-tree evidence is grouped by requirement. Test files live under `packages/plugin-openspec-issues/test/`; implementation modules live under `packages/plugin-openspec-issues/src/host/`.

## openspec-issue-orchestration

| Requirement | Implementation and evidence |
| --- | --- |
| Explicit bindings and opt-in activation | `config.ts`, `index.ts`; `host/config.test.ts`, `packaging.test.ts`, `host/plugin.test.ts` prove invalid/empty configuration starts no timer or scan and the shipped row is disabled. |
| Stable binding scope | `config.ts:validateBindingChanges`; `host/config.test.ts` rejects moved scope/workspace/target/preset while allowing tuning and credential rotation. |
| One active coordinator per binding | `ownership.ts` kernel-owned `node:net` lease; `host/ownership.test.ts` covers live exclusion, crash release, N contenders, long hold, epoch fencing and path aliases. |
| Host-driven reconciliation | `reconciler.ts`; `host/reconcile.test.ts` covers activation, coalescing, jitter after settlement and idle scans without sessions. |
| Bounded incremental observation | `provider-github.ts` overlap cursor, `provider-onedev.ts` pagination/cursors, `reconciler.ts` full/delta windows; `host/providers/*.test.ts`, `host/reconcile.test.ts`. |
| Provider limits and failure isolation | Provider transports bound pages/time/rate limits; `host/reconcile.test.ts` covers backoff, healthy-binding isolation and per-item isolation. |
| Durable work item identity | `engine.ts` verified bot marker recovery and item records; `host/work-items.test.ts` covers marker before session, lost-index recovery and forged markers. |
| Idempotent lead-session creation | `engine.ts`, `sessions.ts`, `host-sessions.ts`; `host/work-items.test.ts` covers deterministic reservation, unknown create adoption and concurrent first work. |
| Single lead session across phases | `engine.ts`; `host/workflow-integration.test.ts`, `host/real-adapter-workflow.test.ts`, `host/work-items.test.ts` cover one session through phases, missing-session parking and explicit rebind. |
| Serialized jobs and fresh generations | `engine.ts` per-item locking and generation checks; `host/jobs.test.ts`, `host/gateway.test.ts` cover coalescing, command changes and stale publication refusal. |
| Idempotent prompt delivery | `engine.ts`, `host-sessions.ts`, `sessions.ts`; `host/jobs.test.ts` covers stable request ids, unknown delivery recovery, missed event replay and restart. |
| Durable publication outbox | `outbox.ts`, `engine.ts`, `store.ts`; `host/outbox.test.ts` covers durable intent, content-verified adoption, definite refusal, unknown parking, retry without session creation and artifacts. |
| Idempotent comments and artifacts | `provider-github.ts`, `provider-onedev.ts`, `engine.ts`; provider tests cover marked in-place updates/adoption and artifact read-back; `host/outbox.test.ts` covers recovery. |
| Idempotent pull-request publication | Provider adapters and `engine.ts`; `host/providers/github.test.ts`, `host/providers/onedev.test.ts`, `host/outbox.test.ts` cover marker/branch adoption, stale content parking and no replacement for closed-unmerged PRs. |
| Label transitions preserve unrelated state | `workflow.ts`, `engine.ts`; `host/workflow.test.ts`, `host/gateway.test.ts` cover exact owned labels, transition identities, display repair and preservation of unknown labels. |
| Dedicated bot identity and authorization | Provider actor/auth checks, maintainer checks in `engine.ts`; provider suites and `host/workflow-integration.test.ts` cover bot-authored events, scope widening and credential failures. |
| Provider capability contract | `provider-contract.ts`, both adapters; provider suites cover capability declarations, unsupported operations and explicit HTML refusal/Markdown fallback. OneDev reports `labels=false` because its API cannot mutate one issue label without replacing the set; unsupported label transitions park in `attention` instead of overwriting concurrent labels. |
| Durable state validation and operator visibility | `store.ts`, `status.ts`, `commands.ts`; `host/store.test.ts`, `host/commands.test.ts`, `host/plugin.test.ts` cover corrupt state refusal, sanitized status, retry and rebind. |
| Clean unload and restart recovery | `reconciler.ts`, `host-sessions.ts`, `index.ts`, `engine.ts`; `host/lifecycle.test.ts`, `host/reconcile.test.ts`, `host/plugin.test.ts` cover timer/tool/listener cleanup, late owner fencing and disk restart. |

## openspec-issue-workflow

| Requirement | Implementation and evidence |
| --- | --- |
| Intent labels are the only phase commands | `workflow.ts`; `host/workflow.test.ts`, `host/gateway.test.ts` cover single/multiple intents and status-label non-commands. |
| Managed label lifecycle and ownership | `workflow.ts`, `engine.ts`; `host/workflow.test.ts`, `host/workflow-integration.test.ts` cover publication/merge transitions, PR label repair and preservation of other labels for providers with exact label mutation. OneDev label operations refuse explicitly and park before a phase transition. |
| Review feedback resumes the same owner | `engine.ts`; `host/jobs.test.ts`, `host/workflow-integration.test.ts` cover coalesced comments, same session and no bot loop. |
| Explore publishes analysis without code | `phases.ts`, `engine.ts`; `host/workflow-integration.test.ts`, `host/real-adapter-workflow.test.ts` cover verified summary/read-back, in-place updates and answers. |
| Propose publishes only a reviewed plan | `workflow-scenario.ts` external-gate scenarios plus engine gateway; `host/workflow-integration.test.ts` checks locked/negative gate outcomes and plan-only publication, prompt skill routing checks `openspec-propose`. |
| Plan feedback preserves review currentness | `workflow-scenario.ts`, `host/workflow-integration.test.ts` cover stale PASS, fresh review and same-PR update. |
| Plan completion requires verified merge | `engine.ts`, `workflow.ts`; `host/workflow.test.ts`, `host/real-adapter-workflow.test.ts` cover wrong branch, missing commit, merged current iteration and Apply unlock. |
| Apply uses the accepted plan and existing gates | `workflow-scenario.ts`, `host/workflow-integration.test.ts`, real-adapter tests cover admission/fresh branch/rechecks and prompt skill routing `openspec-apply-change`. |
| Implementation feedback and merge completion | `engine.ts`; `host/workflow-integration.test.ts`, `host/real-adapter-workflow.test.ts` cover rechecks, exact base merge and done without release/archive. |
| Archive waits for implementation and release evidence | `workflow-scenario.ts`, `host/workflow-integration.test.ts` cover missing release evidence parking, retry, archive-only PR and merge completion; prompt skill routing checks `openspec-archive-change`. These end-to-end phase completion scenarios use the provider-neutral test provider; real OneDev publication/merge-fact scenarios are covered separately and stop before label transitions because exact label mutation is unavailable. |
| Existing OpenSpec governance remains authoritative | `phases.ts` selects the existing skill for each phase; gateway tests reject merge/release/approval/bypass labels; integration tests verify orchestrator publishes only provider-verified effects and does not duplicate skill rules. |
| Questions and scope decisions use the issue | `engine.ts`, `phases.ts`; `host/workflow.test.ts`, `host/workflow-integration.test.ts` cover material question publication, waiting state and scope-widening refusal. |
| Pending owner questions survive until answered | `engine.ts`, `store.ts`; `host/outbox.test.ts`, `host/workflow-integration.test.ts`, `host/workflow.test.ts` cover pre-publication and in-review questions, disk restart, one follow-up, atomic question recovery and no reopening answered questions. |
| Release closeout and issue state stay independent | `engine.ts`; `host/workflow-integration.test.ts` verifies archive merge never calls a release/closeout path or closes the issue; existing closeout remains outside this plugin. |

## Proposal goals, design decisions and non-goals

- Opt-in disabled package and generated setup: `packaging.test.ts`, `gen:check`, `validate:composition`, `validate:installer`.
- Deterministic Host timer, not a scheduled model: `reconcile.test.ts`, `plugin.test.ts`.
- One lead session per issue with separate reviewer/worker simulation: `work-items.test.ts`, `workflow-scenario.ts`, `workflow-integration.test.ts`.
- Durable item/outbox state and kernel-owned local lease: `store.test.ts`, `ownership.test.ts`, `outbox.test.ts`, `lifecycle.test.ts`.
- GitHub and OneDev adapters with separate bot credential provider and honest capabilities: provider suites, `real-adapter-workflow.test.ts`.
- Existing OpenSpec gates and human merge retained; no automatic merge/release/archive/closeout: gateway/workflow/integration tests.
- Non-goals (distributed failover, tracker mirroring, multi-repository aggregation, dashboard/UI, live provider calls in tests) have no implementation path added and are recorded in proposal/design.

This change has no visible product interface; no prototype, rendered UI evidence, or motion recording applies. Verification is source/contract/unit/integration evidence plus repository gates.

## Provider capability boundary

GitHub supports exact label add/remove and complete phase transitions. OneDev supports issue/comment/PR reads, marked comment and PR publication, merge-fact observation and artifact capability checks, but its issue label update cannot be expressed as an exact single-label mutation without replacing the whole label set. The concrete OneDev HTTP backend therefore declares `labels=false`; the engine refuses the transition and parks the work item instead of risking concurrent human labels. Current OneDev cannot complete a phase until its adapter gains a verified exact-label or conditional-write operation. The provider-neutral end-to-end scenarios and real GitHub adapter exercise complete phase transitions; real OneDev scenarios exercise publication/read-back and merge facts up to that explicit capability boundary.
