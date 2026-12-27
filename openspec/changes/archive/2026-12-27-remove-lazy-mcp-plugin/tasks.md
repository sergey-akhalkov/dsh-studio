# Tasks

## 1. Remove the plugin and regenerate the repository

- [x] 1.1 Delete `packages/plugin-mcp-lazy/**`, `docs/lazy-mcp.md`, and `openspec/specs/lazy-mcp/spec.md`; remove the TypeScript project reference, root devDependency, setup default row, and desktop selection snapshot entry.
- [x] 1.2 Remove the `@modelcontextprotocol/client` inventory row and its plugin-backlog procedure and verification command; update affected dependency tests and fixtures.
- [x] 1.3 Refresh `pnpm-lock.yaml`, run `pnpm gen`, `pnpm build`, and `pnpm gen` again; verify generated setup, vendor, and inventory outputs omit the plugin and its SDK dependency.
- [x] 1.4 Update composition validation, dogfood retirement handling, and script tests; verify removed lazy rows and packages are rejected or retired as intended.

## 2. Update documentation and requirements

- [x] 2.1 Update README, plugin/install/setup/contributing docs, and plugin counts; remove all live links to the deleted page and document the lazy migration.
- [x] 2.2 Update active `portable-setup` and `goal-continuity` requirements through delta specs, retire the `lazy-mcp` capability, and record the change in `docs/openspec-status.md`.

## 3. Verify and archive

- [x] 3.1 Run affected Vitest suites, `pnpm typecheck`, `pnpm lint`, `node scripts/build.ts`, `pnpm gen:check`, and `pnpm validate:repo`; fix failures.
- [x] 3.2 Audit live tracked references to the removed plugin, sync specs, validate the OpenSpec change, archive it, and commit the result on the isolated branch.
