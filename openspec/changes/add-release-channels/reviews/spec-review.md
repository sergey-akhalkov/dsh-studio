# Spec Review — add-release-channels

- **Reviewer**: Codex (`subagent_codex`), fresh independent read-only sessions
- **Preferred reviewer**: Codex (`subagent_codex`); **actual reviewer**: Codex (`subagent_codex`); no fallback
- **Session**: fresh subagent sessions per round (no UUID exposed)
- **Reviewed Commit**: 7979f843e
- **Verdict**: PASS
- **Findings**: none in round 6; rounds 1, 2, 4 and 5 must-fix findings closed
- **Redaction**: reviewer requests and reviewed artifacts contained no credentials, tokens, keys or secret values; no redaction was required

## Round history

| Round | Reviewed commit | Verdict | Must-fix findings and closure |
| --- | --- | --- | --- |
| 1 | `1f6d32086` | FINDINGS | 1) Stable promotion did not prove the content matched the named published RC and the gate's pre-hooks could refresh DSH. Closed in `f98b54c7c`: design decision 2 adds a complete transition table, published same-base RC tag check with `--from-rc`, deterministic version-transform equivalence and `DSH_SKIP_UPDATE=1` stable gate, with refusal tests. 2) Workflow follow-up allowed archiving after alpha. Closed in `f98b54c7c`: alpha/RC leave the delivery milestone unreleased; archive waits for a verified stable release and a separate owner `/openspec-archive-change` command. 3) Branch refresh after integration PASS did not require fresh review. Closed in `f98b54c7c`: tasks 5.5–5.8 put refresh before final integration review and invalidate PASS on later code/base changes. 4) Transition rules contradicted each other on a higher base. Closed in `f98b54c7c`: design decision 2 and the `Release channel transitions` delta define one table, continuous numbering and refusal scenarios. |
| 2 | `f98b54c7c` | FINDINGS | 1) `close-issues` relied on `gate.channel` but only `check-automated-release.ts` was to emit it; stable `workflow_dispatch` recovery through `release-recover.ts` would miss closeout. Closed in `48cd4b5b4`: both gate branches emit the classifier-derived channel; design decision 4, delta `CI-owned issue closure`, and task 2.3 cover stable `publish`, `release` and `close-issues` recovery and idempotent closeout; prerelease recovery remains unsupported and out of scope. |
| 3 | `48cd4b5b4` | PASS | Verified the round 2 diff and all earlier findings; no must-fix or optional findings. The Markdown record was then corrected to the parser's plain reviewed-commit format and a fresh review was run on the same plan inputs. |
| 4 | `b7ddc24cc` | FINDINGS | 1) Preparation recovery/retry was undefined after generator or gate failure. Closed in `68eb5a66f` and clarified in `7979f843e`: transition source is committed HEAD; first attempt and retry are distinguished; generator/gate failure is retryable with the same `--version` and `--from-rc` without reset or stash; foreign content changes between attempts refuse. 2) Stable path allowlist could allow vendored runtime or unrelated lockfile changes. Closed in `68eb5a66f`: stable content is checked by applying only deterministic version transforms to the committed RC tag tree and requiring byte equality except release notes; vendored runtime and unrelated lockfile tests added. 3) Local alpha/RC checkout without parameters installed a prerelease. Closed in `68eb5a66f`: local prerelease checkout without explicit selection refuses; explicit spec or matching version installs it; stable local checkout keeps its path; contracts and fixtures updated. |
| 5 | `68eb5a66f` | FINDINGS | 1) Stable retry conflicted with the first-attempt pre-bump tree check. Closed in `7979f843e`: design decision 2, `Retry-safe release preparation` delta and task 1.2 distinguish first attempt and retry, define partial generation as an allowed intermediate retry state, keep first-attempt tree checks, and require the final transformed-RC-tag equivalence check after generation; stable retry and between-attempt refusal tests specified. |
| 6 | `7979f843e` | PASS | Same reviewer verified the round 5 diff and confirmed the prior finding closed; proposal, design, delta specs and tasks are coherent, implementable in the current architecture and have no new must-fix or optional findings. |

## Verdict

**PASS** (round 6, commit `7979f843e`). The reviewer checked the planning artifacts against the approved release-channel outcome, current release/preparation/workflow/recovery/installer contracts and existing main specs. Review was static; reviewers did not run build, tests, generation, network or file edits. The plan is complete: proposal, design, delta specs for `daily-release`, `hindsight-memory`, `openspec-delivery-flow`, `portable-setup` and `working-contract-fallback`, and executable tasks with lane reviews and the final serial group.

## Handoff

- Plan artifacts are committed on branch `add-release-channels`.
- This is a plan-only PR; the owner merges it before Apply.
- No UI behavior is changed by the plan, so no prototype or GIF is applicable at implementation; the final group records that reason.
