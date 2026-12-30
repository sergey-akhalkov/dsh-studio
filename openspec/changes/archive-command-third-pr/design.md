# Design

## Context

See `proposal.md` for motivation. Target base: `origin/main` at `d626cf69a` (OpenSpec CLI 2.5.0). The six official skills are materialized from the selected managed CLI in `packages/plugin-openspec/src/host/skills.ts`; plugin guidance is appended at load time only to Propose, Update and Apply. Archive is currently delivered unchanged, and `rulebook.ts` describes it as having no plugin-owned instructions.

The current delivery policy requires a records-only PR after implementation merge and forbids the agent from syncing or archiving. The panel's `Archive` action directly calls the Host archive route, which invokes `openspec archive <name> --yes`; it has no PR creation and bypasses a third PR. `delivery.json` schema 1 accepts `planPr`, `implementationPr`, `release` and `sync`; unknown fields invalidate the record. `client/index.tsx` computes `Done-Done` from an archived folder, `sync: true`, `release.released` and all tasks checked.

The archive command binds through the same skill catalog used by Apply and Update. The review gate currently recognizes `/openspec-update-change` and `/openspec-apply-change` in `NAMED_COMMAND_RE`, and `WORKFLOW_SKILLS` excludes `openspec-archive-change`. Its managed-write check already permits writes inside the change and review directories, and permits writes outside them only when canonical spec review is PASS, the plan PR is merged and the plan digest is current.

## Goals / Non-Goals

**Goals:**

- Make `/openspec-archive-change <name>` the single explicit owner completion command and the trigger for the third PR.
- Fold final delivery facts, spec sync, verified task closeout and archiving into that third PR.
- Keep the panel read-only and make Archive another composer draft.
- Preserve owner-only merge and release gates, review durability and existing managed-write safeguards.

**Non-Goals:**

- No merge automation, auto-merge, release automation or direct push to `main`.
- No alias command `/openspec-archive`; the official skill name stays `/openspec-archive-change`.
- No `delivery.json` schema change and no `archivePr` field; the archive PR does not self-record its own merge commit.
- No git/forge merge detection in the Host for implementation PRs; main lifecycle state continues to come from committed delivery facts and folder location.
- No automatic closure of unverified implementation or review tasks.

## Approved UX

