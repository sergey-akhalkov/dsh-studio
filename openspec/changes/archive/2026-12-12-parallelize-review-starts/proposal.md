# Proposal

## Why

The shipped setup starts reviews only from an explicit call (`reviewAutostart: false`), and one
`workflows start` call carries exactly one `definitionId` and returns only after the provider
activated its child. A close with several due units therefore becomes a chain of starts, and the
owner experiences reviews as strictly sequential even though the engine's review queue imposes no
concurrency limit. The wait is created by the caller, not by the engine.

## What Changes

- The `workflows` model tool's `start` action gains an optional `all: true` form: it selects every
  due review unit of the calling workspace and issues all their starts before awaiting any of them,
  so the call's wall clock is the slowest activation instead of the sum.
- The form returns a bounded, deterministic per-unit outcome table (started, live, refused) and
  never starts a unit that is already live or covered.
- The batch reuses the existing explicit-start path once per unit. No scheduler, queue, record,
  snapshot, or provider change.
- No configuration default changes: `reviewAutostart` stays `false`, the close still refuses a due
  unit, and the panel keeps its per-unit commands.
- `docs/workflows.md` documents the new form; the `workflows` capability states its behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows`: the model `start` action gains a concurrent batch form that starts every due review
  unit in one call and reports each unit's outcome, while the automatic-start default, the per-unit
  form, and every existing serialization rule stay unchanged.

## Impact

- `packages/plugin-workflows/src/host/tools.ts`: the tool schema and the `start` branch.
- `packages/plugin-workflows/src/host/index.ts`: due-unit selection and the concurrent fan-out over
  the existing explicit-start path.
- `docs/workflows.md`: the model tool description.
- Tests: `packages/plugin-workflows/test/tools.test.ts` and
  `packages/plugin-workflows/test/host-wiring.test.ts` gain the batch cases.
- No dependency, no generated file, and no plugin configuration change.
