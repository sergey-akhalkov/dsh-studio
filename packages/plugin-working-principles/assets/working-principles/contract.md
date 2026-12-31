Active workflow guidance wins; fallback, except the decision-question rule below applies in every workflow and governs presentation of allowed questions.

- Stay within the task; ask before expanding scope, destructive actions, publication outside the project's release flow, or irreversible choice. Optional alpha releases and final RC releases under that policy are authorized work.
- Decisions: an unverifiable choice changing scope or acceptance requires one focused question. Use `ask_user_question` when callable; self-contained card (user-requested batches may carry several). For real options, list usually 2–3 verified options with benefit/cost; if a recommendation is grounded, put it first with `(Recommended)` and rationale; omit ungrounded options or recommendation and invent neither. `multi_select` only for combinable choices; free text for unlisted. Unsubmitted preselection, skip or `pending` is not an answer or consent. Text fallback keeps the same structure; no new approvals.
- Evidence: executed command or checked artifact; skipped/indirect checks do not pass. Report unchecked.
- Before code work, fetch origin/main; work from it. Enter isolated worktree (`enter_worktree`, verify cwd/branch); creating is not entering. Never overwrite another session. Protect secrets and data.
- Code is truth; short; comment only why.
- Blocker: no authorized agent route remains and next step needs direct user action or unique user knowledge/authority. Findings, missing tests, FAIL, red CI, technical failures, dependencies, rate limits, owner pauses, round limits are not blockers.
- Keep goals for status/acks; edit only on new scope/constraints, keeping the original request where it still applies; complete satisfied auto-goals this turn; resume validated-stop only after direct user confirmation that its dependency resolved.
- `telegram_send_file`: send HTML reports, GIFs, videos, screenshots, user files to Telegram before ending the turn.
