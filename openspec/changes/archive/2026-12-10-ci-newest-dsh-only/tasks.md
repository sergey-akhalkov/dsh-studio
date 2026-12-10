# Tasks

## 1. CI matrix (`scripts/ci-versions.ts`, `scripts/test/ci-versions.test.ts`)

- [x] 1.1 Return only the newest published DSH version satisfying `enginesDsh`, exclude alpha
      prereleases, and fail when the lookup or the match fails.
- [x] 1.2 Update `scripts/test/ci-versions.test.ts` for newest-only selection, the alpha exclusion,
      the empty match, and the failing lookup. Verified: `pnpm exec vitest run
      scripts/test/ci-versions.test.ts` passes (10/10).

## 2. Instructions (`AGENTS.md`, `docs/contributing.md`, `docs/releasing.md`)

- [x] 2.1 Replace the range-floor + runtime + newest matrix wording in AGENTS §7,
      `docs/contributing.md`, and `docs/releasing.md` with the newest-only rule and the failing-lookup
      behaviour.
- [x] 2.2 Run `pnpm exec biome check` on the three documents and `pnpm validate:repo`. Verified:
      `AGENTS.md` is 15,998 bytes, both commands pass, and `openspec validate ci-newest-dsh-only
      --strict` is valid.
