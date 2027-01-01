# Spec Review

- **Change**: `enforce-spec-review-admission`
- **Reviewers**: fresh read-only `subagent_codex` sessions `spec-reviewer-admission` (round 1),
  `spec-rereviewer-admission` (round 2), `spec-checker-admission` (round 3),
  `spec-reviewer-stages` (round 4) and `spec-reviewer-stages-2` (round 5); plan author is `lead`
- **Session**: `spec-reviewer-stages-2` (round 5 final; earlier rounds `spec-reviewer-admission`,
  `spec-rereviewer-admission`, `spec-checker-admission`, `spec-reviewer-stages`)
- **Preferred reviewer**: Codex; **actual reviewer**: Codex for all rounds; no fallback
- **Reviewed Commit**: 00b25209c7279e084c6a5438eb4319a69f01d783
- **Verdict**: PASS
- **Scope**: revised `proposal.md`, `design.md` (including D7/D9 and the migration boundary),
  `tasks.md` sections 5.1–5.8, delta specs for `openspec-life-line` and `openspec-delivery-flow`,
  the official-stage/PR addendum in `design/approved/approval.md`, accepted specs, plugin sources
  and current DSH 0.4.0-rc.2 contracts merged from fresh `origin/main`.

Reviewed commit history: `dc5f7b88eba0717022d8cc28e8476ea83231254e` (round 1),
`158319e894a4ef87730e3ae18cba7cc43d7d03bf` (round 2) and
`5ca028c6c6ebd08adb783af8853f7b1afcd331e0` (round 3, final). The portable fields above carry the
single final reviewed commit required by the Host record parser.

## Round 1 — FINDINGS at `dc5f7b88e`

The reviewer returned seven blocking findings:

1. Session binding happened too late: the first generation with plan text and a `write` call ran
   unbound, and a new session reading an existing unreviewed change could edit source before
   binding.
2. The `unavailable` state had no verifiable distinction between draft discussion and plan
   handoff, and the normative requirements contradicted each other.
3. Workspace-wide binding inheritance contradicted the reviewer-child exception and did not define
   roles or change selection with two authors.
4. One change state mixed canonical revision admission with session-effective tool availability.
5. An `incomplete` plan was directed to spec review before the full plan was complete.
6. The plan digest included delivery evidence outside `reviews/**`, contradicting the exception
   that delivery bookkeeping does not stale PASS.
7. The UX change had no recorded journey selection or approved reference, and the GIF task allowed
   skipping required visual evidence.

Closure: the plan was revised to bind from explicit Propose/Update/Apply intent before the first
model output, separate canonical admission from session overlays, distinguish author/implementer
and reviewer-child roles by specific change, give each canonical state its own steer, allowlist
exactly the plan inputs, define a labelled draft-discussion mode with refused handoff/Apply/impl,
and record the owner-selected approved E reference with strict live/GIF delivery evidence. The
owner reviewed variants A–D, gave feedback, and approved variant E with the exact words «Да, вариант
E».

## Round 2 — FINDINGS at `158319e89`

The reviewer returned four blocking findings:

1. Explore was bound and gated before user consent to create a change, blocking exploration
   dialogue and contradicting the approved E journey.
2. `draft` and `cancelled` overlays had no consistent runtime transitions; unavailable did not
   release discussion text and cancellation was followed by an automatic steer back to review.
3. The artifact-reading gate also applied to archived changes without recognized review records,
   breaking the existing read-only archive contract.
4. The life line could show Done from a stale integration PASS after checked code changed.

Closure: Explore is now only a life-line activity marker and does not create an admission binding
until Propose starts after consent; overlay precedence and explicit transitions unavailable →
draft → retry and cancel → retry are specified with tests; the artifact gate applies to active
changes only while archived changes remain readable read-only; Done requires a current integration
PASS whose implementation-input digest matches the reviewed commit, with checked-code edits
returning an active change to Verification.

## Round 3 — PASS at `5ca028c6c`

The reviewer checked the revised artifacts, task tests-first coverage and the approved reference.
It confirmed all four round-2 findings closed, no regressions of the seven round-1 closures,
traceability across proposal/specs/design/tasks, feasibility through the verified DSH contracts,
and preservation of mandatory live/GIF evidence. No blocking findings remain.

This is a static plan review, not implementation approval. The reviewer changed no files and ran no
installation, build, server or tests. Checkbox progress, this review record and delivery evidence do
not stale the PASS; material edits to proposal, design, delta specs, tasks or the approved
reference require a new review.

## Round 4 — FINDINGS at `a11feb155`

After the owner required the official seven stage names and separate plan/implementation PRs, a
fresh reviewer returned three must-fix findings:

1. Tasks bypassed the new plan PR: implementation followed spec PASS directly, and the final task
   updated existing PR #106 without a separate plan PR or owner merge.
2. Task 5.5 planned to edit `design/approved/approval.md` after implementation, which would stale
   spec-review PASS; final evidence had to stay under `reviews/**` with the addendum completed
   before review.
3. Proposal still contained an old six-phase bullet alongside the seven-phase requirement, and
   historical tasks used old phase names without stating that section 5 supersedes them.

Closure: D9 now records the migration boundary for this in-flight change (already in Apply with
open PR #106), scopes the plan-PR requirement to changes entering Propose under the new contract,
labels task 5.8 as the in-flight PR update, forbids editing the approved reference/approval record
after PASS, removes the old six-phase proposal bullet, and states in the section 5 preamble that it
supersedes historical labels and single-PR assumptions.

## Round 5 — PASS at `00b25209c`

The fresh reviewer confirmed all three round-4 findings closed: migration is explicitly limited to
this already-started delivery, future changes require both separate PRs with human merges, final
evidence updates stay outside plan inputs, and the seven official phases are consistent across
proposal, design D7/D9, delta specs and tasks. It found no blocking contradictions. The guidance
budget remains 11233 of 11264 bytes and task 5.3 must keep it after changes. The reviewer changed no
files and ran no installation, build, server or tests. This is a static plan review, not
implementation approval.
