# Lane 2 review — OpenSpec guidance and panel cleanup

- Reviewer: Codex agent-16, fresh read-only session
- Reviewed commit: `5d754e4b7880eacb0f4693d3f62f8dd777acce1e`
- Range: `46865e4826c1a48083df8fc873eb07e4cbdfc9c3..5d754e4b7880eacb0f4693d3f62f8dd777acce1e`
- Verdict: PASS
- Date: 2026-12-27

## Scope

Tasks 2.1–2.4: plugin-owned delivery guidance, provider wiring and removal of `task-lanes`, the
short change-delegation pointer, and removal of Workflows review services, state and UI from the
OpenSpec plugin host and client.

## Findings and closure

1. The guidance omitted the interface first-use and failure/recovery criteria required by the
   `session-guidance` migration. Added the Interface criteria section and content assertions while
   keeping the asset at 8,185 bytes, below the 8,192-byte limit.
2. The guidance did not cover `skip_specs: true` changes. Added the spec-less plan review rule and
   assertion.
3. Host tests intercepted an error thrown by removed Workflows services, so they did not prove the
   services were unread. Added `removedServiceReads` tracking and explicit empty-read assertions.
4. The completed-task gutter lacked the success dot required by the panel spec. Added the success
   dot and assertions for 9/9 and 100/100, with no dot for incomplete and task-less rows.
5. The widened gutter originally kept a 52px column that could not fit `100/100` with the dot. Set
   the fixed column to 84px and updated the visual-contract assertion.
6. The generated client bundle did not include the gutter change. Rebuilt the packages and committed
   `packages/plugin-openspec/lib/client.js`.

## Evidence

- `pnpm exec vitest run packages/plugin-openspec/test`: 8 files, 434 tests passed.
- `delivery-guidance.md`: 8,185 UTF-8 bytes; change-delegation pointer: 639 UTF-8 bytes.
- Provider wiring covers propose, update-change and apply-change only; Explore, sync and archive
  receive no delivery guidance.
- Removed review services are not read; review fields and readiness UI are absent.
