# Design

## Context

The current life line in `packages/plugin-openspec/src/client/index.tsx` treats a current
integration-review PASS over the current implementation digest as the gate for `Verify` and
`Complete`. A release version bump changes tracked paths, stales that digest and turns a delivered
change back to `Verify`. The owner's screenshot after release `v11.0.0-rc125` shows all tasks
checked, spec review PASS, and the line still stuck on `Verify`.

The owner reviewed three status models (A: seven official milestones plus Done-Done and a delivery
record; B: four grouped phases; C: seven stages without PR/release facts) and explicitly approved
implementation. The approved reference is
`design/approved/status-model.html`, with the owner's approval recorded in
`design/approved/approval.md`. The owner's quote makes release a mandatory Done-Done condition.

The Goal/Timeline dock style alignment was delivered separately by PR #118
(`align-openspec-lifeline-dock`, merge commit `397d4bc73`) and is on `main`; it is not duplicated
here. This change refreshes onto that base and checks the final milestone line alongside it.

## Goals / Non-Goals

**Goals**

- Make completion milestones match the owner's delivery events.
- Keep `Done-Done` a separate, stricter outcome that requires a confirmed release.
- Use a small explicit local record with strict schema and sequence validation; no GitHub runtime
  service and no data inferred from local git.
- Bind a confirmed plan merge to the current plan inputs; a fresh PASS after plan edits never
  reopens Apply until an updated plan PR is merged and recorded.
- Separate initial handoff gates from later technical warnings; confirmed milestones never revert
  because a digest became stale.
- Wire milestone Apply/Archive admission into the existing Host and panel gates.
- Preserve existing behavior for changes with no delivery record; an invalid record blocks
  milestone trust honestly.
- Keep review findings, stale evidence, unavailable reviewers, drafts and cancellation honest.
- Keep the existing approved E layout, seven labels, actions and dock placement.

**Non-Goals**

- No CSS or dock-surface changes; those belong to merged change `align-openspec-lifeline-dock`.
- No GitHub API calls, webhooks, merge automation, agent-side PR merges, releases, sync or archive.
- No new stage names or a separate eighth visual step; Done-Done is a status/badge outcome.
- No release exception such as `not-required`.

## Decisions

### D1 — Delivery milestones drive the seven stages

When a valid delivery record exists, the active stage is the first incomplete milestone:

| Stage | Completed when | Active while | Evidence |
| --- | --- | --- | --- |
| Explore | Propose starts: a change exists or the session mode is `plan` | before Propose | session/change |
| Propose | `planPr.state` is `open` or `merged` | before the plan PR opens | valid record |
| Review | `planPr.state` is `merged` | plan PR is open | valid record |
| Apply | `implementationPr.state` is `open` or `merged` | plan PR is merged and no implementation PR exists | valid record |
| Verify | `implementationPr.state` is `merged` | implementation PR is open | valid record |
| Complete | Verify is complete and every task is checked | implementation PR is merged with unchecked tasks | tasks |
| Archive | Complete is complete, the change is archived and `sync` is true | all tasks checked until archive and sync are confirmed | archive folder + valid record |

Only a valid record grants a PR milestone. `planPr` is checked at handoff against current
independent spec-review PASS, and `implementationPr` against a merged plan PR and current
integration PASS (D3). Review completion stays confirmed, but Apply admission also requires that
the merged plan version matches current plan inputs (D8); a fresh PASS on an edited plan does not
reopen Apply with the old merge commit. Once recorded, a confirmed PR milestone stays done even
when later review facts change. A missing record uses legacy derivation (D5); an invalid record
grants no stage after Explore (D2).

### D2 — The delivery record is explicit, strict and small

Path: `openspec/changes/<name>/reviews/delivery.json`. Because it is under `reviews/`, it is
excluded from plan and integration digests and never stales a review PASS.

A valid full record:

```json
{
  "schema": 1,
  "planPr": {
    "url": "https://github.com/owner/repo/pull/123",
    "state": "merged",
    "mergeCommit": "0123456789abcdef0123456789abcdef01234567"
  },
  "implementationPr": {
    "url": "https://github.com/owner/repo/pull/124",
    "state": "merged",
    "mergeCommit": "abcdef0123456789abcdef0123456789abcdef01"
  },
  "release": { "state": "released", "version": "v11.0.0-rc125" },
  "sync": true
}
```

- Top-level object: only `schema` (exactly `1`), optional `planPr`, `implementationPr`, `release`,
  `sync`; unknown fields are invalid.
- `planPr`/`implementationPr`: non-empty URL string; `state` exactly `open` or `merged`;
  `mergeCommit` is a required 7–40 hex SHA when `state` is `merged` and forbidden when `open`.
