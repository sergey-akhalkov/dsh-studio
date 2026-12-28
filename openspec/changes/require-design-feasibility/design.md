# Design

## Context

A recent Explore and Propose run for a remote-agents plugin prototyped and planned a sidebar
Cluster block, target-aware New Session creation and remote session views. The design required
four DSH client/host seams absent from the pinned and installed DSH release. Its plan explicitly
listed an upstream DSH repository lane to add those seams and release them, and that plan received
an independent spec-review PASS. When implementation reached the UI lanes, the owner refused any
DSH change or release, so the approved UX could not be implemented and the design had to be
reworked on existing plugin APIs.

The delivered Explore addendum already requires realistic multi-direction prototypes and visual
verification, and the delivery guidance already tells the spec reviewer to check pinned interfaces
and compatibility risks. Neither text requires a feasibility gate before variants are offered, nor
requires the reviewer to open the existing contracts and confirm that platform changes are allowed.
The gap is both in the author's design step and in the review criterion.

The delivery guidance asset is at 9,712 of 10,240 UTF-8 bytes. Changes must be compact or replace
existing wording. Explore guidance is appended only to `openspec-explore`; delivery guidance is
appended to `openspec-propose`, `openspec-update-change` and `openspec-apply-change`.

## Goals / Non-Goals

**Goals:**

- Require verified feasibility of every offered option and prototype interaction before user
  selection, in Explore and in directly started Propose/Update work.
- Require the independent spec reviewer to verify critical feasibility claims against real source
  and contracts and block on unapproved or unavailable external dependencies.
- Keep Explore research-only, preserve its independent-draft attribution rules and keep the
  delivery guidance within its byte budget.

**Non-Goals:**

- No new reviewer kind, reviewer setting, capability registry, machine schema or automated
  feasibility validator.
- No requirement for a working implementation or runtime reproduction of a not-yet-built feature.
- No change to upstream `huashu-design`, the working-principles fallback or non-OpenSpec sessions.
- No automatic rewrite of already approved changes; the remote-agents change needs its own update
  to replace the blocked UX.

## Decisions

### D1. Feasibility gate in Explore before options and prototypes

Update `explore-context.md` in three places:

1. Require both the lead's independent investigation and the Codex draft to verify the essential
   mechanisms of each candidate option against the actual source and contracts of the pinned/
   installed target version and the allowed repositories. Codex verification applies when
   collaboration is active and Codex is available; suspended or unavailable collaboration keeps
   the same evidence threshold in the lead-only draft and discloses the limitation. The lead
   surfaces material disagreements before offering options.
2. Add a feasibility gate before showing options or detailed mockups: record each option's target
   version, extension point and scope, data/actions/lifecycle/states, checked evidence,
   dependencies, unresolved assumptions and status. Only confirmed or feasible options are offered
   for selection. A missing capability, assumed/future API, unavailable source or unapproved change
   to another repository or product (for example upstream DSH or waiting for its release) is a
   blocker, not an option. If only one mechanism is confirmed, visual directions stay within it;
   do not invent infeasible directions to fill a required count.
3. Require prototypes to demonstrate only verified mechanisms. An illustrative label does not
   excuse an impossible or out-of-scope flow. If a critical property cannot be settled from source
   and contracts, run a bounded technical check only where Explore permits it, or leave the option
   unverified and out of the selectable set.

Explore must not implement to prove feasibility and must not treat this check as a review PASS or
implementation approval.

### D2. Verified design and spec review in delivery guidance

Update `delivery-guidance.md`:

- Under interface criteria and feasibility, require designs to use existing or explicitly in-scope
  mechanisms of the pinned/installed target version and authorized repositories before offering
  options or showing prototypes, including direct Propose/Update without Explore. In-scope tasks
  must themselves have verified feasibility and unresolved critical assumptions are excluded from
  selectable or demonstrated interactions. Fix the target base, allowed change boundaries and
  evidence in `design.md`; approval of a mockup does not authorize another repository/product or
  an external release. Reassess when the platform base, scope or approved UX changes.
- In the spec-review criteria, require the reviewer to independently inspect critical existing
  contracts/source and verify allowed scope. Missing capability, unverified mandatory prerequisite
  or unapproved/unavailable external change blocks PASS even when precisely recorded as an
  upstream task or prerequisite. Keep the rule that runtime reproduction of not-yet-built behavior
  is not required; verifying existing contracts is required.
- In review validity, add that a changed pinned/installed platform base, allowed change boundary or
  approved prototype/UX invalidates the feasibility part of a spec PASS unless reassessed.
- Tighten wording in these paragraphs so the asset stays within 10,240 bytes.

### D3. Rulebook and delivery checks

- `rulebook.ts` describes the new Explore and Propose/Apply rules without claiming automatic
  validation; Explore still shows the full guidance text.
- Tests assert the delivered Explore and task-skill guidance contains the gate, prototype and
  review clauses, the rulebook reflects them, guidance assets stay within size budgets and only the
  intended skills receive them. Delivery guidance stays within 10,240 bytes; Explore guidance has
  no byte-budget assertion. These are delivery tests, not proof of agent behavior.

## Risks / Trade-offs

- A short instruction may be paraphrased or ignored by a model; the durability comes from pairing
  the author gate with an explicit reviewer criterion and blocker.
- Requiring evidence for every interaction could slow tiny changes; the guidance limits this to
  essential mechanisms and critical unknowns, allowing source/contracts or a bounded experiment.
- The reviewer's independent source inspection takes time; it is limited to critical assumptions
  named by the plan and existing contracts, not a full code audit or runtime demo.

## Migration Plan

`OpenSpecSkills` reads the guidance assets when the provider is constructed, so updated assets are
delivered after the OpenSpec provider is recreated by the normal plugin lifecycle, not by hot
reload; already loaded skill bodies stay unchanged. Regenerate setup copies and compiled output.
No data migration.
