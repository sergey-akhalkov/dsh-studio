# Design

## Context

See `proposal.md` — Why. The change lives in `packages/plugin-openspec`: the Host plugin
currently registers skill guidance, read-only panel routes, an archive route and a private CLI
runtime, but no review admission. The client derives phases from task counts
(`src/host/change-list.ts`, `src/client/panel.ts`), while delivery guidance is appended only to
`openspec-propose`, `openspec-update-change` and `openspec-apply-change`; Explore receives a
separate addendum (`src/host/skills.ts`, `src/host/explore-guidance.ts`). Upstream cached skills are
read-only, including Explore's `references/create-change.md`.

The installed target is DSH 0.4.0-rc.1. Its verified seams are:

- `llm/stream` is a waterfall wrapping every model call; a loop-built `GenerateOptions` carries
  `sessionId` and ordinary conversation requests leave `purpose` unset. Chunks expose
  `block-start`, `text-delta`, `reasoning-delta`, `tool-call-delta`, `block-end`, `usage` and
  `finish`. The Agent loop forwards those chunks into `agent/assistant-stream`, from which the
  client renders live output.
- `agent/turn-stopping` is awaited before the turn closes and a listener can `agent.steer(...)` the
  loop into another step. The assistant message is persisted before `turn-stopping`, so it cannot
  hide text by itself.
- `tools/result` observes completed tool outcomes; `tools/pre-execute` and `tools.guard()` can deny a
  tool call before dispatch. Agents in a child context keep their own session log and tool scope.
- `reviewers.ts` already owns `reviewers.spec`, the fixed candidate order and the Host-effective
  choice based on registered reviewer tools. Reviewer availability is observational; a registered
  tool can still be hidden from a particular session.

## Goals / Non-Goals

**Goals:**

- One Host-owned admission state per active change and exact plan revision, used by plan handoff,
  panel readiness, Apply and implementation guards.
- No model text or reasoning reaches the user's live stream from a bound session until its plan
  admission is current PASS; tool-call steps needed to review or repair remain runnable.
- A reviewer selected by the existing preference and fallback order is sufficient; unavailable
  review never becomes PASS, and draft discussion stays honest.
- Explore capture routes through Propose and always prepares a complete plan.
- A tested full-lifecycle multi-session scenario proves attribution, isolation, staleness and
  unload/reload behavior.

**Non-Goals:**

- Cryptographic authenticity, signing or anti-forgery of review records; a deliberately forged
  `reviews/spec-review.md` or a deliberate shell write outside the managed file tools is outside
  this admission's integrity boundary.
- Replacing the reviewer model, adding an auto-review subagent orchestrator, editing the OpenSpec
  CLI or cached upstream skills, or reintroducing the removed Workflows engine.
- Redesigning the panel: no new screen, route, control or layout. Existing phase/review fields and
  the existing Apply/Archive actions carry the admission state.
- Blocking lane, integration or conformance reviews; this change governs spec-review admission.

## Decisions

### D1 — Admission is derived from the full plan digest and the review record

The admission module reads the change's plan inputs from the workspace: `proposal.md`, `design.md`,
`tasks.md`, delta specs and tracked files under `design/approved/`, with `.openspec.yaml` determining
whether delta specs are required. Missing required planning artifacts yield `incomplete`. The digest
covers every file under the change directory except `reviews/**`; `tasks.md` checkbox markers are
normalized before hashing, so checkbox-only progress does not stale a PASS while any task text edit
does. Uncommitted edits are hashed too, so an uncommitted plan change stales a prior PASS.

`reviews/spec-review.md` is parsed for the reviewer/session identity, `Reviewed commit`, verdict
and findings. A PASS is current only when the verdict is PASS, the reviewed commit resolves and the
digest of the plan inputs at that commit equals the current working-tree digest. A matching verdict
of FINDINGS yields `findings`; a PASS with a different digest yields `stale`; no usable review
yields `pending` unless the reviewer route is unavailable. `reviews/**` changes never stale a PASS.
The Markdown record remains the portable Git artifact; no Host-signed JSON replaces it.

Alternatives rejected: trusting only `HEAD` misses uncommitted plan edits and conflates review-record
commits with plan input changes; hashing `tasks.md` naively makes checking a task invalidate PASS;
requiring a private admission database would make Git portability and review records diverge.

### D2 — Reviewer routing stays preference-based; only current PASS opens the gate

The admission consumes the existing spec-review route from `reviewers.ts`: the saved preference
first, then Codex, Claude and the native Subagent, with a fallback candidate used only when the
preferred route is technically unavailable before a verdict. A valid FINDINGS verdict keeps the
reviewer and blocks admission until a repaired plan passes. The review record may name the actual
reviewer and session; Codex is not mandatory.

A candidate is callable when it is registered for the session's effective tool surface. If no
candidate is callable, or every callable candidate fails before returning a verdict, the state is
`unavailable`, never PASS. A later successful review replaces it with `pending`/`pass` as
appropriate. The Host does not start an automatic reviewer; the session runs the configured
reviewer through the existing tools, and the gate's steer names the next action.

### D3 — Controlled publication happens at `llm/stream`

