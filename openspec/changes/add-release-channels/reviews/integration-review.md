# Integration Review — add-release-channels

## Seam pass

Bounded seam pass over the combined diff removed the obsolete RC-only helper file (`scripts/lib/release-test-policy.ts`), the separate duplicate channel parsers, and the owner-requested interim trailer path. Release preparation now derives the current version from committed root `HEAD`, uses one strict classifier for preparation/CI/workflow/recovery, and performs stable content checks by transforming the published RC tag tree with the same deterministic version transforms. The guidance carries one project-policy reference instead of per-channel grants.

Seam check command:

```
DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-channel.test.ts scripts/test/release-prepare.test.ts scripts/test/release-test-policy.test.ts scripts/test/release-workflow.test.ts scripts/test/hindsight-acceptance-gate.test.ts packages/plugin-openspec/test/rulebook.test.ts packages/plugin-openspec/test/skill-provider.test.ts packages/plugin-openspec/test/budget.test.ts packages/plugin-working-principles/test/prompt.test.ts packages/plugin-working-principles/test/budget.test.ts
```

Result: 10 test files, 126 tests passed.

No visible UI behavior is changed by this plan. No GIF is applicable; the final group records this reason.
