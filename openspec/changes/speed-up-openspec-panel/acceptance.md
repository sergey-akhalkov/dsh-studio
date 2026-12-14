# Acceptance evidence — Lane C code

This lane covers issue #54 P1 items 1–8 and spec-review gaps S1–S5. Directory probe
(3.1), Windows measurements (2.8, 3.6), `docs/plugins.md` updates (1.5, 2.8, 3.6)
and generated/shipped output (3.7) belong to the separate docs/generated/tail lanes.
No p95, probe or release evidence is claimed here.

## Narrow checks (green)

Run from the lane worktree at `HEAD` with the default Vitest pool:

- `pnpm exec vitest run packages/plugin-openspec/test` — 9 files, 425 tests passed, exit 0.
- `pnpm typecheck` — exit 0.
- `pnpm exec biome check --write` on touched TypeScript/test files — exit 0, only pre-existing warnings/suggested unsafe fixes.

No `pnpm check`, `pnpm validate`, `pnpm build` or `pnpm gen` ran in this lane; the generated
`lib/**` and `packages/setup/**` still need the integration tail (3.7).

## Red evidence on the previous code

Method: after each green commit, temporarily restored the previous source files with
`git checkout HEAD~1 -- <source>`, ran the new regression tests, recorded the failure, then
restored `git checkout HEAD -- <source>` and re-ran the suites green.

### Binding/root fixes (`4f6548e`)

```
FAIL panel.test.ts > OpenSpec panel snapshot paint > clears the rows and binding immediately when the workspace loses its root, then retries
AssertionError: expected 'ExploreOutline a change before propos…' not to contain 'add-auth'
Expected: "add-auth"

FAIL panel.test.ts > OpenSpec panel snapshot paint > ignores a late session refusal from a panel connection that was reopened
AssertionError: expected 'ExploreOutline a change before propos…' to contain 'new-change'
Expected: "new-change"
Received: "ExploreOutline a change before proposing it.ProposeWrite a new change proposal.The session is not live in this host.Retry"

FAIL change-list.test.ts > change list route > reports the no-root error when the workspace has no local root
AssertionError: expected { Object (error) } to deeply equal { …(2) }
-   "code": "root",
```

### Forced invalidation, totals/preview, row version, capability version (`bf6acba`)

```
FAIL change-detail.test.ts > openspec read routes > advances the version and drops retained parts on a forced no-version refresh
AssertionError: expected +0 to be 1

FAIL change-detail.test.ts > openspec read routes > spawns a fresh picker list instead of joining a pre-completion read
AssertionError: expected [ …(1) ] to have a length of 2 but got 1

FAIL change-list.test.ts > change list route > drops retained totals and refreshes the archive preview after a forced Changes refresh
AssertionError: expected +0 to be 1

FAIL panel.test.ts > OpenSpec panel snapshot paint > adopts the row check version so a delayed totals reply resolves the Archive counter
AssertionError: expected [ 'Changes 1', 'Specs 0', 'Archive …' ] to deeply equal [ 'Changes 1', 'Specs 0', 'Archive 3' ]

FAIL panel.test.ts > OpenSpec panel capability body > drops deferred requirements and purpose when a forced refresh moves the capability version
AssertionError: the given combination of arguments (undefined and string) is invalid for this assertion. … [MarkdownText] undefined
```

The client-side external-archive refresh test already passed against the old client because its
Host mock returned the new version; the route regression above is the red evidence for that host
cause. The picker URL already omitted a remembered version; the route race test is the red
evidence for the join bug, and `apply-picker.test.ts` guards the fresh reply.

### Present artifacts (`88be7b1`)

```
FAIL panel.test.ts > OpenSpec panel snapshot paint > keeps a present Design available and loads it independently of the held bodies read
AssertionError: expected true to be false
  expect(designOption?.disabled).toBe(false)
```

### Invalidated open change (`1b93edc`)

```
FAIL panel.test.ts > OpenSpec panel snapshot paint > clears a sibling session’s open change after a workspace archive invalidation
AssertionError: expected true to be false
  expect(nodes(second.tree).some((node) => node.type === ChangeView)).toBe(false)
```

### Observation tokens, S1 (`0a852c0`)

```
FAIL change-detail.test.ts > openspec read routes > advances once per new observation token and joins the same save from another session
AssertionError: expected [ FakeChild{ …(6), …(2) }, …(1) ] to have a length of 3 but got 2

FAIL panel.test.ts > OpenSpec panel snapshot paint > sends a new observation token for a second save during a held row verification
AssertionError: expected 'api/plugins/dsh-studio-openspec/chang…' to contain 'observe='
Expected: "observe="
Received: "api/plugins/dsh-studio-openspec/changes?session=s1&row=add-auth&fresh=1&version=1"
```

### Text before CLI progress, schema task file, return checks, detail liveness, S2–S4 (`68e133d`)

```
FAIL change-detail.test.ts > openspec read routes > returns saved task text before CLI progress and shares one active list read
Error: Test timed out in 40000ms.

FAIL panel.test.ts > OpenSpec panel snapshot paint > shows a saved schema task file before CLI progress and refreshes row and detail counts
Error: schema task file watch missing

FAIL panel.test.ts > OpenSpec live observation > skips the source check on a continuous return, rechecks after a gap, and verifies on manual Refresh
AssertionError: expected "vi.fn()" to be called 2 times, but got 3 times

FAIL panel.test.ts > OpenSpec live observation > polls live reviews for a visible detail with the list hidden and refreshes the affected row once
AssertionError: expected +0 to be 1
```

After restoring the current sources, all 425 `plugin-openspec` tests pass.