- `implementationPr` requires `planPr.state === 'merged'`; an implementation PR without a merged
  plan PR or with an open plan PR is an impossible sequence and invalid.
- `release` requires `implementationPr.state === 'merged'`; `state` must be `released` (there is no
  `not-required` or pending value); optional `version` is a non-empty string.
- `sync` is optional boolean; `sync: true` requires `implementationPr.state === 'merged'`.
- Plan and implementation URLs must differ unless both states are `merged`. The exception is the
  documented in-flight single-PR migration: `enforce-spec-review-admission` used PR #106 for both.
- Archive state is derived from the change folder and never stored in the record.
- Missing file: legacy mode, no Done-Done (D5). An existing but unreadable file or a file with
  invalid JSON, schema, sequence or unknown fields is invalid: the whole record is rejected and no
  delivery milestone is trusted.
- Invalid record behavior: Explore stays done when the change exists; Propose is active and the
  correction warning names the file, parser reason and how to fix it. Locally confirmed task
  counts, current spec/integration review facts and the archived-folder fact stay visible as
  warnings/metadata, but no stage after Explore is marked done, Apply and Archive/Host archive are
  closed, and Done-Done is false.
- Structural validation is pure file validation. Host Apply admission additionally verifies that
  `planPr.mergeCommit` resolves to a commit whose plan-input digest matches the current plan (D8);
  a mismatch or unresolved commit is not a record-syntax error, but keeps Apply closed.
- Lifecycle: see D9. Owners may edit the record directly; an agent writes only confirmed facts.

### D3 — Handoff gates and later warnings are different rules

**Initial handoff conditions (blocking, checked when a PR is opened/recorded or Apply starts):**

- A plan PR is opened/recorded `open` only after current independent spec-review PASS; until then
  Propose stays active, the plan stays locked and no handoff/Apply is offered (existing Host
  publication and panel gates still enforce this).
- An implementation PR is opened/recorded `open` only after the plan PR is merged and the
  integration review is current PASS, after Apply, Verify, conformance, gate and evidence. Guidance
  and review enforce the handoff; the record parser also rejects `implementationPr` without a
  merged `planPr`. Integration staleness after the PR exists is not retroactive evidence of a bad
  handoff.
- In milestone mode Apply additionally requires a valid record with a merged plan PR whose
  `mergeCommit` matches current plan inputs and current canonical spec PASS (D8). A fresh PASS
  after plan edits does not satisfy the plan-merge requirement while the record still names the
  earlier merged plan; a session overlay never substitutes for canonical PASS.

**Later technical facts (warnings, not milestone regressions):**

- Canonical spec-review findings/stale/pending, integration-review findings/stale/missing and
  session overlays `reviewing`, `unavailable`, `draft`, `cancelled` remain visible with their
  existing contextual actions: cancel review, view findings/repair, draft discussion/retry, open
  plan/tasks when PASS, etc.
- They never rename the active stage, revert a confirmed PR milestone or revoke Done-Done.
- They still gate what is not yet open: Apply remains closed until current spec PASS and a merged
  plan PR whose merge commit matches the current plan; the implementation PR handoff waits for
  current integration PASS; plan handoff waits for current spec PASS.

**Precedence and combinations:**

1. Valid record facts determine confirmed milestones, archive completeness (folder + `sync`) and
   Done-Done; the Host-verified plan-merge match gates Apply admission but never removes the
   confirmed Review milestone.
2. Local task counts determine Complete once Verify is complete.
3. Technical review facts and overlays are warnings/actions only; they never override a confirmed
   milestone or Done-Done.
4. Invalid record overrides milestone trust entirely (no stage after Explore; Apply/Archive closed;
   Done-Done false); missing record selects legacy derivation (never Done-Done).

Examples: `planPr: open` plus later spec findings keeps Propose done/Review active with warning and
keeps Apply closed; `planPr: merged` plus stale spec keeps Review done/Apply active but disables
Apply and Host managed writes until fresh PASS; if the plan was edited after the merge, that fresh
PASS still keeps Apply closed until an updated/new plan PR is merged and `planPr.mergeCommit`
matches the current plan; `implementationPr: open` plus stale integration keeps Apply done/Verify
active with warning until the PR merges; `implementationPr: merged` plus a later release-staled
integration keeps Verify done and Complete/Archive progress; a complete valid Done-Done record
with stale integration or findings remains Done-Done with warnings. Overlays affect only the
session's warning/actions and never canonical state or another session.

### D4 — Done-Done is a separate final outcome