Selected journey: **variant A — command to third PR**. Three complete prototypes were shown in Explore: A (command to PR #3), B (panel draft of the command to PR #3), and C (command to preflight summary and confirmation). The owner chose A ("Мне нравится вариант А") and accepted the supporting panel alignment: the panel `Archive` button inserts the same command into the composer instead of mutating the project.

Approved prototype: [index.html](design/approved/index.html)

States and flows:

| State | Flow | Evidence |
|---|---|---|
| Entry before command | Owner has verified the release; assistant explains the command and the remaining closeout task | [entry.png](design/approved/states/entry.png) |
| Agent preparing PR #3 | Command sent; agent verifies implementation merge, release and tasks, syncs specs, archives and writes delivery facts | [working.png](design/approved/states/working.png) |
| PR #3 awaiting merge | Agent reports the PR contents; owner merges or closes it | [prReady.png](design/approved/states/prReady.png) |
| Done-Done | PR #3 merged; archive and final facts are in main | [success.png](design/approved/states/success.png) |
| Error | A remaining task lacks evidence; nothing is changed or archived | [error.png](design/approved/states/error.png) |
| Cancel/return | PR #3 closed without merge; main is unchanged and the command can be repeated | [cancel.png](design/approved/states/cancel.png) |
| Narrow viewport | Fragment stacks without horizontal overflow | [narrow.png](design/approved/states/narrow.png) |
| Panel Archive → draft (supporting path) | Active change panel action inserts the archive command into the composer without mutating | [panel-archive-action.png](design/approved/states/panel-archive-action.png), [panel-draft.png](design/approved/states/panel-draft.png) |

The approved prototype uses synthetic demonstration data with one remaining closeout task (`2.8 Release verification`) to show verified task closure. Existing real changes may already have all tasks checked. Before PR #3 merges, the card in the main checkout shows the previous committed state; after merge it shows Done-Done.

## Decisions

### D1. Three PRs, three owner decisions

`/openspec-propose` produces PR #1 (plan). `/openspec-apply-change` produces PR #2 (implementation). `/openspec-archive-change` after release verification produces PR #3 (completion). This is the normal success cycle; defect or out-of-plan work may require additional PRs and must not be hidden to keep the count at three. The records-only PR is removed; PR #3 replaces it.

### D2. Archive gets its own plugin-owned guidance

Add `assets/guidance/archive-guidance.md` and append it only to `openspec-archive-change`, using the same load-time asset mechanism as `update-polish.md`. Update `delivery-guidance.md` to remove the records-only PR and the blanket sync/archive prohibition, and to point Apply/Propose at the archive command as the post-release completion step. Keep reviewer routing out of the archive guidance.

Why a separate asset: Archive needs operational completion steps, not the whole engineering review policy. It stays within the upload manifest and can have its own content budget without growing the delivery guidance beyond its existing 11,264-byte budget (the spec delta also corrects the stale 10,240-byte wording). The upstream official archive skill prompts for sync choices and warns about incomplete tasks; archive guidance defines the repository path: proceed without redundant questions on the normal path, always sync unless blocked, and stop instead of warning and archiving incomplete work.

### D3. Archive completion procedure

On an explicit `/openspec-archive-change <name>` invocation, the agent:

1. Starts from fresh `origin/main`. If the change is already archived in fresh `origin/main`, reports it as complete and creates nothing. Otherwise, if an unmerged archive branch or PR for this change already exists, resumes that branch/PR instead of starting over. A fresh active change starts on a separate archive branch/worktree and binds the named change.
2. Verifies the implementation PR is merged and obtains its merge commit; verifies the confirmed release version and records `release`. Invocation is the owner's confirmation that the release was published and verified; the agent must not invent a missing version or infer release from branch/task state.
3. Audits every unchecked task. Marks only closeout tasks whose completion is evidenced by the confirmed merge/release; if any implementation, review or verification task is incomplete or unevidenced, stops and reports it without ticking it.
4. Synchronizes every delta spec into main specs with the official sync workflow, respecting accepted requirements from other changes; stops on conflict or validation failure.
5. Writes final `delivery.json` schema 1 facts: `planPr` as already recorded, `implementationPr` merged with verified merge commit, `release` released and `sync: true`. The record is valid only after that state exists.
6. Archives the change using the official archive flow and validates main specs and the change state.
7. Commits and pushes the archive branch and opens PR #3 with the change link, synced capabilities, closed tasks and evidence, release version, delivery record and validation results. The agent never merges or enables auto-merge.

On preflight failure, the agent stops before opening a PR and leaves `main` unchanged. A failed or closed PR leaves the change active in `main`. Repeating the command distinguishes two states: archive present in fresh `origin/main` means complete; archive present only on an unmerged branch/PR means resume that branch/PR, verify its final facts and validation, reopen a closed PR when possible and push/update it without creating a duplicate. It never treats an unmerged branch archive as complete.

### D4. Final delivery facts stay in schema 1

No new delivery field is added. PR #3 cannot record its own merge commit, and no post-merge PR is added. Final confirmation in `main` is the presence of the archived change with final role facts and all tasks checked; `main` receives them atomically with PR #3's merge. The archive branch may display final state before PR #3 merges; this is an internal branch view, and `main` remains authoritative. This avoids a fourth PR and keeps `delivery.json` valid for existing readers.

Done-Done copy uses only confirmed schema-1 facts and does not assert a PR count: "Done-Done: implementation is merged, release is confirmed, specs synced and the change archived." This stays truthful for legacy two-PR records and the new three-PR cycle; the computed condition stays archive + `sync: true` + `release.released` + all tasks checked. Between implementation merge and archive merge, main still holds the previous committed record and can show Verify/Awaiting PR merge; the panel must not claim Done-Done early. Host git/forge merge detection is out of scope; this known lifecycle lag is the accepted cost of three PRs.

### D5. Evidence-based task closure

Archive invocation confirms release verification, not that every checkbox is done. Closeout tasks may be checked in PR #3 only with concrete evidence (for example the verified merge or the confirmed released version). An unchecked substantive task stops completion with its name and reason. Archive never adds a new archive checkbox to `tasks.md`, because the Host archive path requires all tasks complete before moving the change.

### D6. Command binding without relaxing the gate

Add `openspec-archive-change` to command binding recognition (`NAMED_COMMAND_RE` and workflow skill recognition) so a session invoked with `/openspec-archive-change <name>` binds the named active change and spec-flow state. No managed-write permission is widened: on the fresh main branch the plan PR is merged and its plan digest is current, so spec writes are authorized by the existing rule; change/review directory writes remain allowed. After the archive move, no further managed writes occur. Resuming an unmerged archive branch relies on branch/PR state, not on re-binding an archived folder; the review gate may clear a binding when the active directory leaves main, and only an archive present in fresh `origin/main` counts as completion. The archive command is not a reviewer workflow and gets no reviewer routing.

### D7. Panel is read-only again; Archive becomes a draft

Remove direct Archive mutation from the panel: the Archive HTTP route, its CLI mutation path, `requestArchive`, archive busy/refusal state and Host archive safeguards tied to that route are removed. The panel `Archive` action on active changes fills `/openspec-archive-change <name>` in the composer without submitting. It does not need task-completion or delivery-merge gating because it performs no mutation; the command's own preflight decides eligibility. Archived changes remain read-only with no action. Change-card and detail actions adapt accordingly.

Alternative rejected: keeping the direct route as a hidden/fallback mutation would let archive happen without PR #3 and without final record facts, contradicting the three-PR contract.

### D8. Rulebook and spec cleanup

Update the Archive rulebook workflow to `custom=true`, draft `/openspec-archive-change <name>`, exact archive guidance instructions from the same asset delivered to the skill, and notes describing preflight, sync, task audit, archive PR and owner merge. Pass that asset text explicitly from the Host rulebook registration to `buildOpenSpecRulebook`; do not reuse the Explore guidance argument. Update Propose and Apply rulebook instructions and notes too so they no longer require a records-only PR or describe Archive/sync as human-owned. Remove the superseded legacy `Plugin settings rulebook` requirement from `openspec-skills` whose official-only Propose/Apply/Archive scenarios contradict current implementation and the newer `Plugin settings rulebook with plugin-managed workflows` requirement; keep and update the newer requirement.

## Risks / Trade-offs

- Main life line lags between PR #2 merge and PR #3 merge because no record update lands until PR #3; mitigation: documented behavior and Done-Done copy; future Host merge detection is separate work.
- Archive sync may conflict with concurrent changes to the same capability; mitigation: stop, report files/conflicting requirements, leave branch unmerged.
- A partially prepared archive branch or PR may exist after failure; mitigation: idempotent resume reuses it instead of duplicating.
- Removing the Host archive route is breaking for any external client; mitigation: the panel is the only caller in the repository, tests cover the new draft-only behavior, release notes call out the change.
- Archive branch can show final state before PR #3 merge; mitigation: main is authoritative and the command report identifies PR #3 as awaiting owner merge.
- Guidance-only procedure can be skipped by a model; mitigation: explicit skill-guidance assertions, rulebook display, and command-binding tests.

## Migration Plan

1. Ship the updated guidance, archive skill asset, rulebook and panel behavior in one release.
2. Existing active changes keep their current records; invoking `/openspec-archive-change <name>` finalizes them into PR #3 without a records-only PR.
3. Existing archived changes remain readable; their records are already schema 1.
4. Historical archived changes with two-PR records keep their state and show the neutral confirmed-facts Done-Done copy rather than a false three-PR claim.
5. Rollback restores the previous plugin version; no data migration is required and archive PRs already merged remain valid history.

## Open Questions

None that change the approved flow; exact lifecycle wording is an implementation detail within the approved states.
