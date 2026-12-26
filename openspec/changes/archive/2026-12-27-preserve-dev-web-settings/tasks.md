## 1. Preserve browser-owned settings in the development mirror

- [x] 1.1 Implement the Desktop-base merge in `scripts/lib/dev-loop.ts`: copy only missing
  `locale.preference` and `ui-settings-general.welcomeNoticeVersion` values from the previous
  development patch and keep explicit Desktop values and other Desktop fields.
- [x] 1.2 Cover seeding, filling, Desktop precedence, field merging, and exclusion of unrelated
  development entries in `scripts/test/dev-loop.test.ts`; verify with
  `pnpm exec vitest run scripts/test/dev-loop.test.ts` (116 passed).

## 2. Documentation and gate

- [x] 2.1 Update the development-loop section in `docs/plugins.md` to state what is retained and
  that Desktop values still win.
- [x] 2.2 Run formatting and the affected checks after the batch; record them in the handoff.
  Passed: `pnpm exec biome check` on touched files, `pnpm gen:check`, `pnpm validate:repo`,
  `pnpm validate:composition`, and `pnpm exec vitest run scripts/test/dev-loop.test.ts`
  (116 passed).
