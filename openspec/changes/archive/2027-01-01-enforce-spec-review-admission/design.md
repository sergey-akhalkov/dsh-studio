# Design

## Context

See `proposal.md` — Why. The plugin currently ships skill guidance, read-only panel routes, an
archive route and a private CLI runtime, but no spec-review admission. The panel derives phases from
task counts (`src/host/change-list.ts`, `src/client/panel.ts`). Delivery guidance is appended only to
`openspec-propose`, `openspec-update-change` and `openspec-apply-change`; Explore gets a separate
addendum. Cached upstream skills are read-only, including Explore's `references/create-change.md`.

The installed target is DSH 0.4.0-rc.1. Verified seams:

- `llm/stream` wraps every model call; loop-built ordinary conversation requests carry `sessionId`
  and no `purpose`. Chunks expose text, reasoning, tool-call, usage and finish blocks, and feed
  `agent/assistant-stream` before the client renders live output.
- `agent/pre-step` runs before each model step with the claimed messages and can add or rewrite
  step context; `agent/turn-stopping` is awaited before the turn closes and can steer via
  `agent.steer(...)`, but the assistant message is already persisted before it runs.
- `tools/result` observes completed outcomes; `tools/pre-execute` and `tools.guard()` can deny a
  call before dispatch. Subagent children have their own session logs and tool scopes.
- The client exposes `conversation.input.dock`, a full-width list slot above the composer card and
  timeline, scoped to the Session. The existing panel registers `sidebar.right.pane.tab` and can
  also register the chat dock entry without a new shell or route.
- `reviewers.ts` already owns `reviewers.spec`, the preference order and Host-effective selection.
  Registration is observational; session preset restrictions can still hide a tool.

## User journey and approved reference

One journey, demonstrated in four complete clickable variants A–D and the refined approved variant
E (`design/approved/index.html`, copied from the approved prototype; state captures in the same
directory):

- **Actor and goal**: a user working on an OpenSpec change understands where the work is, what is
  happening and what to do next, and never sees a plan as a result or lets implementation start
  before an independent spec-review PASS.
- **Entry**: the session starts with `/openspec-explore`, `/openspec-propose`, or an agent starts an
  OpenSpec workflow. The bottom life line appears automatically; in Explore no change exists yet.
- **Journey**: official stages **Explore → Propose → Review → Apply → Verify → Complete → Archive**.
  Propose assembles the full plan; Review includes FINDINGS and repair; PASS opens the plan in the
  OpenSpec panel and enables Apply; Verify covers all tasks checked through current integration
  PASS; Complete means the change is ready to archive; Archive is complete only after the change
  is archived. The line stays docked above the composer and timeline and always states the current
  phase/status and the next action.
- **Waits and recovery**: review in progress shows what is being checked and a cancel action;
  FINDINGS keeps the plan closed and offers repair/re-review; an unavailable reviewer shows
  «Ревью не завершено», keeps Apply and implementation closed, and allows explicitly labelled draft
  discussion; a cancelled review can be restarted.
- **Approved states**: `explore`, `planning`, `reviewing`, `findings`, `ready`, `applying`,
  `complete`, `unavailable`, `draft`, plus cancel/return controls. Captures:
  `explore.png`, `planning.png`, `reviewing.png`, `findings.png`, `ready.png`, `applying.png`,
  `complete.png`, `unavailable.png`, `draft.png`, `ready-1080.png`.
- **Selection evidence**: variants A, B, C and D were shown to the owner; after feedback the owner
  asked for an automatic life line from the start of spec flow and approved variant E with the
  exact words **«Да, вариант E»**. Approval record: `design/approved/approval.md`. The selected
  variant uses the existing OpenSpec panel as the place for plan content, findings and Apply, and
  the bottom chat life line for orientation; the rejected top strip from C is not used.
- **Nomenclature and PR-flow update**: the user subsequently required official OpenSpec stage
  names — **Explore → Propose → Review → Apply → Verify → Complete → Archive** — and separate PRs
  after Propose and Apply, choosing **«Отдельный PR на Propose и отдельный на Apply»**. This is an
  approved deviation from the six phase labels in the original E reference: layout, styling,
  placement, states and interactions stay on the same approved journey and only the phase set,
  labels/status copy and terminal Archive stage change. No alternative journey variants were
  offered because the user fixed the nomenclature and split-PR structure explicitly; the original
  A–E comparison and choice remain the layout/interaction approval. Approval addendum:
  `design/approved/approval.md`.

