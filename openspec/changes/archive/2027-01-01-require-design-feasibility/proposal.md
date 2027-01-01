# Proposal

## Why

A recent Explore and Propose run prototyped and planned a sidebar Cluster block, target-aware New
Session creation and remote session views that required four new DSH platform seams. Those seams
did not exist in the pinned and installed DSH release: satisfying the plan required changing the
upstream DSH repository and releasing DSH, which the owner refused when implementation reached the
blocker. The plan recorded that upstream work as an explicit external prerequisite lane and still
received a spec-review PASS.

The current process checks artifact consistency and prototype fidelity, but it neither requires the
author to prove that each offered option and prototype interaction is implementable within the
authorized change boundaries, nor requires the reviewer to independently confirm platform contracts
and external-dependency approval before PASS. Naming an unverified or unapproved prerequisite in
the plan is therefore treated as sufficient.

## What Changes

- Explore guidance requires the lead and the independent Codex draft to verify each offered
  option's essential mechanisms against the actual source and contracts of the pinned/installed
  target version and the allowed repositories before options or prototypes are shown to the user.
  Each option records its mechanism, scope, checked evidence, dependencies and unresolved
  assumptions; only options implementable in those boundaries are offered for selection.
- Explore prototypes demonstrate only verified mechanisms. Visual directions may vary within a
  confirmed mechanism, and an illustrative label never makes an unavailable or out-of-scope flow
  selectable.
- Propose, Update and Apply design guidance records the target base, allowed change boundaries,
  feasibility evidence and unresolved prerequisites in `design.md`. Approval of a prototype does
  not authorize changes to another repository or product such as upstream DSH or waiting for an
  unreleased version.
- Spec review independently checks critical platform assumptions against the real source and
  contracts of the pinned/installed target version and the allowed scope. A missing capability,
  unresolved mandatory prerequisite or unapproved/unavailable external change blocks PASS even
  when recorded as an upstream task or prerequisite. The reviewer still does not require runtime
  reproduction of not-yet-built behavior, but it must verify existing contracts.
- Update plugin-owned Explore and delivery guidance, rulebook descriptions, specs and guidance
  tests, and regenerate the setup copies. No new reviewer type, configuration option, capability
  registry or automatic validator is introduced.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-explore`: add the feasibility gate before offering options or prototypes and the
  verified-mechanism prototype rule.
- `openspec-delivery-flow`: add verified design feasibility, allowed change boundaries, design
  evidence, independent reviewer feasibility checks and reassessment when the platform base, scope
  or approved UX changes.

## Impact

- Updated guidance assets:
  `packages/plugin-openspec/assets/guidance/explore-context.md` and
  `packages/plugin-openspec/assets/guidance/delivery-guidance.md`.
- Updated rulebook descriptions in `packages/plugin-openspec/src/host/rulebook.ts` and guidance
  assertions in `packages/plugin-openspec/test/explore-guidance.test.ts`,
  `test/skill-provider.test.ts` and `test/rulebook.test.ts`.
- Regenerated setup copies under `packages/setup/node_modules/@dsh-studio/plugin-openspec/**` and
  compiled outputs under `packages/plugin-openspec/lib/**`.
- The delivery guidance stays within its existing 10,240 UTF-8 byte budget. No changes to upstream
  `huashu-design`, the working-principles fallback, reviewer routing/settings, panel UI, OpenSpec
  runtime behavior or existing approved changes.
- Verification limit: unit tests prove delivery of the rules, not that a model obeys them. No
  mechanical test proves an API claim; the reviewer and author remain responsible for evidence.
