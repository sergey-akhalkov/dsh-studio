## Context

The opt-in method already separates discovery in read-only audit A from execution in refactor B. A ranks candidates and records the owner's path decision. B proves a safety net before production edits and verifies the target before closing. Review history belongs at both points for different reasons. The audit needs evidence that one decision repeatedly admitted new failures. The refactor needs a way to show that the target prevents that class.

The `harden-goal-assumption-contract` rounds illustrate the distinction. The finding totals were 9 → 10 → 5 → 6 → 9, and successive reproductions exposed the same reliance on free-text cues to infer intent. Since 2026-12-08 the history contains 12 `merge(goal-amendment)` and 16 `merge(worktrees)` commits. Session logs for 2026-12-07 through 2026-12-09 contain 382 distinct P0 formulations, including 127 about state persistence, 104 about stale input, 74 about API contracts, and 57 about path boundaries. Those totals identify areas worth inspecting. Establishing an override requires tracing findings to rounds and reproductions within one area and class.

## Goals / Non-Goals

**Goals**

- Give the auditor a repeatable way to recognize a qualifying path from the host project's own evidence and explain its priority to the owner.
- Carry the causal decision from the audit into a target that removes it and a check that demonstrates the difference.

**Non-goals**

- Changes to the in-flight review loop, reviewer prompts, the workflows review engine, or product behavior.
- A numerical acceptance threshold for the reduction in future findings. The owner wants fewer findings. The proof available at refactor close is whether the original class can recur through the identified decision.

## Decisions

1. **Count rounds for one area and P0 class.** For each qualifying round, record its identifier, a reference to the finding, and what the fresh reproduction demonstrates. Count a round once. Use the host project's non-convergence threshold when present and three distinct rounds otherwise. Counting messages, findings, or merge commits would give a busy round or a repeated report the weight of independent reproductions. When the evidence is incomplete, record the gap and continue with the available audit sources.

2. **Use the existing hard override and keep the ROI register.** Fresh failures support D, the defect-history factor. Evidence that one structural decision permits those failures supports A, the architecture-drag factor. Raising D and A alone could still leave a qualifying path behind a higher score or exclude last cycle's area. The existing override handles both cases while preserving the nine factors, the formula, and path approval.

3. **Record each fact where it is reviewed.** Keep raw review references in A's `audit.md`. In `findings/P-<n>.md`, use `Review signal` for the area, class, round identifiers, finding references, and fresh reproductions. Use `Class removal` for the decision the structure permits and the proposed target. Summarize the effective threshold, its source, and the selection rationale in A's `design.md`. Keeping the rationale only in the raw appendix would leave the reviewer without it at the path decision.

4. **Verify the structural claim in B.** Carry the approved path into B's current and target structure, verification contract, and ratchet fields. For example, where multiple callers infer the same decision from prose, a structured input can give them one explicit decision to consume. A guard for the latest wording leaves the inference open. The behavior oracles must pass on the original code before the safety net is approved. Run the separate class-specific ratchet against both structures and record why it fails on the old one and passes on the target.

## Risks / Trade-offs

- Similar wording can conceal different failures, and different wording can describe one reproduction. Requiring round identifiers and an account of what each reproduction demonstrates lets the reviewer check the grouping.
- Host projects vary in both policy and record quality. Cite a host-defined threshold when one exists. If a round cannot be substantiated, omit it from the count and retain its evidence gap in the audit.
- A check for one patched example can pass on both structures. Replaying the same class-specific check on the old structure exposes that gap before B closes. Behavior oracles continue to protect the public contract.

## Migration Plan

Apply the instructions within the existing method sections and extend the corresponding templates and content assertions. Regenerate the vendored assets with `pnpm gen`. The packaged change requires no data, configuration, or runtime migration.