## Goals / Non-Goals

**Goals:**

- One canonical Host admission per change and exact plan revision, plus an explicit per-session
  overlay that never changes canonical PASS or another session's state.
- No plan handoff or implementation before current canonical PASS; fallback reviewer allowed;
  unavailable review stays honest; draft discussion is a labelled, non-handoff mode.
- Bind sessions before their first model output or implementation action, with explicit roles for
  authors, delegated implementers and reviewer children.
- A persistent OpenSpec life line in the chat dock from spec-flow entry through completion, using
  the same admission and existing panel for actions.

**Non-Goals:**

- Cryptographic authenticity or anti-forgery of review records, and deliberate arbitrary shell
  bypasses; both remain outside the integrity boundary.
- Auto-starting or orchestrating reviewer subagents, replacing the reviewer provider, modifying the
  OpenSpec CLI or cached upstream skills, or reintroducing the removed Workflows engine.
- New screens, routes, modes or visual systems beyond the approved E journey. The only new visual
  surface is the chat-bottom life line in the existing `conversation.input.dock` slot; plan,
  findings, tabs and Apply stay in the existing OpenSpec panel.
- Blocking lane, integration or conformance reviews directly; the life line reports verification
  from existing review records and tasks but admission governs spec review.

## Decisions

### D1 — Canonical admission and session overlay are separate

The canonical admission is one value per workspace + active change + plan revision:
`incomplete`, `pending`, `findings`, `stale` or `pass`. It is derived from the plan inputs and the
committed review record, is shared by every session and panel tab, and is the only source of
handoff/Apply permission. `pass` opens plan visibility and Apply; no other canonical state does.

A session overlay exists per session + change: `reviewing` (a reviewer attempt is running),
`unavailable` (no candidate is callable on that session's effective tool surface or all candidates
failed before a verdict), `draft` (the user entered draft discussion from unavailable) and
`cancelled` (the user cancelled a review). An overlay never becomes PASS and never changes the
canonical state or another session's overlay. Precedence is canonical PASS first; otherwise
`reviewing`, `unavailable`, `draft`, `cancelled`, then canonical non-PASS handling. The panel
without session context returns canonical state and Host-wide reviewer availability separately.
Two sessions with different tool surfaces see the same canonical admission; unavailable in one
does not make another session unavailable or stale.

Canonical `pending` opens the review action, not the plan. A canonical PASS recorded by one session
is immediately visible to every other session; a later plan edit stales it for all.

### D2 — Only named plan inputs form the digest

The plan digest covers exactly: `proposal.md`, `design.md`, `tasks.md`, required delta specs under
`specs/**/*.md` (unless `.openspec.yaml` declares `skip_specs: true`), and tracked files under
`design/approved/`. Every other path, including `reviews/**` and any delivery-evidence or scratch
file outside those paths, is excluded. `tasks.md` checkbox markers are normalized before hashing;
every other byte counts. Uncommitted working-tree edits count, so editing by another session stales
PASS immediately.

A current PASS requires a parseable committed `reviews/spec-review.md` naming reviewer/session,
reviewed commit and verdict PASS, with the current working digest equal to the digest of those
allowlisted inputs at the reviewed commit. Missing required artifacts yield `incomplete`; missing
record yields `pending`; a record with FINDINGS yields `findings`; a PASS with a different digest
yields `stale`. Delivery evidence never closes or opens admission.

### D3 — Reviewer routing is preference-based; availability is session-scoped

The admission consumes the existing spec-review route (saved preference first, then Codex, Claude
and native Subagent). A fallback candidate is used only when the preferred route is technically
unavailable before a verdict; a valid FINDINGS verdict keeps the reviewer. A candidate is callable
when the session's effective tool surface exposes it. Host registration alone is insufficient for
an agent session; the panel without a session reports Host-level availability only as information.