The Host tracks which changes a session authored or edited from its durable `tools/result` evidence
(write/edit/apply_patch under `openspec/changes/<name>/` excluding `reviews/**`, or a successful
`openspec new change <name>` command), supplemented by the change worktree/workspace binding for
delegated sessions. The binding is rebuilt from the session log before gating after reconnect or
reload. Unrelated sessions and auxiliary/purpose-tagged requests pass through untouched.

For a bound session, the `llm/stream` listener buffers the entire model attempt before releasing
anything to `agent/assistant-stream`:

- After `finish`, it re-evaluates the admission. If the session has a current PASS and no buffered
  tool call is blocked by the implementation guard, the original chunks are released unchanged.
- If any bound change lacks current PASS, a buffered tool-call response releases only tool-call
  blocks and the terminal metadata needed to execute the tool; text and reasoning blocks are
  withheld so the plan cannot be displayed as a preamble. A text/reasoning-only response is dropped
  and replaced by a deterministic notice naming the change and the next review action; the loop
  then reaches `agent/turn-stopping`, which steers the session to run the independent reviewer.
- In `unavailable`, text is allowed as draft discussion, but the listener prepends a deterministic
  visible notice that review is not completed and keeps plan handoff and Apply closed. Findings and
  stale states remain gated until repaired and passed.
- On cancellation, turn abort or plugin unload, the buffer is discarded and no late chunk is
  released. The buffer is bounded to one request per bound session and cleaned on stream settle.
- A successful PASS is rechecked at release time, so an edit made by another session while a
  response was buffered stales the attempt before any text is released.

This is the earliest DSH seam that sees the full model attempt before the client receives live
chunks. `agent/request-finish` can discard an attempt but only after its stream was published;
`agent/turn-stopping` runs after message persistence. Neither can prevent first visible text.
`llm/stream` buffering replaces the response before `AssistantStreamAccumulator` sees it, and its
`sessionId` lets the gate stay per-session.

### D4 — One admission is shared by all managed surfaces

`WorkspaceChange` and change detail gain a read-only `review` field with the admission state and
bounded facts (reviewer, reviewed commit, reason). `changePhase` returns `planning` instead of
`ready-to-apply` unless the admission is current PASS; the client derives readiness from the same
field. Apply is disabled with the reason that spec review has not passed when the admission is not
current PASS, and otherwise keeps its existing draft-fill behavior. Archive remains task-completion
gated and unchanged.

The Host installs one `tools/pre-execute` guard for managed file-mutation tools (`write`, `edit`,
`apply_patch`) in bound sessions: while a bound change lacks current PASS, paths outside that
change's planning directory and `reviews/` are denied with cause and next action. The guard is
carried to delegated sessions through the shared change worktree/workspace binding, and planning
writes under the change directory remain allowed. Arbitrary shell commands are explicitly outside
this managed guard; a deliberate shell bypass is not the forgotten-workflow failure being fixed.

### D5 — Explore capture hands off to Propose with a full plan

The Explore addendum and rulebook state that accepting a request to create a change means loading
`openspec-propose` and following its complete planning workflow; `references/create-change.md` is
not a terminal workflow and every captured change is a complete plan. The cached upstream Explore
skill is untouched. The delivery guidance describes the reviewer by the configured spec-review route
with fallback allowed, repeats the single no-handoff/no-implementation invariant, and adds the
unavailable-review rule. Existing guidance budgets and skill-precedence behavior remain enforced.

## Risks / Trade-offs

- Buffering delays every response from a session bound to an active change until the model attempt
  finishes, including responses after PASS; this is the cost of preventing a mid-stream stale PASS
  from leaking text. Mitigation: buffer only ordinary requests for bound sessions, not auxiliary
  calls or unrelated sessions.
- A model can still write a plan through a deliberate arbitrary shell command, and a forged review
  record can claim a PASS. Both are outside the integrity boundary and are documented rather than
  hidden; the goal is forgotten workflow, not an adversarial sandbox.
- A review tool registered in the Host may be hidden by a session preset; the admission treats
  the session-effective surface as authoritative and reports unavailable honestly instead of
  assuming callability from registration alone.
- Existing active changes without a machine-recognized record become pending/unavailable until
  reviewed; no forced migration or invented PASS. The read model and parser report why a record is
  unusable.
- Buffering/stream rewriting sits on the `llm/stream` contract; a future DSH version must preserve
  `sessionId`, chunk ordering and finish metadata. The pinned floor is `>=0.4.0-rc.1`; tests cover
  text, reasoning, tool-call, usage, finish, abort and unload paths.
- Session attribution can miss a hand-built shell write; worktree/workspace binding covers the
  managed delegated path, and a missed binding is an honest coverage gap, not a reason to admit an
  unreviewed plan.

## Migration Plan

Deploy the plugin source and regenerate `lib/**` and the vendored setup copy with `pnpm build` and
`pnpm gen`. Existing review records that carry the required fields become usable immediately;
others show pending/unavailable until a fresh independent review. Rollback removes the new Host
listeners and admission fields; existing Markdown records and OpenSpec artifacts stay untouched.
