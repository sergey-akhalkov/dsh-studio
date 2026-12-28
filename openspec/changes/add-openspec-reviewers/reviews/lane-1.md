# Lane 1 Review

- **Reviewer**: Codex, fresh read-only subagent session `lane1-final3`
- **Reviewed commit**: `c39f66921` (upstream merge `7ddbc1e4e`; original lane code commit `ba25f4731`; lane base `3904e2de1`)
- **Scope**: lane 1 tasks 1.1–1.6; `packages/plugin-openspec/**` and `pnpm-lock.yaml`
- **Verdict**: PASS

## Result

The reviewer found no blocking contradictions with tasks 1.1–1.6. It inspected the full diff
against the updated upstream base `6f26029e9`, the changes after merge `7ddbc1e4e`, the plan, tests
and published `lib/**` modules. It confirmed Codex defaults, reviewer ID validation, ordered
fallback, `.volatile()` reviewer fields with live `get()` unwrapping, native Subagent availability
through its registered `spawn` provider only (Codex and Claude require their registered tools),
registry errors returning `unavailable` while preserving the rulebook and runtime, Host-form Save
payloads with revision, conflict, Discard, read-only and saved-unavailable states, post-Save
refresh, routing placement/redaction/Explore-archive exclusion, and read-only `/rules` side
effects. It confirmed the settings copy explicitly limits routing to guidance, does not enforce a
read-only reviewer boundary, and says Subagent selects the native Subagent tool route, not a fixed
model. Upstream code-first guidance is preserved. In-memory checks on the published modules passed
for schema/live getter, fallback and all 27 routing combinations (maximum 1,437/2,048 UTF-8 bytes;
static guidance 9,712/10,240 bytes), and `git diff --check` is clean. The reviewer made no file
changes or Git mutations and did not run Vitest; the lead ran those checks.

## Prior findings and closure

All earlier findings remain closed and are confirmed by this fresh PASS on the new base:

1. `/rules` catches exceptions from `tools.get()` and `tools.getAll()`, keeping the rulebook and
   runtime available while reviewer status is `unavailable`.
2. A successful Save refreshes Host-backed routing; the test covers the Save → new revision →
   updated Host-effective reviewer flow.
3. Without a config form, saved preferences come from the Host routes rather than defaulting to
   Codex; saved unavailable Claude stays visible as unavailable.
4. Reviewer config fields are `.volatile()` and live getters are unwrapped, so DSH projects an
   editable settings form; the isolated-host demo confirmed editable selects and a real save on the
   final tree.
5. Native Subagent availability counts the registered `spawn` provider while Codex/Claude require
   their tools; the provider fallback was restricted to Subagent in `ba25f4731` with a regression
   test that registered Codex/Claude providers alone do not make them available.
6. The settings copy explicitly states routing is guidance, not technical enforcement and does not
   enforce a read-only reviewer boundary; it now also states Subagent is a tool route, not a fixed
   model.