If no candidate is callable or every candidate fails before a verdict, the session overlay is
`unavailable` and never PASS. A later callable reviewer replaces it with `reviewing`/`pending` and
can produce canonical PASS only through a valid current record. The Host never starts an automatic
reviewer; the model invokes the configured reviewer tool, with the gate's steer naming the action.

### D4 — Bind before the first model output; explicit change and role

A session binding is a durable association `(sessionId → pending-new-change | changeName, role)`,
rebuilt from the session log and parent/child records after reload. Explore is a spec-flow UI
marker, not a plan binding: loading or using `openspec-explore` shows the life line in Explore
state but creates no admission binding, no gate and no review steer, so the user can clarify the
task and the assistant can answer normally before consent. Binding happens only when a change is
authorized for planning or work, before the first model step or tool dispatch that can touch its
plan:

- User or tool intent for Propose/Update/Apply (`/openspec-propose`,
  `/openspec-update-change <name>`, `/openspec-apply-change <name>`, a rendered official workflow
  skill, or `openspec new change`) creates or selects the binding at `agent/pre-step` or
  `tools/pre-execute`. A new change starts as `pending-new-change` and resolves to its name on
  creation; the first Propose generation that contains plan text and a `write` call is therefore
  already bound. Explore never starts `pending-new-change` automatically; the Propose handoff
  after user consent is the binding event.
- An existing change is selected by its explicit name in the session/user intent, by a
  single-match change worktree/branch, or by read/write/open evidence for its planning path before
  a later model step. Workspace with multiple active changes never binds all of them implicitly.
- Roles: an interactive author/implementer session is bound to its specific change and gated for
  user-visible text. A subagent spawned by a bound parent inherits that specific change as an
  implementer; its output is a tool result, not user-visible chat, so it does not receive the text
  gate, but the implementation guard applies to it. A reviewer child is identified by the parent's
  recorded review attempt (configured reviewer tool call for that change) and bound as `reviewer`
  for that change/review-run; it has no text gate (its report returns to the parent) and is
  read-only, while the parent remains gated until the parent records PASS. A generic child is not
  mistaken for a reviewer.
- Two authors in one workspace remain isolated by change identity; a child inherits only its
  parent's specific change, never a sibling change. Bindings clear when the change is archived or
  disappears; pending buffers release on unload/cancel.

### D5 — Controlled publication and state-specific next action

For an interactive bound session, `llm/stream` buffers the entire ordinary model attempt before
releasing any chunk to `agent/assistant-stream`. Auxiliary-purpose calls and unbound sessions pass
through unchanged. After `finish`, the Host recomputes canonical admission and overlay:

- Current canonical PASS releases the original chunks unchanged, subject to the implementation
  guard on any tool call.
- Overlay `reviewing`: withhold text/reasoning and steer nothing; the running reviewer child
  continues.
- Overlay `unavailable`: withhold text/reasoning and emit the deterministic review-not-completed
  notice; do not steer back to a reviewer until the user chooses draft discussion or explicitly
  retries. The UI exposes «Обсудить черновик» (enters `draft`) and «Проверить снова» (starts
  `reviewing`).
- Overlay `draft`: text-only responses are allowed only as Host-marked draft discussion with the
  leading review-not-completed notice; no automatic reviewer steer, no handoff, Apply or
  implementation. The overlay persists until an explicit retry starts `reviewing`.
- Overlay `cancelled`: withhold text/reasoning with a deterministic review-cancelled notice and do
  not steer back to review; the overlay persists until the explicit «Запустить ревью снова»
  action starts `reviewing`.
- With no overlay, canonical `incomplete` withholds text/reasoning, emits a deterministic
  plan-incomplete notice and steers to complete the full plan without a reviewer call; `pending`
  or `stale` steer to the configured independent reviewer for the current plan; `findings` steer
  repair followed by re-review with the same reviewer.
- During any non-PASS tool-call step, forward only tool-call blocks and terminal metadata needed to
  execute the tool (review, repair, planning), dropping text/reasoning. The deterministic notice is
  the only user-visible text for text-only attempts; a turn-stopping steer supplies the next action.
- A successful PASS is rechecked at release, so an edit from another session during generation
  stales the attempt before text is released. Cancellation, abort and plugin unload discard the
  buffer; no late chunk is released.

