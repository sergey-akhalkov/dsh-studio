# Spec Review

- **Change**: `add-openspec-update-polish`
- **Reviewers**: fresh read-only `subagent_codex` sessions `spec-reviewer-update-polish`
  (initial) and `spec-rereview-update-polish` (repair check); author is `lead`
- **Base**: `56d75481101b7de3951d6ddc210598e229134df8`
- **Reviewed commit**: `86563b27fe9a125ae45ca48b01e14ee8654997ea`
- **Prior reviewed commit**: `cee6b9318c80eb89e6b2228b3de338b8b3f9685e`
- **Verdict**: PASS
- **Scope**: `proposal.md`, `design.md`, `specs/openspec-skills/spec.md`, `tasks.md`, and the
  current plugin delivery code, guidance, package manifest, tests, specs and release/verification
  rules used by the plan.

## Findings and closure

The initial review at `cee6b9318c80` returned FINDINGS with four blocking items:

1. The delta both forbade recording PASS and required a genuine spec-review verdict. Closed: the
   prohibition now covers fabricated execution, lane, integration or GIF PASS/evidence, while the
   true independent spec-review verdict may be recorded after material plan edits.
2. Tasks separated RED tests into their own checkbox and omitted the bounded simplification pass
   and the change-scoped seam pass. Closed: task 1.1 now combines RED, implementation, GREEN and
   bounded simplification; task 2.2 adds the seam pass before conformance with refresh rules.
3. The full gate omitted affected setup tests selected by the plugin manifest change. Closed: task
   2.4 now requires `pnpm verify:changed` before integration review and release.
4. The release task omitted post-release closeout. Closed: task 2.7 now includes CI/tag/package/
   index verification, `pnpm dogfood`, profile backup, in-process `plugin_manager` installation
   and version/bundle verification without reloading.

The fresh re-review at `86563b27fe9a` confirmed all four closures and found no remaining blocking
finding or new contradiction. Wiring matches the existing provider composition in
`src/host/skills.ts`; the 4,096-byte budget for the new asset is consistent with the unchanged
10,240-byte delivery guidance. This is a plan review, not implementation approval evidence.

## Customization-driven plan revision review

- **Reviewed commit**: `ccbf0b3bfeb45f0611a6a990a9ed84ffe9e736e1`
- **Prior reviewed commit**: `86563b27fe9a125ae45ca48b01e14ee8654997ea`
- **Reviewer**: fresh read-only `subagent_codex` session `spec-reviewer-update-polish-v2`
- **Verdict**: PASS
- **Reason**: the owner clarified that update polish must not duplicate the current Explore/
  Propose customizations; its checklist must come from the loaded customization guidance.

The revised plan removes the duplicated policy enumeration from the new asset, derives the audit
checklist from the delivery guidance and reviewer routing loaded with `openspec-update-change`,
and keeps the existing feasibility and approved-reference handoff obligations in that single
source. The independent review confirmed the plan does not require reading the separately scoped
Explore guidance, still permits recording only the true independent spec-review verdict while
forbidding fabricated execution verdicts or evidence, and keeps the previously closed task-shape,
seam-pass, full-gate and release-closeout requirements. No blocking findings remain. The reviewer
noted non-blocking test guidance: negative assertions should target concrete duplicated policy
phrases rather than generic words, and the earlier implementation assertions must be replaced
under reopened task 1.1. This is a plan review, not implementation approval evidence.
