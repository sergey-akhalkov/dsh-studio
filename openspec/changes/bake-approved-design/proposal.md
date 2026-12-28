# Proposal

## Why

An approved UI direction can exist only as a prototype under an ignored or scratch location such as
gitignored `.dsh/design/` or `.tmp/answers/`. The OpenSpec change then records no durable copy,
reference or approved-state list. Spec review cannot check fidelity to the approved design, apply
can implement a different interface, and integration review can return PASS without comparing the
delivered UI with the prototype the user actually approved.

## What Changes

- Propose, Update and Apply guidance requires the approved prototype and its required local assets
  and state captures to be copied into the tracked change at
  `openspec/changes/<name>/design/approved/` before spec review. `design.md` links the artifact and
  records the approved states/flows, artifact revision and user approval; scratch or ignored paths
  do not satisfy the requirement.
- Spec review verifies that the tracked reference exists, is self-contained and matches the
  recorded user approval. A prototype-direction choice does not approve the complete plan or later
  material elaboration; any change to the reference, approved states/flows or approved UX requires
  renewed user approval and a new spec review.
- Conformance maps every approved prototype state and flow to implementation and final
  rendered/interaction evidence captured from the reviewed tree under `reviews/ui/`. The independent
  integration reviewer compares that evidence with the approved reference, records the comparison
  and blocks PASS on missing evidence, unavailable visual inspection or unexplained visual or
  interaction differences unless the user explicitly approved the deviation in `design.md`.
  Contradictory added or changed comparison evidence reopens the affected review; only consistent
  supplementary evidence that leaves reviewed inputs unchanged preserves PASS.
- Explore keeps scratch prototypes under `.tmp/answers/` and writes no OpenSpec artifact; after
  user approval it reports the selected prototype path, approved states/flows and decision for
  Propose/Update to copy into the change.
- Update the plugin-owned guidance, rulebook descriptions, specs and guidance tests, and regenerate
  compiled and setup-vendored outputs. No new reviewer type, configuration option, capability
  registry or automatic validator is introduced.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-delivery-flow`: add the tracked approved prototype reference, its review validity, final
  rendered/interaction comparison and evidence currentness rules.
- `openspec-explore`: add the approved-prototype handoff while preserving scratch confinement and
  the prohibition on Explore writing OpenSpec artifacts.
- `openspec-skills`: describe the approved-design tracking and comparison obligations in the
  plugin-managed rulebook.

## Impact

- Updated guidance assets:
  `packages/plugin-openspec/assets/guidance/delivery-guidance.md` and
  `packages/plugin-openspec/assets/guidance/explore-context.md`.
- Updated rulebook descriptions in `packages/plugin-openspec/src/host/rulebook.ts` and assertions in
  `packages/plugin-openspec/test/explore-guidance.test.ts`,
  `packages/plugin-openspec/test/skill-provider.test.ts` and
  `packages/plugin-openspec/test/rulebook.test.ts`.
- Regenerated compiled outputs under `packages/plugin-openspec/lib/**` and setup copies under
  `packages/setup/node_modules/@dsh-studio/plugin-openspec/**`.
- The delivery guidance stays within its existing 10,240 UTF-8 byte budget. No panel UI, OpenSpec
  runtime behavior, upstream `huashu-design` skill, reviewer routing/settings or existing approved
  change artifacts are changed by this work.
- Verification limit: unit tests prove guidance delivery and rulebook content, not that a model
  obeys the rules. No mechanical check proves visual fidelity; the author and independent reviewer
  own that evidence.
