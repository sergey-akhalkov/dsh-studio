# Design

## Context

The plugin deliverer already appends `delivery-guidance.md` and generated reviewer routing to
`openspec-propose`, `openspec-update-change` and `openspec-apply-change`
(`src/host/skills.ts:31-36`, `:364-370`). The upstream 2.5.0 `openspec-update-change` skill selects a
change, reads its schema-driven artifacts and reconciles only existing planning files after user
confirmation. It never edits code. It has no procedure to audit an older change against the current
delivery policy or to repair missing plan obligations. The generic delivery guidance is 10,225 of
10,240 UTF-8 bytes, so a large update-specific addendum cannot be added to it without trimming or
changing the shared contract.

## Goals / Non-Goals

**Goals:**

- Make `/openspec-update-change <name>` audit the target change against the current delivery
  policy before proposing edits and report a gap matrix.
- Let the polish repair planning artifacts, including missing required planning artifacts, an
  already-approved tracked reference and the independent spec-review record when schema rules
  allow, after user confirmation.
- Keep polish plan-only, preserve schema flexibility and truthful implementation history, and hand
  remaining code, review and GIF work to Apply.

**Non-Goals:**

- No lane/integration review execution, conformance, full gate, GIF capture, code editing, PR
  work, archive or spec sync from `openspec-update-change`.
- No new skill, panel action, rulebook section, runtime API, configuration option, reviewer type
  or automatic validator.
- No change to accepted specs, upstream cached skill files, generic delivery guidance wording or
  the existing reviewer routing order.

## Decisions

### D1. Separate asset appended only to update-change

Add `packages/plugin-openspec/assets/guidance/update-polish.md`, read once when `OpenSpecSkills`
is constructed, and append it to `openspec-update-change` after the existing delivery guidance and
reviewer routing and before the adapter note. Other skills do not receive it. Keep the asset at
most 4,096 UTF-8 bytes, LF-only, and make it reference the delivery guidance as the single source
of generic policy rather than restating it.

### D2. Default invocation audits before editing

The addendum triggers whenever the skill runs for a selected change, including
`/openspec-update-change <name>`. Before proposing revisions the agent must resolve the target
change (mapping a named accepted spec to its related change without editing accepted specs) and
audit all artifacts, review records, evidence and implementation state against the current
delivery guidance, not only internal coherence. It reports one gap row per obligation with status
`met`, `missing`, `stale`, `not applicable` or `blocked`. The audit includes proposal scope,
design feasibility evidence, approved prototype reference, delta requirements, lane shape and
owned paths, lane-review tasks, pre-filled task shape, the final serial group, existing review
records and their validity, and implementation/checkbox state.

### D3. Plan-only repair with explicit missing-artifact exception

After showing the gap matrix and proposed edits and receiving confirmation, the agent edits one
artifact at a time following the active schema's status/instructions rules. For polish it may
create missing required planning artifacts, copy an already-approved tracked reference and write
the spec-review record; it must not invent approval, create `skipped` artifacts, alter accepted
specs, reset checked implementation history or mark a task complete without its real result. It
never edits code, runs implementation, performs lane or integration reviews, captures GIF, or
writes fabricated execution, lane, integration or GIF PASS/evidence. Missing execution work
becomes unchecked tasks or findings with a handoff to `openspec-apply-change` or a verification
pass. After material edits it obtains a fresh independent spec review and records that review's
true verdict; findings require repair and re-review.

### D4. Wiring, manifest and delivery tests

Extend the `ASSET_CANDIDATES` map, constructor and `provider.get()` composition in
`src/host/skills.ts`; add the asset to `package.json` `files`. Extend
`test/skill-provider.test.ts` to assert: update-change contains the polish asset after static
guidance and routing and before the adapter note; other skills do not contain it; the asset stays
within 4,096 bytes and LF-only; the manifest lists it; key audit, plan-only and handoff clauses are
delivered. Run `node scripts/build.ts` and `node scripts/generate.ts` to refresh committed outputs
and setup copies; the final gate runs `pnpm verify:changed` so affected plugin and setup suites
are covered before integration review and release.

## Risks / Trade-offs

- Audit-and-polish adds model instructions on every Update invocation; keep the asset concise and
  scope it to plan repair so ordinary updates do not become Apply runs.
- A prompt-only audit can be skipped or paraphrased; tests prove delivery, not behavior. A
  follow-up validation should run the workflow on a real stale change.
- Upstream may change `openspec-update-change`; the addendum is appended at load time and must
  keep its override boundaries explicit (missing-artifact creation and spec-review record).

## Migration Plan

`OpenSpecSkills` reads the new asset at construction, so updated guidance appears after the
OpenSpec provider is recreated by the normal plugin lifecycle; already loaded skill bodies stay
unchanged. Rebuild compiled output and regenerate setup copies. No data migration.
