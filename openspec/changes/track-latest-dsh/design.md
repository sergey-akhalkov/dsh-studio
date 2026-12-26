# Design

## D1. Latest means the newest published stable or rc of the DSH suite

Subpackages under `@deepseek-ai/*` do not share a current `latest` dist-tag: at implementation time
`@deepseek-ai/dsh` points `latest` at `0.3.0-rc.5`, while package-specific `latest` tags still point
at old releases such as `0.2.1-alpha.4` or `0.0.1-rc.1`. The suite version therefore comes from
`@deepseek-ai/dsh`; every companion package is pinned to that exact suite version.

The default selector considers published stable and rc versions, matching the existing CI policy.
Alpha and beta releases remain opt-in. `scripts/lib/dsh-releases.ts` owns the selector and registry
lookup so CI, the CLI fallback, validators, and the sync share one rule.

## D2. An open compatibility floor, not a floating `engines.dsh`

The engine declaration becomes `>=<baseline>` with no upper ceiling. DSH's compatibility check uses
`includePrerelease: true`, so every newer release inside the open floor is accepted without a setup
release. The repository validation and Host evaluator gain open-floor range support; a range without
a ceiling is outside every bounded window.

The trade-off is deliberate: a future API break can load a stale plugin build. CI's matrix follows
the same registry selector and exercises the newest stable or rc; the sync makes the fresh baseline
and type errors visible locally. This is the requested latest-by-default policy rather than a
guarantee that every future upstream release is source compatible.

## D3. Keep a pinned, reproducible build baseline refreshed automatically

`dsh.json.runtime` remains the baseline last synced, not a compatibility ceiling. `pnpm dsh:update`
(and the default dev/build/typecheck/test hooks) resolves the target suite version, derives the matching Cordis
version from the published DSH manifest, and derives the repository Node floor from DSH's
`engines.node`. It rewrites every owning source document, then installs the lockfile, builds against
the resolved types, and regenerates the vendored setup. Sync is a no-op when the tree already matches.
Automatic hooks skip in CI or with `DSH_SKIP_UPDATE=1`, and warn while continuing with the pinned
baseline when the registry is unreachable; explicit `pnpm dsh:update` fails on a lookup error. Releases
keep using the committed lockfile and existing verification gates.

## D4. Resolution order and failure

`DSH_CLI` still wins, then an installed Harness command line, then the `pnpm dlx` download of the
newest compatible stable or rc. The registry is queried only when the download fallback is reached.
An unavailable or invalid selection throws before the development profile is changed and names
`DSH_CLI` and the installed CLI as remedies. Validators use the same latest-compatible command unless
their explicit `DSH_CLI` or `DSH_VERSION` override is set.

## D5. DSH 0.3 API adaptations

The refreshed types expose five concrete changes:

- `CommandDefinitionId` is exported from `@deepseek-ai/dsh-commands`, not its removed `/brand` entry.
- `SessionStore` is a value export of `@deepseek-ai/dsh-session-store`; the session interface stays in
  `@deepseek-ai/dsh-session`.
- The tool registry lists definitions through `getAll()`; internal consumers and their stubs use it.
- Observability's local registry interface uses `getAll()` and remains assignable from the real host.
- Loop-guard's real-session tests publish through the session store data API introduced in DSH 0.3.

## Test plan

- Pure tests for newest stable/rc selection, alpha/beta exclusion, open-floor parsing/evaluation, and
  `pnpm dlx` fallback resolution.
- Fixture test for `applyDshUpdate` verifying every owning document and idempotence.
- CLI resolution tests proving the registry is not consulted for overrides or installed CLI.
- DSH API adapter suites plus typecheck, build, generation drift, repository validation, and the
  full affected suite.
