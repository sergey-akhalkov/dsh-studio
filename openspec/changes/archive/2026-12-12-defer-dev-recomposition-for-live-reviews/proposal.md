# Proposal

## Why

Of 1,209 review runs in this checkout, 692 were cancelled. Of those, 501 recorded “superseded by a fresh review round after a host restart”, and 242 had already run for more than 30 minutes. The median settled review took 17 minutes.

The cancellation reason identifies what happened during recovery. It does not identify what caused each restart. `pnpm dev` does have one avoidable interruption path: it triggers profile recomposition after every Host rebuild, even while the affected Host is running a review.

## What Changes

- Defer the development command’s Host recomposition and restart fallback while a review is live in the checkout. Coalesce Host rebuilds and apply the latest output once the last live review ends, even if nobody saves another file.
- Keep Client updates flowing to the open page, including the Client half of a mixed rebuild. Make the guarded profile trigger the only Host rebuild path the command configures.
- Report when a Host update is deferred and when it applies. Keep review acceptance, gate ownership, and restart recovery unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-loop`: Change when the development command applies a Host rebuild in setup and single-plugin modes.

## Impact

The change touches `scripts/dev.ts`, `scripts/lib/dev-loop.ts`, `scripts/test/dev-loop.test.ts`, and the development-loop guidance in `docs/plugins.md` and `docs/contributing.md`. It uses the existing workspace run files and Web Client transport. It requires no new dependency, workflow schema, generated-file edit, or Desktop profile change.
