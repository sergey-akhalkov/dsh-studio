# Proposal

## Why

The current journey-first prototype rules live inside OpenSpec Explore, so ordinary
interface work outside that workflow has no binding standard for designing the user path,
presenting three real variants or following Don't Make Me Think. The delivery gates check
conformance and approved-prototype fidelity, but they do not require the finished UI and
full user journey to be critically audited and repaired during integration review and GIF
recording before PR publication.

## What Changes

- Add a compact always-on interface rule to the existing `@dsh-studio/plugin-huashu-design`
  bundle, with an `alwaysOn: false` opt-out. It applies to any interface work, independently
  of OpenSpec or whether the skill is invoked, and names the user, the DSH interface
  contract, the user-journey minimum, Don't Make Me Think and the final in-use inspection.
- Append a plugin-owned English **DSH interface contract** to the installed upstream
  `huashu-design` skill body after its language directive. It defines one journey, at least
  three complete and structurally different product-native prototypes, mandatory human
  selection, Don't Make Me Think, pixel-perfect product consistency and final inspection in
  the working interface. Upstream bytes stay unchanged and local skill overrides still win.
- Require journey-first design in the delivered OpenSpec Explore guidance: for every
  UX-affecting change, present at least three complete clickable journey variants, wait for
  the user to choose one, and hand off the chosen path and states. The single embedded
  report-prototype limit stays, but never reduces the number of standalone variants.
- Require the delivery guidance to record the approved journey and chosen variant, to audit
  the final UI and whole journey at integration review and during GIF recording, and to fix
  concrete UI defects and justified simplifications before the final GIF and PR. Fixes rerun
  affected checks and review; material changes to approved UX still need renewed user
  approval and spec review. Raise the delivery guidance ceiling from 10,240 to 11,264
  UTF-8 bytes so the complete existing policy and new journey/UI rules fit without
  losing required clauses to compression.
- Update the rulebook descriptions, generated outputs, tests, package metadata and docs so
  the new rules are delivered and discoverable without adding a new plugin, skill, row or
  manual artifact.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `packaged-skills`: the huashu-design adapter gains a plugin-owned interface contract and
  an always-on interface rule independent of skill invocation and local skill overrides.
- `session-guidance`: the new always-on interface rule gets a documented prompt budget and
  the existing opt-out and suspension rules apply to it.
- `openspec-explore`: delivered Explore guidance requires journey-first design, three
  complete structurally different journey variants, human selection and selected-path
  handoff.
- `openspec-delivery-flow`: delivery requirements cover the approved journey and variant,
  Don't Make Me Think and product-consistent visual quality, final integration-review and
  GIF-stage UI/user-journey audits, and the repair/re-review/re-record loop before PR.
- `openspec-skills`: the delivery guidance asset ceiling rises from 10,240 to 11,264 UTF-8
  bytes while its loading, separation and manifest rules stay unchanged.

## Impact

- `packages/plugin-huashu-design`: prompt section registration, interface contract text,
  package metadata, locale and tests; a dev-only type dependency on the already installed
  DSH system-prompt package.
- `packages/plugin-openspec`: Explore and delivery guidance assets, rulebook descriptions
  and tests.
- `packages/setup` and compiled `lib/**` outputs: regenerated vendored copies only.
- No change to the pinned upstream `huashu-design` bytes or cache, no new plugin, skill,
  reviewer, validator or central prompt section, and no change to Remote agents or its demos.
