# Integration Review — add-release-channels

## Seam pass

Bounded seam pass over the combined diff removed the obsolete RC-only helper file (`scripts/lib/release-test-policy.ts`), the separate duplicate channel parsers, and the owner-requested interim trailer path. Release preparation now derives the current version from committed root `HEAD`, uses one strict classifier for preparation/CI/workflow/recovery, and performs stable content checks by transforming the published RC tag tree with the same deterministic version transforms. The guidance carries one project-policy reference instead of per-channel grants.

Seam check command:

```
DSH_SKIP_UPDATE=1 pnpm exec vitest run scripts/test/release-channel.test.ts scripts/test/release-prepare.test.ts scripts/test/release-test-policy.test.ts scripts/test/release-workflow.test.ts scripts/test/hindsight-acceptance-gate.test.ts packages/plugin-openspec/test/rulebook.test.ts packages/plugin-openspec/test/skill-provider.test.ts packages/plugin-openspec/test/budget.test.ts packages/plugin-working-principles/test/prompt.test.ts packages/plugin-working-principles/test/budget.test.ts
```

Result: 10 test files, 126 tests passed.

No visible UI behavior is changed by this plan. No GIF is applicable; the final group records this reason.

## Full gate

Run after the seam pass, conformance mapping and generated-output refresh:

| Command | Result |
| --- | --- |
| `DSH_SKIP_UPDATE=1 pnpm check` | passed — 341 test files passed, 1 skipped; 4346 tests passed, 5 skipped |
| `DSH_SKIP_UPDATE=1 pnpm verify:changed` | passed — 73 test files, 1404 tests passed, 3 skipped |
| `DSH_SKIP_UPDATE=1 pnpm gen:check` | passed — 999 generated files match |
| `DSH_SKIP_UPDATE=1 pnpm validate:repo` | passed — 2473 files, AGENTS.md 14450/16000 bytes, no problems |
| `DSH_SKIP_UPDATE=1 pnpm validate:installer` | passed — all installer steps, including prerelease local checkout refusal/explicit installs, stable local checkout, market stable default ignoring newer alpha, explicit version and commit-pinned prerelease installs |
| `openspec validate add-release-channels --strict` | valid |
| `git diff --exit-code` | clean |

Generated outputs were refreshed with `DSH_SKIP_UPDATE=1 pnpm gen` after `DSH_SKIP_UPDATE=1 pnpm build`; the resulting generated setup copies and `packages/plugin-openspec/lib/rulebook.js` are committed. No generated file was hand-edited.

## Branch refresh

`git fetch origin main` confirmed `origin/main` is `f6a5a59c6`; `git merge --no-edit origin/main` reported already up to date. Branch `implement-release-channels` was pushed at commit `11278c2d1` for the final integration review; no code or base change occurred after the full gate.
