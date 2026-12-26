# Proposal

## Why

The one-command installer installs the commit-pinned third-party bundles from
`dsh.json` → `installBundles.git`, but `pnpm dev` does not run the installer. It only mirrors the
Desktop profile, so a stale Desktop profile leaves the native `answer-me-with-html` bundle out of
the isolated development host. Our answer-page adapter then lists no skill, and Answer pages look
uninstalled by default even though the pin is declared.

## What Changes

- Resolve the spec-to-package name from the development or Desktop manifest, or install a missing
  pinned bundle into the development home and read the recorded name back.
- Include those pinned bundles in the development desired state: before the requested workspace
  target in the bundle order, overriding a stale Desktop pin of the same package.
- Exempt them from the Desktop-authoritative stale-dependency cleanup so a later `pnpm dev` start
  keeps them installed and selected.
- Warn and continue when an optional pinned fetch fails.
- Document the behavior and cover it with pure mirror-plan and isolated-home `runDev` tests.

## Capabilities

### Modified Capabilities

- `dev-loop`: the isolated development profile also carries the installer's commit-pinned
  third-party bundles, independent of a stale Desktop mirror.

## Impact

- `scripts/dev.ts` resolves and installs missing pinned dependencies into the development home.
- `scripts/lib/dev-loop.ts` adds the pinned entries to the mirror plan.
- The setup development profile installs `answer-me-with-html` and `huashu-design` by default
  without modifying the live home, Desktop profile, or installer.
