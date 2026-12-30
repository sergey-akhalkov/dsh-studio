## OpenSpec archive completion guidance (dsh-studio)

Applies only to `openspec-archive-change`. The owner's `/openspec-archive-change <name>` invocation confirms the implementation PR is merged and the release was published and verified, and requests the third (archive) PR. Agents never merge, enable auto-merge, release, sync or archive without this explicit command, and never push to main; only the owner merges the archive PR.

Normal cycle: `/openspec-propose` -> plan PR #1; `/openspec-apply-change` -> implementation PR #2; `/openspec-archive-change` -> archive PR #3. The archive PR replaces any records-only PR and carries the final schema 1 delivery facts.

Procedure:

1. Start from fresh `origin/main` on a separate archive branch/worktree. If the change is already archived in fresh `origin/main`, report completion and create nothing. If the implementation PR is not merged or the confirmed release version cannot be verified, stop without changing main; never infer release from branches, tasks, version or git.
2. If an unmerged archive branch or PR already exists, resume it: verify its final facts and validation, push or update it, and reopen a closed PR when possible without creating a duplicate. An archive only on an unmerged branch is not completion in main.
3. Audit every unchecked task. Check only closeout tasks evidenced by the verified merge or confirmed release. Stop and name the task when any implementation, review or verification task is incomplete or lacks evidence; never bulk-tick, never add an archive checkbox, and never archive incomplete work.
4. Synchronize every delta spec into main specs using the official `openspec-sync-specs` workflow and the change's specs rules; respect accepted requirements from other changes. Stop on conflict or validation failure. Stop before archiving when the archive target already exists. Validate specs and the change.
5. Write `reviews/delivery.json` schema 1 before the archive move: keep the recorded `planPr`, set `implementationPr` merged with the verified merge commit, `release` released with the confirmed version, and `sync: true`. Move the change to `openspec/changes/archive/<YYYY-MM-DD>-<name>/` using the official archive workflow and validate.
6. Commit and push the archive branch and open or update the archive PR with the change link, synced capabilities, closed tasks and evidence, release version, delivery record and validation results. The owner merges it. Main becomes Done-Done only after that merge; the branch may show final state earlier but main is authoritative. Stop before merge and report any blocker or required owner action.
