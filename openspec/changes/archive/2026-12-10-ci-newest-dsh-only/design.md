# Design

## Decisions

**One matrix entry.** `scripts/ci-versions.ts` returns only the newest published version satisfying
the range. Stable releases and rc prereleases are eligible; alpha, beta, and every other prerelease
identifier never enter. The range floor and the runtime are not boundaries: the installer still
allows every in-range version, and the newest stable or rc is validated once.

**A failed lookup fails the job.** Without the newest version, validation would silently test no
supported release. The versions job fails with the registry error, and publication stays blocked.

## Alternatives considered

Keeping the floor row doubles the runner cost for the oldest prerelease and tests a version nobody
installs. Falling back to the runtime repeats the floor (the runtime is the same rc) and hides an
unavailable registry.

## Non-goals

The `enginesDsh` range, the installer allowlist, the runtime pinned in `dsh.json`, and the local gate
are unchanged.