### D6 — Unavailable is a labelled draft-discussion mode, never handoff

`unavailable` withholds model text and tells the user that review is not completed; it offers
draft discussion and retry. Selecting «Обсудить черновик» moves the session overlay to `draft`. In
`draft`, text-only responses are allowed only as Host-marked draft discussion: the Host prepends
the deterministic notice «Ревью не завершено» and classifies that response as unreviewed
discussion, never an approved plan or handoff. Plan tabs, Apply, handoff controls and managed
implementation tools stay closed. A user question can be answered as draft discussion; an attempt
to publish the plan, apply it or start implementation is refused and cannot transition to PASS.
`draft` persists until an explicit retry starts `reviewing`; `cancelled` similarly persists with its
own notice until explicit retry. The normative publication rule has an explicit exception for
`draft` only, and tests cover unavailable → draft → retry, cancel → explicit retry, allowed
discussion, refused handoff and refused implementation.

### D7 — One admission across surfaces, guard, lifecycle and approved UI

A Host read model exposes canonical `review` state and facts plus the requesting session's overlay.
`changePhase` returns `ready-to-apply` only for canonical current PASS with no checked tasks; a
change with tasks but no current PASS is `planning`. Apply is enabled only when the change is not
complete and canonical PASS is current; otherwise it is disabled and inert with the reason that
spec review has not passed. Archive remains task-completion gated. Existing panel artifact tabs
are locked before current PASS and explain that independent review is required; after PASS they
render the plan as before. This gate applies to active changes only: archived changes stay
readable read-only regardless of whether an old review record is recognized, including immediately
after archiving. Findings appear in the panel gate; the plan stays closed.

The Host installs one `tools/pre-execute` guard for managed file mutations (`write`, `edit`,
`apply_patch`) on bound author/implementer sessions, including delegated implementers in the same
change binding: paths outside the change planning directory and `reviews/` are denied while
canonical PASS is not current. Planning writes and reads remain allowed. The reviewer child is
read-only; a write attempt from it is also denied. Arbitrary shell commands are outside this managed
guard.

The approved E life line registers through `conversation.input.dock` for the active session and
stays visible from spec-flow entry until archived. It shows the seven official phases
Explore → Propose → Review → Apply → Verify → Complete → Archive with the current phase, status and
next action, using the canonical admission plus session overlay and the existing task/review
records:

- Explore is active before a change exists; Propose is active while the full plan is being
  assembled; Review shows reviewing/FINDINGS/unavailable; Apply is active after current PASS while
  tasks remain (including the ready state before the first task); Verify is active when all tasks
  are checked but the committed integration review is not a current PASS; Complete is active when
  all tasks are complete and the integration review is current PASS, with Archive available but
  not yet done; Archive is done only when the change is archived. Integration currentness requires
  a committed `reviews/integration-review.md` with verdict PASS, a resolvable reviewed commit and
  an implementation input digest matching that commit. The digest excludes `reviews/**`, delivery
  evidence and checkbox-only task changes, and includes any code, test, spec, task-text or tracked
  asset change, committed or uncommitted. Missing, unreadable or stale integration records never
  show Complete or PASS; editing checked code while preserving checkboxes and an old PASS record
  returns the line to Verify.
- Status copy and actions follow the approved states: Explore guidance, cancel/repair/re-review,
  open reviewed plan/Apply, open tasks, draft discussion while unavailable, and restart after
  cancel. The strip is session-scoped, hidden outside spec flow, never shows plan content, and is
  localized through the plugin's existing locale resources. No new route or screen is added.

### D8 — Explore capture hands off to Propose with a full plan

The Explore addendum and rulebook state that accepting a request to create a change means loading
`openspec-propose` and following its complete planning workflow; `references/create-change.md` is
not a terminal workflow and every captured change is a complete plan. The cached upstream Explore
skill is untouched. Delivery guidance names the configured reviewer route and fallback, repeats
the single invariant, and includes the unavailable draft-discussion rule; guidance budget and skill
precedence tests remain enforced. Explore dialogue before the user consents to capture remains
ungated: the life line shows Explore, but no change binding exists until Propose starts.

### D9 — Separate plan PR and implementation PR, both merged only by the owner

