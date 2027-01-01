# Lane 1 Review

- **Change**: `enforce-spec-review-admission`
- **Lane**: 1 — admission core (`review-admission.ts`)
- **Reviewers**: fresh read-only `subagent_codex` sessions `lane1-reviewer-admission` (initial),
  `lane1-checker-admission` (repair 1), `lane1-checker2-admission` (repair 2); plan/implementation author `lead`
- **Preferred reviewer**: Codex; **actual reviewer**: Codex; no fallback
- **Verdict**: PASS
- **Reviewed commits**: `2d353905a` (initial), `2932b927e` (repair 1), `481a8b25a` (final)
- **Scope**: `packages/plugin-openspec/src/host/review-admission.ts`,
  `packages/plugin-openspec/test/review-admission.test.ts`, specs/design decisions D1–D3 and tasks 1.1–1.2.

## Findings and closure

Initial review found five issues:

1. Task normalization replaced CRLF/CR line endings; fixed by byte-preserving checkbox normalization.
2. `design/approved/**` included untracked files; fixed by restricting the digest to Git-tracked files
   while keeping working-tree contents.
3. Review records without session identification could pass; fixed by requiring a non-empty `Session`
   field and rejecting malformed records.
4. `start-review` bypassed explicit retry from `draft`/`cancelled`; fixed so those overlays persist
   until `retry-review`.
5. Missing coverage for unresolved commit, reviewer retention on FINDINGS, fallback reviewer,
   edited-digest-to-stale and two isolated session overlays; tests added.

Final repair found two residual issues:

1. UTF-8 decoding could collapse different invalid byte sequences to the same replacement
   character; fixed with byte-level checkbox normalization preserving all other bytes and a regression test.
2. A failed `git ls-files` was treated as an empty tracked-reference set; fixed to mark the
   collection incomplete and block admission, with a regression test.

No blocking findings remain. Static lane review only; the reviewer did not run tests/build and did
not verify later lanes.