`Done-Done` is true only when a valid record confirms both PRs `merged`, all seven stages are
complete (Explore through Archive, every task checked, `sync` true and the change archived), and
release is `released`. There is no `not-required` exception. When archive and sync are complete but
release is absent, all seven stages are done and the badge/status says release is pending;
Done-Done stays false. Technical warnings never revoke Done-Done once its conditions hold.

### D5 — Legacy fallback avoids breaking existing changes

A session whose change has no `reviews/delivery.json` (ENOENT) keeps the current local derivation
(canonical spec review, tasks, integration digest, archived flag). Legacy mode never claims
Done-Done. This preserves existing active and archived changes until they acquire a record.
Changes with a valid record use milestone mode. A present invalid record follows D2. An existing
but unreadable record is invalid, never legacy.

### D6 — Host reads the record once per route

The `life=1` route resolves the active change or, for archived sessions, the archived change
folder, reads `reviews/delivery.json` and returns a parsed `delivery` fact (mode `record` with
validated facts, `legacy` for missing, or `invalid` with the bounded error) in the session snapshot.
Active change rows and detail payloads carry the same parsed `delivery` fact for the panel. For a
structurally valid record with `planPr: merged`, the Host also returns a derived plan-merge status
computed by comparing the plan-input digest at `planPr.mergeCommit` with the current working-tree
plan inputs (same allowlist, checkbox normalization and `reviews/**` exclusion as plan admission):
`current`, `mismatch` or `unverified` (commit missing/unreadable). The client remains a pure
renderer; no network or GitHub call is made. Tests cover active, archived, missing, invalid,
matching, mismatched and unverified records.

### D7 — Styles are owned by the merged dock change

`align-openspec-lifeline-dock` was delivered by PR #118 (merged `397d4bc73`). This change does not
duplicate or conflict with those CSS edits. Before opening its own implementation PR, this branch
must merge or rebase the latest `origin/main` (which includes that style merge), and final delivery
evidence verifies both the milestone statuses and the dock alignment together.

The owner also asked for the life line to sit directly above Goal instead of below it. Goal, Todo,
Timeline and OpenSpec are all entries of the same ordered `conversation.input.dock` list (Todo 0,
Goal 10, Timeline 20, OpenSpec currently 30). Setting OpenSpec's registration `order` to `5`
places it directly above Goal without any CSS or shell change. `order` is the only layout knob;
the existing Goal/Timeline styling stays owned by PR #118.

### D8 — Host and panel milestone gates

Milestone mode changes the existing gates rather than adding a parallel UI-only rule:

- **Host managed-write guard (`ReviewGate`)**: for a bound author or delegated implementer calling
  a managed file mutation, a valid record requires `planPr.state === 'merged'` AND the
  Host-verified plan-merge status `current` (the plan inputs at `planPr.mergeCommit` equal current
  plan inputs), in addition to current canonical spec PASS. Recording `implementationPr`
  open/merged does not change this admission condition. An open/absent plan PR denies
  implementation writes with a reason naming the unmerged plan PR; a mismatch because the plan
  changed after merge denies with a reason naming the updated plan PR that must be merged and
  recorded, even when spec review is fresh PASS; an unresolved merge commit denies with an
  unverifiable-merge reason; an invalid record denies with the record error even at canonical
  PASS; canonical stale/findings/review state denies with the existing review reason. Edits
  inside the change planning directory and `reviews/` stay allowed so a plan or record can be
  repaired. A missing record preserves the existing PASS-only allow. Denials are tested directly
  at `ReviewGate.preTool`, including a delegated implementer inheriting the binding; stale review
  after PR open/merge stays denied until fresh canonical PASS and, if the plan changed, a
  confirmed merged plan matching the current plan.
- **Panel phase and actions**: the Host `changePhase` and active row/detail `delivery` plus derived
  plan-merge status drive phase and action enablement. In milestone mode:
  - `ready-to-apply` and `applying` require a valid record whose merged plan PR matches current
    plan inputs, plus canonical PASS (and implementation PR not merged); invalid records, open
    plan PRs, stale plan merges and non-PASS review stay out of these phases.
  - `complete` requires a valid record with merged implementation PR and every task checked and
    is NOT revoked by later stale/findings spec or integration evidence (warnings remain visible
    in the life line). An invalid record cannot show complete.
  - Card and detail Apply are enabled only when the change is not complete, the record is valid,
    plan PR is merged with a current plan-merge match, implementation PR is not merged and
    canonical review is PASS; they are otherwise disabled and inert with the unmet reason.
  - Archive is enabled only when the record is valid, implementation PR is merged and every task
    is checked; later technical warnings do not disable it once those conditions hold.
  - Missing records keep the legacy panel rules; archived changes stay archived.
