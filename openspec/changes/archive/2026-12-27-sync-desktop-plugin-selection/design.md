# Design

## Context

DSH's built-in plugin manager persists row toggles as literal `disabled` overrides in the profile
patch and bundle selection in the profile manifest. Its HMR path can leave the runtime behind a
package move or report a saved toggle as overridden until restart. A Git record of the user's saved
choice must therefore come from the profile files, not from the runtime inventory, and must not be
lost when the runtime is stale.

## Decisions

### D1. Opt-in Host plugin and desktop-only default

The sync is a normal setup-inserted Host row. Its `repository` option is machine-local and absent
from `setup/defaults.yml`. `profile` defaults to `desktop`; on any other actual profile the plugin
returns before subscribing, so the `dev` host that mirrors the Desktop patch never publishes its
own selection. Disabling the row is the off switch.

### D2. Deterministic saved-state document

`profiles/<profile>.plugins.json` has `schemaVersion: 1`, `profile`, the ordered `bundles` list, and
a lexicographically keyed `plugins` map. Every row inserted by the installed
`@dsh-studio/setup/cordis.patch.yml` starts with its bundled disablement; literal top-level profile
overrides then apply in order. An override with an expression is ignored, a removed literal override
falls back to the bundled value, and no unrelated row enters the map. Option values, secrets, and
paths are never read. The rendering has no timestamp, so an unchanged selection is byte-identical.

### D3. Publish without touching a checkout

The publisher fetches `refs/heads/<branch>` into `FETCH_HEAD`, reads the existing snapshot from that
commit, and stops if equal. Otherwise it writes the blob and commits a tree based on the fetched
tip with a temporary `GIT_INDEX_FILE`, then pushes `<commit>:refs/heads/<branch>` without force.
Only that file differs from the tip. A rejected push is retried after another fetch (default three
attempts), so a concurrent push to `main` is preserved. The user's working tree, real index, and
local branch are never changed. A missing file at the tip is a first snapshot.

`profiles/<profile>.plugins.json` is tracked runtime data, not a code or configuration input.
`scripts/affected-tests.ts` classifies it as data-only, so a snapshot commit neither selects a
module suite in CI nor starts Vitest through `pnpm verify:changed`. It therefore does not trigger a
test run after an rc release; actual code or shipped-asset commits keep their normal selection.

### D4. Bounded, non-blocking behavior

Commands use fixed argv without a shell, hide the Windows console, disable terminal/credential
prompts, cap output, and time out after 30 seconds. File reads happen on each debounced run, so a
burst of toggles coalesces to the latest saved state. A second event during an active push sets a
dirty flag and runs once more after it. Disposal clears the timer and aborts the active Git child.
Errors go to the Host console with a `dsh-studio-selection-sync:` prefix and never throw into
plugin management.

## Risks

The configured branch may be protected or require credentials; the push fails and logs, while the
remote remains unchanged. A local commit on `main` that has not been pushed is not considered; the
plugin always fetches the remote tip and never rewrites local refs. The tracked snapshot is a record,
not an installer input; restoring it to another profile remains an explicit operator action.
