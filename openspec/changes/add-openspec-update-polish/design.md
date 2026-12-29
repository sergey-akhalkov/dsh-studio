# Design

## Context

The plugin deliverer already appends `delivery-guidance.md` and generated reviewer routing to
`openspec-propose`, `openspec-update-change` and `openspec-apply-change`
(`src/host/skills.ts:31-36`, `:364-370`). The upstream 2.5.0 `openspec-update-change` skill selects a
change, reads its schema-driven artifacts and reconciles only existing planning files after user
confirmation. It never edits code. It has no procedure to audit an older change against the current
plugin-owned customizations or to repair missing plan obligations. The generic delivery guidance is
10,225 of 10,240 UTF-8 bytes, so a large update-specific addendum cannot be added to it without
trimming or changing the shared contract.

## Goals / Non-Goals

**Goals:**

- Make `/openspec-update-change <name>` audit the target change against the current plugin-owned
  customizations before proposing edits and report a gap matrix.
- Keep the new guidance non-duplicative: it defines only the audit-and-polish procedure and reads
  its checklist from the customization guidance already loaded with the skill, so future
  customization changes apply without editing the polish asset.
- Let the polish repair planning artifacts, including missing required planning artifacts, an
  already-approved tracked reference and the independent spec-review record when schema rules
  allow, after user confirmation.
- Keep polish plan-only, preserve schema flexibility and truthful implementation history, and hand
  remaining code, review and evidence work to Apply.

**Non-Goals:**

- No lane/integration review execution, conformance, full gate, GIF capture, code editing, PR
  work, archive or spec sync from `openspec-update-change`.
- No new skill, panel action, rulebook section, runtime API, configuration option, reviewer type
  or automatic validator.
- No change to accepted specs, upstream cached skill files, generic delivery guidance wording or
  the existing reviewer routing order.
- No copy of the current delivery or Explore/Propose policy into `update-polish.md`; duplicated
  rules would drift when those customizations change.

## Decisions

### D1. Separate asset appended only to update-change

Add `packages/plugin-openspec/assets/guidance/update-polish.md`, read once when `OpenSpecSkills`
is constructed, and append it to `openspec-update-change` after the existing delivery guidance and
reviewer routing and before the adapter note. Other skills do not receive it. Keep the asset at
most 4,096 UTF-8 bytes, LF-only, and make it reference the loaded customization guidance as the
single checklist rather than restating or enumerating policy rules.

### D2. Default invocation audits against the current loaded customizations

The addendum triggers whenever the skill runs for a selected change, including
`/openspec-update-change <name>`. Before proposing revisions the agent must resolve the target
change (mapping a named accepted spec to its related change without editing accepted specs) and
audit every artifact, review record, evidence and implementation state against the current
plugin-owned customization guidance loaded with the skill, not only internal coherence. It derives
the checklist from those current texts—the delivery guidance and reviewer routing already
present—so a customization change needs no edit to `update-polish.md`. It reports one gap row per
obligation with status `met`, `missing`, `stale`, `not applicable` or `blocked`, citing the
customization that requires it.

### D3. Plan-only repair with explicit missing-artifact exception

After showing the gap matrix and proposed edits and receiving confirmation, the agent edits one
artifact at a time following the active schema's status/instructions rules. For polish it may
create missing required planning artifacts, copy an already-approved tracked reference and write
the spec-review record; it must not invent approval, create `skipped` artifacts, alter accepted
specs, reset checked implementation history or mark a task complete without its real result. It
never edits code, runs implementation, performs execution reviews, captures evidence or does other
work the customizations assign to Apply or a verification pass, and never writes fabricated
verdicts or evidence. Missing execution work becomes unchecked tasks or findings with a handoff to
`openspec-apply-change` or a verification pass. After material edits it obtains a fresh
independent spec review as the customizations require and records that review's true verdict;
findings require repair and re-review.

### D4. Wiring, manifest and delivery tests

Extend the `ASSET_CANDIDATES` map, constructor and `provider.get()` composition in
`src/host/skills.ts`; add the asset to `package.json` `files`. Extend
`test/skill-provider.test.ts` to assert: update-change contains the polish asset after static
guidance and routing and before the adapter note; other skills do not contain it; the asset stays
within 4,096 bytes and LF-only; the manifest lists it; key procedure clauses (trigger, target
resolution, checklist derived from the loaded current customizations, explicit anti-duplication,
plan-only boundary and fresh spec review) are delivered; and concrete policy enumerations from the
current customizations are not copied into the new asset. Run `node scripts/build.ts` and
`node scripts/generate.ts` to refresh committed outputs and setup copies; the final gate runs
`pnpm verify:changed` so affected plugin and setup suites are covered before integration review
and release.

## Risks / Trade-offs

- Audit-and-polish adds model instructions on every Update invocation; keep the procedure concise
  and scope it to plan repair so ordinary updates do not become Apply runs.
- Deriving the checklist from loaded guidance relies on that guidance staying the single source
  for plan obligations; any future plan requirement must be added to the customization guidance,
  not only to the new asset.
- A prompt-only audit can be skipped or paraphrased; tests prove delivery, not behavior. A
  follow-up validation should run the workflow on a real stale change.
- Upstream may change `openspec-update-change`; the addendum is appended at load time and must
  keep its override boundaries explicit (missing-artifact creation and spec-review record).

## Migration Plan

`OpenSpecSkills` reads the new asset at construction, so updated guidance appears after the
OpenSpec provider is recreated by the normal plugin lifecycle; already loaded skill bodies stay
unchanged. Rebuild compiled output and regenerate setup copies. No data migration.
