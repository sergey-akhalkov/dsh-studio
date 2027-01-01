# Proposal

## Why

A completed OpenSpec change currently needs a records-only pull request after implementation merge, then a manual Archive click in the panel, then a separate confirmation of spec sync. That leaves a manual tail and can exceed the owner's intended three-PR cycle. The owner chose the command-driven flow: propose, apply, and archive are three explicit owner decisions, and the archive command creates the final PR after the release has been verified.

## What Changes

- Make `/openspec-archive-change <name>` the owner's completion command. Its invocation confirms that implementation was merged and the release was published and verified; it opens the third and final normal-cycle PR.
- Extend the plugin-delivered archive skill with plugin-owned archive completion guidance: verify the implementation merge and release, audit remaining tasks, synchronize delta specs into main specs, archive the change, write final delivery facts, and open the archive PR.
- Fold the records-only PR into the archive PR. The third PR carries the verified `implementationPr` merged state, the confirmed `release`, `sync: true`, synchronized main specs, checked closeout tasks with evidence, and the archived change. No fourth PR or new `delivery.json` field is added.
- Stop archive completion without changing `main` when the implementation PR is not merged, the release is not verified, a delta conflicts with main specs, an archive target exists, or a remaining task lacks completion evidence. Never bulk-tick unfinished implementation or review tasks.
- Make the archive completion idempotent: a repeated command resumes or updates the existing archive branch/PR instead of creating a duplicate; an already archived change reports completion.
- Bind `/openspec-archive-change <name>` in the review gate the same way Apply and Update are bound, while keeping archive preparation on a fresh branch and preserving current managed-write safeguards.
- **BREAKING**: Replace the panel's direct Archive mutation with a composer draft `/openspec-archive-change <name>`. Remove the direct Archive HTTP route and its CLI mutation path; the panel becomes read-only again and only fills drafts.
- Update lifecycle copy so Done-Done states only confirmed schema-1 facts (implementation merged, release confirmed, specs synced, change archived) without asserting a PR count, and document that the main checkout updates to Done-Done only when the archive PR merges.
- Update the plugin rulebook and repository specs for archive guidance, the three-PR delivery contract, and the panel's draft-only Archive action.

Review-gate lifecycle load scenario: two concurrent interactive sessions in separate workspaces run a full archive-command lifecycle (`agent/pre-step`, `tools/pre-execute`, `tools/result`, `agent/turn-stopping`), including session disposal and a reloaded Host generation. Session A binds only its named change and can write allowed archive files; session B stays bound to its own change and keeps its existing managed-write boundaries. The check is reproduced in the review-gate regression test and recorded in the lane review.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-delivery-flow`: delivery guidance, final PR task, archive completion command and three-PR handoff, including command binding and final delivery facts.
- `openspec-skills`: archive guidance asset delivery, Archive rulebook entry, and separation of reviewer routing from archive guidance.
- `openspec-panel`: read-only panel with composer drafts including Archive, removal of the direct Archive action/route, and updated change-card actions and lifecycle copy.

## Impact

- `packages/plugin-openspec/assets/guidance/delivery-guidance.md`, new `assets/guidance/archive-guidance.md`, `package.json` files list.
- `packages/plugin-openspec/src/host/skills.ts`, `rulebook.ts`, `review-gate.ts`; archive skill materialization and command binding.
- `packages/plugin-openspec/src/client/index.tsx`, `panel.ts`, and `src/host/index.ts` for removing direct Archive mutation and adding the Archive draft.
- `packages/plugin-openspec/test/**` for guidance, skills, rulebook, review-gate binding, delivery record, lifecycle, and panel tests; generated setup/vendored output through `pnpm gen` and `pnpm build`.
- No new dependency, external service, or `delivery.json` schema version.
