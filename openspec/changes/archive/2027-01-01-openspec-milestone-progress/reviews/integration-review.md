# Integration Review

- **Change**: `openspec-milestone-progress`
- **Reviewer**: fresh independent read-only Codex CLI session (`codex-cli 0.164.0`, ephemeral
  snapshot review); author is `lead`
- **Session**: `codex-integration-review-milestones-round-7`
- **Reviewed Commit**: 0cd97f408753bad5c5e069f37a47b43869950632
- **Verdict**: PASS
- **Scope**: final implementation and handoff inputs against `proposal.md`, `design.md` D1–D10,
  delta specs under `specs/`, `design/approved/approval.md`, parent migration record
  `openspec/changes/enforce-spec-review-admission/reviews/delivery.json`, Host delivery
  facts/gates, Client life line/panel states/actions/warnings, rulebook and guidance, repo guard
  exception, tests, live evidence in `reviews/ui/`, and the final gate record in `reviews/gate.md`.
  The reviewer ran no installs, builds, tests, servers or git writes.

## Round history

1. Round 1 found two must-fix issues: `planInputDigestAtCommit` accepted a Git tree object as a
   merged commit, and post-merge integration warnings still asked to refresh before the PR merges.
   Fixed in `6f5d0485a`: commit-only resolution via `rev-parse --verify <commit>^{commit}` with a
   real Git tree-rejection test, and post-merge warning wording for findings/stale/pending with
   tests.
2. Round 2 found archived invalid records still used pre-merge integration warning wording. Fixed
   in `aa5c55012`: archived context selects the post-merge wording, with tests for all three
   states preserving invalid-record precedence and no false Done-Done.
3. Round 3 found archived invalid records did not visibly show the archived-folder fact required
   by the delivery-flow scenario. Fixed in `cdae14eff`: `life.recordArchivedHint` names the archive
   path, with archived invalid tests and non-archived exclusion.
4. Round 4 found the repo guard exception also admitted suffixed JSON names such as
   `reviews/delivery.json-approval.json`. Fixed in `691e0726d`: exact-token matching including
   trailing sentence punctuation, with allowed-form and suffixed-rejection tests.
5. Round 5 found `changePhase` could return `applying` after the implementation PR merged with
   unchecked tasks. Fixed in `a34b4cecd`: merged-implementation changes stay out of
   `ready-to-apply`/`applying` and become `complete` only when all tasks are checked, with direct
   phase tests.
6. Round 6 rechecked all fixes, requirements, D1–D10, migration record, evidence, gate record and
   tests. The reviewer returned PASS with no blocking findings. The reviewer noted the UI captures
   are from an earlier commit; the later wording and archived-hint changes are documented in
   `reviews/ui/comparison.md` and covered by tests.
7. Round 7 rechecked the final PR head after merging latest `origin/main` (rc132–rc134 Hindsight
   runtime fixes) in `02081ed81`: all prior fixes, requirements, D1–D10, migration record,
   evidence, gate record and tests were reviewed again. The reviewer returned PASS with no
   blocking findings at `0cd97f408753bad5c5e069f37a47b43869950632`.