PR delivery splits at the Review/Apply boundary while preserving model spec review before any
human sees the plan and keeping every merge human-owned:

- **Plan PR after Propose and Review.** Once proposal, design, delta specs, tasks and tracked
  approved references are complete and a current independent spec-review PASS is recorded, the
  planning branch is refreshed from the target branch and opened as a plan PR. It contains only
  the change's planning artifacts, tracked approved references and review records; it contains no
  implementation code. Its body links the change and the spec-review record. The PR task confirms
  mergeability, and the agent never merges or enables auto-merge. Apply MUST NOT start while the
  plan PR is open. The owner merges the plan PR; Apply then starts in a fresh implementation branch
  from the refreshed target branch, so the implementation PR never carries the plan commits.
- **Plan changes after review or merge.** Editing plan inputs stales spec-review PASS as before.
  Before the plan PR merges, update that PR and obtain fresh PASS; after it merges, obtain fresh
  PASS and open/update a new plan PR and have it merged before Apply continues.
- **Implementation PR after Apply.** Apply implements and verifies the tasks, then the final
  serial group runs conformance, the full gate, integration review and the conditional GIF on the
  combined implementation tree. Only then is the separate implementation PR opened, containing
  implementation, tests, generated outputs, task progress and lane/integration review records. It
  follows the existing refresh/mergeability/evidence rules and never contains an unmerged plan.
  The owner merges it; Archive remains a separate human-owned action after that merge.
- **Enforcement boundary.** The Host admission gate remains based on current spec-review PASS and
  managed-write protection; it does not query GitHub or store PR merge state. The two-PR order,
  merge-before-Apply and merge-before-Archive rules are workflow commitments in delivery guidance,
  rulebook and tasks, not a new runtime PR service. A missing or unmerged plan PR blocks Apply by
  policy rather than an invented local approval record.
- **Migration for this change.** This contract is introduced while
  `enforce-spec-review-admission` is already in Apply with open implementation PR #106 from the
  prior single-PR contract. Its already-applied plan and implementation scope is not retroactively
  split: the remaining plan revision, implementation and evidence update continue in PR #106 as
  the in-flight delivery, while the new plan-PR → owner merge → implementation-PR sequence applies
  to changes that enter Propose after this contract lands. This migration boundary does not exempt
  future changes from either PR gate.

## Risks / Trade-offs

- Buffering delays user-visible responses for bound interactive sessions until an attempt finishes,
  including after PASS, so a mid-stream stale edit cannot leak. Auxiliary calls, unbound sessions
  and subagent tool results are not buffered; reviewer children still run freely.
- Managed shell commands remain an explicit bypass boundary; forged review records are out of
  scope. The goal is forgotten workflow, not an adversarial sandbox.
- A session with multiple active changes or ambiguous worktree identity is not implicitly bound;
  explicit intent or read/write evidence binds it. Missing evidence can delay gating, never grant
  PASS.
- Explore is only a UI spec-flow marker until Propose starts; a missing Propose handoff can leave a
  captured change unbound, so Explore guidance and the life line direct capture through Propose.
- Existing active changes without machine-recognized records show pending/unavailable until a
  fresh review; no migration invents PASS.
- Slot and stream behavior rely on DSH `>=0.4.0-rc.1` contracts (`conversation.input.dock`,
  `sessionId` on `llm/stream`, tool/agent events). Tests cover text, reasoning, tool calls, usage,
  finish, abort, unload and reload.
- The life line's Verify/Complete/Archive depend on committed integration-review evidence and
  archive state; stale or unreadable evidence stays in Verify rather than reporting Complete or
  Archive. The plan-PR merge-before-Apply and implementation-PR merge-before-Archive order is
  enforced by guidance and review, not by a GitHub integration.

## Migration Plan

Deploy the plugin source and regenerate `lib/**` and the vendored setup copy with `pnpm build` and
`pnpm gen`. Existing review records that carry the required fields become usable immediately;
others show pending/unavailable until a fresh independent review. Legacy panel states without PASS
show planning and locked artifacts. Rollback removes the new Host listeners, slot registration and
admission fields; existing Markdown records and OpenSpec artifacts stay untouched.
