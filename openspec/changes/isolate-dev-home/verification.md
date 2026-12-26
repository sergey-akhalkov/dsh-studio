# Verification

Run on 2026-12-26 in the `isolate-dev-home` worktree.

## Focused checks

- `pnpm exec vitest run scripts/test/dev-loop.test.ts --reporter=dot`: 110 passed (110).
- `pnpm typecheck`: passed.
- `pnpm gen:check`: 1177 generated files match (30 plugins).
- `pnpm validate:repo`: 2959 files scanned, 30 plugin packages, `AGENTS.md` 15,997 bytes, no
  problems.
- `pnpm exec biome check scripts/dev.ts scripts/lib/dev-loop.ts scripts/test/dev-loop.test.ts
  docs/plugins.md docs/contributing.md`: passed without fixes.

## Live acceptance

The acceptance ran the real `scripts/dev.ts` runner with the installed DSH CLI 0.3.0-rc.5 against a
synthetic desktop profile and throwaway live home under the ignored `.tmp` tree. It did not use the
owner's live home, Desktop profile, or real credentials.

- The runner printed the installed CLI, the dedicated development home, the read-only Desktop
  settings source, and the tokenized page URL.
- The development home received the live `.credentials.yaml` (the test key was present before the
  host added its own browser-session grants), `.env`, `AGENTS.md`, home-level `cordis.patch.yml`,
  user-level skill, Desktop profile state (`.dsh-setup-question-timeout.json`), and the
  `ui-theme: dark` patch.
- The development profile linked `@dsh-studio/plugin-admin-indicator` from the worktree and composed
  it together with the Desktop bundle selection. The development `--dump-config` contained both the
  linked plugin and the mirrored theme setting.
- Sentinels for the desktop session, workspace state, attachment, anonymous identity, Telegram state,
  Desktop `node_modules`, Desktop `.plugin-manager`, and Desktop lockfile were absent from the
  development home. The host created only its own runtime state there.
- A cookie-aware request to the tokenized page returned HTTP 200 with 51,729 bytes of HTML.
- A SHA-256 file fingerprint of the synthetic live home was identical before and after the run.
- Interrupting the runner returned 130, stopped its host, and closed port 3080.
