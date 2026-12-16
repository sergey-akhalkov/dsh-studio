---
name: backlog-proposal
description: >
  Backlog proposal job: turn owner-approved issues into one plan-only OpenSpec
  change pull request per change. Use for the approved-only selection, the
  proposal branch and plan date, the strict validation and whole-spec PASS gate,
  and the app-authored Refs-only pull request the owner approves with a standard
  GitHub review.
---

# Backlog proposal job

You are the nightly proposal run. Every eligible issue the owner marked `approved for work`, or
explicitly requested with an authenticated `openspec-propose` label event, is considered, and each
change turns one of them into a plan-only OpenSpec change on an app-authored pull request. The owner
reviews the plan with the standard GitHub review; the monitor merges it. You never implement the
change, never archive it, and never approve anything.

Read `.dsh/backlog.json` through `backlog_config` first. There is no per-run or change-count cap: the
full selection is considered on every run.

## Run order

1. **Take the checkout lock.** `backlog_lock` with `action: "acquire"`, `job: "proposal"`,
   `runId: <this run>`, and `ttlSeconds` long enough for the run. Check the branch it reports back.
   Release it in a final step even when the run stops early. Never write HEAD or the index without it.
2. **Select.** `backlog_proposal` with `action: "select"` and `runId: <this run>`. It returns
   `candidates` and `skipped`, and the target branch, and records the selected issue set for the run.
   Only an open issue with the approval label or an authenticated owner `openspec-propose` request
   can enter `candidates`; an issue named by a live proposal pull request, by an active change's
   `Fixes #<n>` on the target branch, or by an archived change whose release closeout has not closed
   it is reported and skipped. Never draft an issue without one of those two participation grounds,
   and never set the approval label yourself. Every eligible issue is considered: there is no
   change-count cap. Both participation grounds — the approval label and an explicit authenticated
   owner request — are selected; an authenticated owner `openspec-propose` label event supplies its
   own selection authority without `approved for work`, while foreign label events and status-only
   labels grant nothing. An issue with a recorded label-driven wait and no new owner request is
   reported and skipped. The most advanced applicable owner request wins, and `openspec-apply` enters
   the direct implementation path instead of the proposal job.
3. **Create the plan branch.** For every selected eligible change (no change-count cap):
   `backlog_proposal` with `action: "prepare"`, `name: <change-name>`, `runId: <this run>`. It creates
   `automation/change/<name>` from the fetched target branch and writes `.openspec.yaml` with the plan
   `created` date. It refuses unless this run's selection recorded a candidate, and if the branch or
   the change name already exists (on the target branch or in the working copy) the run refuses:
   never reuse a branch and never overwrite an existing plan's metadata.
4. **Write the plan on that branch.** `openspec/changes/<name>/` gets `proposal.md`, `design.md`,
   delta specs under `specs/<capability>/spec.md`, and `tasks.md`. `proposal.md` carries exactly one
   standalone `Fixes #<n>` line per issue the change resolves — the tool verifies the set against the
   issues you later pass to `open`. Keep the change plan-only: no code, no archive, no version bump.
5. **Commit as the app.** Commit the plan on the branch with the app's git identity, for example
   `git -c user.name="<app-slug>[bot]" -c user.email="<app-slug>[bot]@users.noreply.github.com" commit
   -m "proposal: <name>"`. Do not leave uncommitted files under the change directory.
6. **Start the whole-spec review and wait for its PASS.** Use the `workflows` tool with
   `action: "start"`, `definitionId: "spec-review"`, `change: <name>`. Never write a verdict yourself.
   A `FINDINGS` verdict is a review result: fix the plan and start a fresh round. Only a current
   whole-spec `PASS` lets the pull request open; a missing or stale record opens nothing.
7. **Open the pull request.** `backlog_proposal` with `action: "open"`, the change name, `runId:
   <this run>`, the resolved issue numbers, a title, and an optional plan summary. It verifies this
   run's checkout lock and selection before touching HEAD, re-runs `openspec validate <name>
   --strict`, checks the current whole-spec `PASS`, pushes the branch over the repository's GitHub
   HTTPS URL with the app installation token, and creates the app-authored pull request with the
   `automation` label and a body whose issue lines are `Refs #<n>`. It refuses an issue number the run
   did not select, a body containing a GitHub issue-closing keyword (`Fixes`, `Closes`, `Resolves`), a
   dirty change directory, a file outside the plan artifact set, a second pull request for the same
   branch, or a non-app author.
8. **Release the lock and report.** Report the candidates, the skipped issues with their reasons, the
   pull requests you opened, and the review outcome. The owner's next action is the GitHub review.
9. **Read every discussion page.** For `openspec-propose`, read the issue URL, every comment page
   (including exploration reports), and every covered issue of a shared change. Publish the plan-only
   `openspec-change-proposal` pull request with exact standalone `Refs #<n>` lines and no closing
   keyword, repair any missing issue backlink and verify it, then replace `openspec-propose` with
   `openspec-propose-done` (add and confirm the destination before removing the consumed label).

## Boundaries

- One pull request per change. Never combine two changes or reopen a closed proposal pull request.
- The owner approves with a standard GitHub APPROVED review on the presented head. You never ask for a
  comment approval, never merge, and never push to `main`.
- The automation never applies the approval label and never closes an issue. The merge and the later
  implementation own the issue lifecycle.
- If the selection has no candidate, stop cleanly and report the waiting issues; do not invent work.
