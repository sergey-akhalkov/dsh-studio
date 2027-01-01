# Design

## Context

The freshly delivered Explore guidance requires realistic, feasible prototypes and visual
verification, and the delivery guidance already makes a changed approved UX invalidate feasibility
review. Neither text moves the selected prototype out of scratch or ignored storage into the change
artifacts, nor gives the integration reviewer a durable acceptance reference and final rendered
evidence to compare against it.

The `require-design-feasibility` change is still an active change on `main`; its requirements are not
yet synced into the main specs. This change adds separate requirements without rewriting that
change's proposal, design, delta specs or review records.

`delivery-guidance.md` is 10,222 of the 10,240 UTF-8 byte budget. New rules must replace or compress
existing wording while preserving the existing asserted policy clauses. The guidance is appended to
`openspec-propose`, `openspec-update-change` and `openspec-apply-change`; Explore guidance is
appended only to `openspec-explore`.

## Goals / Non-Goals

**Goals:**

- Make every user-approved prototype or UX direction for a change available as a tracked,
  self-contained reference inside `openspec/changes/<name>/`.
- Make user approval coverage explicit and require renewed approval plus spec review for any change
  to the approved reference, states/flows or UX.
- Require conformance and integration review to compare final rendered and interaction evidence
  with the tracked reference and block on missing or unexplained differences.
- Keep Explore research-only and preserve its scratch confinement.

**Non-Goals:**

- No new reviewer type, settings, automatic visual-diff validator, artifact schema or CI check.
- No change to the existing GIF ordering, panel UI, OpenSpec runtime behavior or setup architecture.
- No retroactive rewrite of existing approved changes or historical review records. Their owners
  must apply this rule when they next update them.

## Decisions

### D1. One tracked reference directory per change

The approved reference lives under `openspec/changes/<name>/design/approved/`, containing
`index.html`, its required local assets and state captures for states the HTML alone cannot reliably
reproduce. `design.md` links it relatively and records the approved states/flows, artifact revision
and user approval. The lead copies the selected original, not a reconstructed substitute, and never
relies on scratch, `.tmp/` or ignored `.dsh/design/` paths.

Copying happens before spec review, so the reviewer can verify that the tracked reference exists,
is self-contained and matches the recorded approval. Choosing a prototype direction is not complete
plan approval; later material elaboration needs user approval. Changes to the tracked reference,
approved states/flows or approved UX require renewed user approval, invalidate the spec-review PASS
and force a new review. The original approved reference remains intact when a later deviation is
recorded.

### D2. Final evidence and comparison without moving GIF

The conformance task maps every approved prototype state and flow to implementation and captures
final rendered interactive evidence from the reviewed tree under `reviews/ui/`, naming the
implementation commit, viewport/theme and scenario. The independent, read-only integration reviewer
compares that evidence with the approved reference and records the comparison matrix and verdict in
`reviews/integration-review.md`. Missing evidence, unavailable visual inspection or unexplained
visual/interaction differences block PASS unless the user explicitly approved the deviation in
`design.md` and the current spec review covers it.

Comparison evidence is reviewed input, unlike checkbox, review-record or GIF-delivery updates:
changing it or adding contradictory evidence reopens the affected review; only consistent
supplementary evidence that leaves reviewed inputs unchanged preserves PASS. The existing GIF task
stays after integration review and remains the PR demonstration.

### D3. Guidance, rulebook and tests

Explore guidance adds the handoff: report the selected prototype path, approved states/flows and
user decision for Propose/Update to copy; Explore writes no OpenSpec artifact. Delivery guidance
adds the tracked-reference, review, evidence and comparison clauses in compact wording that stays
within 10,240 bytes. The rulebook describes the obligations for Explore, Propose and Apply without
claiming mechanical enforcement. Guidance tests assert the delivered clauses, budget, LF and
existing injection boundaries; rulebook tests assert the updated descriptions. Regenerate compiled
and setup-vendored outputs.

## Risks / Trade-offs

- Committing HTML, assets and state captures grows the change directory; the reference is the
  acceptance contract and remains inspectable, so this cost is intentional.
- Visual comparison depends on usable final-render evidence and reviewer visual inspection; the
  guidance requires blocking PASS when either is unavailable rather than inferring fidelity from
  source.
- A model can ignore guidance; pairing the lead obligation with an explicit spec-review check and
  an integration-review blocker is the same durability mechanism as the existing feasibility gate.

## Migration Plan

Guidance assets are read when the OpenSpec skill provider is constructed, so updated text is
delivered after the normal plugin lifecycle reload, not hot reload. Rebuild and regenerate setup
copies. Existing changes keep their current artifacts; their authors apply the rule on the next
update. No data migration.