- **Host archive route**: in milestone mode, a present record must be valid and have
  `implementationPr.state === 'merged'`; otherwise the archive request returns 409 with the reason
  and the change stays active. A missing record keeps the existing task-complete authorization.
  This keeps Complete honest: archiving cannot happen while the implementation PR is open.
- **Data flow**: the parsed `delivery` fact, derived plan-merge status and Host-computed phase
  travel on existing change row/detail/life routes. The client derives only presentation
  states/reasons from those facts.
- **No relaxation of existing gates**: spec-review PASS admission, publication control, overlay
  isolation, planning-write allowance and archive authorization stay as specified by the parent
  change; this change adds the milestone conditions.

### D9 — Record updates are delivered like code, without agent merges

The agent writes and delivers the record at each handoff:

1. After opening the plan-only PR, write `planPr` `open`, commit and push to the planning branch,
   verify the PR head contains it, then request the owner's merge.
2. After the owner confirms the plan merge (verified with `gh`), fetch `origin/main`, create the
   implementation branch from the merged base, update `planPr` to `merged` with the confirmed merge
   commit, commit and push on that branch before any Apply edit; only then begin Apply.
   If plan inputs change after the merge, a fresh spec PASS is not enough: the agent opens an
   updated/new plan PR with the changed plan, the owner merges it, and the agent updates
   `planPr.url`/`mergeCommit` on the implementation branch (commit and push) before Apply resumes.
   The confirmed Review milestone stays done; Apply stays closed with an updated-plan warning.
3. After opening the implementation PR, write `implementationPr` `open`, commit and push to the
   implementation branch, verify the PR head contains it, request the owner's merge.
4. After the owner confirms the implementation merge, create a records-only follow-up branch from
   refreshed `origin/main`, update `implementationPr` to `merged` with the confirmed merge commit,
   tick the PR-merged task, commit/push and open a records-only follow-up PR for the owner to
   merge. This is what closes Complete (all tasks checked) and opens Archive.
5. Release and sync are recorded only after the owner confirms the release and sync. Agents never
   merge, auto-merge, release, sync or archive.

The record's own path lives under `reviews/`, so these commits never stale spec or integration
PASS records. The plan only, implementation PR, and records follow-up remain separate owner-merged
artifacts, consistent with the owner's delivery model.

### D10 — Migration of the in-flight parent change

Add `openspec/changes/enforce-spec-review-admission/reviews/delivery.json` with
`schema: 1`, `planPr` and `implementationPr` both pointing at PR #106
(`https://github.com/sergey-akhalkov/dsh-studio/pull/106`, `state: merged`, mergeCommit
`b9a6082e5f3d9d3d9f4215cd38e8d74ffe202f9a`), `release: { state: "released", version: "v11.0.0-rc125" }`
and no `sync`/archive because those have not happened. The documented in-flight migration used one
PR for both plan and implementation, which is why equal merged URLs are valid. With all parent
tasks checked this record shows Archive active, sync/archive pending and Done-Done false, instead
of the legacy stale Verify. The parent plan inputs are unchanged since that merge, so the Host
plan-merge verification reports `current` for the migrated record. No sync or archive is performed
by this change.

## Risks / Trade-offs

- PR states are explicit evidence, not automatically verified GitHub facts. A forgotten update can
  show an earlier stage until the record is corrected; the UI never invents a merge, release or
  sync.
- Plan-merge verification depends on `planPr.mergeCommit` resolving in local git history and
  containing the plan inputs at the merged state. An unresolved commit or changed plan closes
  Apply with an explicit reason instead of admitting work against an unmerged plan; updating the
  record to a confirmed updated/new merge restores admission after a fresh PASS.
- An invalid record blocks delivery-dependent actions until fixed; local facts stay visible to make
  the repair obvious.
- Legacy changes without a record keep the old integration-digest behavior; new changes and changes
  with a record get the milestone model. Migrate a change by adding its record.
- Implementation-PR initial integration PASS is a workflow handoff condition verified by guidance,
  review and tests, not re-checked retroactively by the Host (a later stale digest must not reopen
  a confirmed milestone). The Host does enforce the plan-merge/Apply gate and record validation.
- The multi-line life line remains taller than the single Timeline bar; style alignment is owned by
  merged PR #118.

## Migration Plan

Deploy the Host reader, gates and Client state changes with generated outputs. Existing changes
remain legacy until they gain a record. Add the parent migration record from D10. Roll back by
restoring the previous Host route/gates/client derivation; delivery records stay harmless tracked
evidence. When syncing this change, archive active change `enforce-spec-review-admission` first so
its `openspec-life-line`, `openspec-panel` and `openspec-review-admission` specs exist, then sync
these deltas.
