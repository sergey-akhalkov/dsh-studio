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
`design/approved/approval.md`.

## Goals / Non-Goals

**Goals**

- Make completion milestones match the owner's delivery events.
- Keep `Done-Done` a separate, stricter outcome.
- Use a small explicit local record for PR/release/sync facts; do not add a GitHub runtime service.
- Preserve existing behavior for changes with no delivery record.
- Keep review findings, stale evidence, unavailable reviewers, drafts and cancellation honest.
- Keep the existing approved E layout, seven labels, actions and dock placement.

**Non-Goals**

- No CSS or dock-surface changes; those belong to active change `align-openspec-lifeline-dock`.
- No GitHub API calls, webhooks, merge automation or agent-side PR merges.
- No new stage names or a separate eighth visual step; Done-Done is a status/badge outcome.
- No spec sync or archive by the agent.

## Decisions

### D1 — Delivery milestones drive the seven stages

When a valid delivery record exists, the active stage is the first incomplete milestone:

| Stage | Completed when | Active while | Evidence |
| --- | --- | --- | --- |
| Explore | Propose starts: a change exists or the session mode is `plan` | before Propose | session |
| Propose | `planPr.state` is `open` or `merged` | before the plan PR opens | delivery record + spec review |
| Review | `planPr.state` is `merged` | plan PR is open | delivery record |
| Apply | `implementationPr.state` is `open` or `merged` | plan PR is merged and no implementation PR exists | delivery record + tasks/review |
| Verify | `implementationPr.state` is `merged` | implementation PR is open | delivery record + integration review |
| Complete | Verify is complete and every task is checked | implementation PR is merged with unchecked tasks | tasks |
| Archive | Complete is complete, the change is archived and `sync` is true | Complete is complete until archive and sync are confirmed | archive folder + record |

`planPr` is only truthful after current independent spec-review PASS; a record that contradicts the
current admission is shown as a warning and does not grant Apply in the panel/Host gate.
`implementationPr` is opened only after Apply/Verify, including a current integration PASS.

### D2 — The delivery record is explicit and small

Path: `openspec/changes/<name>/reviews/delivery.json`. Because it is under `reviews/`, it is
excluded from plan and integration digests and never stales spec PASS.

Schema:

```json
{
  "schema": 1,
  "planPr": { "url": "https://github.com/...", "state": "open", "mergeCommit": "<optional sha>" },
  "implementationPr": { "url": "https://github.com/...", "state": "merged", "mergeCommit": "<optional sha>" },
  "release": { "state": "released", "version": "11.0.0-rc125" },
  "sync": true
}
```

- `planPr` and `implementationPr` are optional until the corresponding PR exists. Each requires a
  non-empty URL and `state` equal to `open` or `merged`; optional `mergeCommit` must be a 7–40
  character hexadecimal SHA.
- `release` is optional until confirmed. Its `state` is `released` or `not-required`; `version` is
  optional. Absence means release is not confirmed.
- `sync` is optional boolean; true confirms delta specs were synced.
- Archive state is derived from the change folder, not duplicated in the record.
- Missing file: legacy mode. Present malformed file: no milestone is trusted; the line shows the
  record is invalid and how to fix it.
- The agent writes `planPr` open when opening the plan PR, updates it to merged only after owner
  confirmation, writes `implementationPr` open when opening the implementation PR, updates it to
  merged only after owner confirmation, and records release/sync only on confirmed facts. The
  owner may edit the record directly.

### D3 — Technical review facts stay badges, not milestone regressions

Canonical findings, stale plans, pending/reviewing, unavailable/draft/cancelled overlays and a
stale integration review remain honest warnings/actions. They do not rename a stage or reopen a
completed milestone. A completed `Verify` stays complete when a later release commit stales the
integration digest; an open implementation PR whose integration evidence is stale shows a warning
until refreshed. A stale plan before the plan PR merges keeps Apply closed through the existing
Host/panel gate.

### D4 — Done-Done is a separate final outcome

`Done-Done` is true only when all seven stages are complete, both PRs are `merged`, release is
`released` or `not-required`, `sync` is true and the change is archived. When archive and sync are
complete but release is not confirmed, all seven stages are done and the badge/status says release
is pending; Done-Done stays false.

### D5 — Legacy fallback avoids breaking existing changes

A session whose change has no `reviews/delivery.json` keeps the current local derivation
(canonical spec review, tasks, integration digest, archived flag). Legacy mode never claims
Done-Done. This preserves existing active and archived changes until they acquire a record.
Changes with a valid record use milestone mode. A present invalid record shows the delivery-record
error and does not advance milestones.

### D6 — Host reads the record once per life-line request

The `life=1` route resolves the active change or, for archived sessions, the archived change
folder, reads `reviews/delivery.json` and returns a parsed `delivery` object. The client remains a
pure renderer. No network or GitHub call is made. Tests cover active, archived, missing and
malformed records.

### D7 — Styles are owned by the existing dock change

`align-openspec-lifeline-dock` already has a reviewed plan, implementation branch, rendered
evidence and GIF for matching Timeline/Goal geometry and surface. This change does not duplicate
or conflict with those CSS edits. Before this change's PR, the branch must be rebased on whatever
of that change has landed; final delivery evidence verifies both the milestone statuses and the
dock alignment.

## Risks / Trade-offs

- PR states are explicit evidence, not automatically verified GitHub facts. A forgotten update can
  show an earlier stage until the record is corrected; the UI never invents a merge or release.
- Legacy changes without a record keep the old integration-digest behavior; new changes and changes
  with a record get the milestone model. The migration is documented in guidance.
- A malformed record blocks milestone trust rather than guessing. The status names the file and
  parser reason.
- The multi-line life line remains taller than the single Timeline bar; the style change matches
  width/surface/typography without hiding content.

## Migration Plan

Deploy the Host reader and Client state changes with generated outputs. Existing changes remain
legacy until they gain a record. Add `reviews/delivery.json` to the current
`enforce-spec-review-admission` change so its already-merged plan/implementation PRs, release
`v11.0.0-rc125` and pending sync/archive are represented. Roll back by restoring the previous Host
route/client derivation; delivery records stay harmless tracked evidence.
