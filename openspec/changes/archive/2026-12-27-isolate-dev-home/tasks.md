# Tasks

## 1. Isolated development home

- [x] 1.1 Add the pure development-home resolver and guardrails in `scripts/lib/dev-loop.ts`: default to the resolved live home plus `-dev`, honor a non-empty `DSH_DEV_HOME`, and refuse the live home, anything inside it, or any ancestor containing it. Cover the paths in `scripts/test/dev-loop.test.ts`.
- [x] 1.2 Add the settings copy and refresh in `scripts/dev.ts`: copy the live root credential, environment, instruction, home-patch, and skills settings; copy the Desktop profile's non-derived configuration files; refresh the Desktop patch and bundle selection on every launch; never copy sessions, storages, attachments, caches, logs, workspace state, plugin runtime state, or profile dependency directories.
- [x] 1.3 Run the CLI shim and every profile command in the development home. Spawn the host with `DSH_HOME` set to that home and inherited `DSH_PROFILE`/`DSH_PROFILE_DIR` removed; keep the existing live-apply, review-deferral, CLI-resolution, and shutdown ownership behavior.
- [x] 1.4 Drop stale development-only dependencies when a Desktop profile exists and mirror Desktop's exact bundle selection plus the requested workspace target; keep the no-Desktop fallback reconciliation. Remove the previous first-start-only patch seed and local-bundle carry-over.
- [x] 1.5 Update the fake-CLI runner tests for the development home and add coverage for: settings copied every launch, patch and selection refresh after Desktop changes, no session/storage copy, persisted dev-only session state, host environment isolation, and the development-home guardrails. Verify the focused suite passes.

## 2. Documentation and acceptance

- [x] 2.1 Update `docs/plugins.md` and `docs/contributing.md` for the isolated development home, the exact copy boundary, the current-launch settings refresh, reset/rename guidance, `DSH_DEV_HOME`, and the machine-level exceptions (shared `~/.agents`, Hindsight provisioning, external singleton plugins).
- [x] 2.2 Run `pnpm exec vitest run scripts/test/dev-loop.test.ts` and `pnpm typecheck`; fix findings. Verify no generated-file drift (`pnpm gen:check`) and run `pnpm validate:repo`. Record the results.
- [x] 2.3 Live-verify in throwaway Harness homes: create a desktop profile with sentinel settings and a session, run the built dev loop against it, confirm the Web host reports the development home, the copied settings and linked plugin are present, the Desktop session is absent, the Desktop home is unchanged, and interrupting frees the port.
