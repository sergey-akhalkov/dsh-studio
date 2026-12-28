# Tasks

> Preconditions: implementation runs in its own changes worktree; a spec-review PASS is recorded
> in `reviews/spec-review.md`.

## 1. Telegram quiet mode and artifact guidance

**Owns:** `packages/plugin-telegram/**`

- [x] 1.1 Make quiet delivery the default and carry the final assistant text on turn-end. Test
  first: update `packages/plugin-telegram/test/mesh-connector.test.ts` to expect the `final`
  payload (`seq` and text of the last assistant message) on the silent turn-end event, and update
  `packages/plugin-telegram/test/mesh-hub.test.ts` so a default topic sends no intermediate
  assistant text or prompt echo but sends the final text once on turn-end, a verbose topic streams
  immediately and its turn-end does not repeat the streamed text, a quiet turn-end whose final
  message was already streamed (verbose then `/quiet` mid-turn) does not resend that identity, a
  legacy silent turn-end without `final` sends the generic fallback completion, and an already
  refused or uncertain streamed identity is not resent; migrate the existing streaming tests in
  `mesh-hub.test.ts` (Markdown rendering, plain fallback, prompt quote, title refresh, unknown
  outcome) to verbose topics or turn-end completions as appropriate; run `pnpm exec vitest run
  packages/plugin-telegram/test/mesh-connector.test.ts packages/plugin-telegram/test/mesh-hub.test.ts`
  and expect RED on the old behaviour. Then add `final` to `ConnectorEvent` and set it in
  `Connector.observeEvent`; make `Hub.deliverEvent` suppress `assistant`/`prompt` events in quiet
  topics without creating a topic while preserving quiet title updates on an existing topic; send
  the final assistant text from a quiet turn-end through the same outbox item ids as streaming so
  an already-streamed identity is deduplicated; send the generic fallback when `final` is absent;
  rerun the two suites until PASS.
- [x] 1.2 Add per-topic `/verbose` and `/quiet` control. Test first: add router cases in
  `packages/plugin-telegram/test/mesh-router.test.ts` and Hub cases in
  `packages/plugin-telegram/test/mesh-hub.test.ts` for `/verbose` and `/quiet` in a session topic
  (mode action, confirmation notice, no connector prompt), ignored commands outside a known topic,
  independent modes per topic, and the mode surviving a title refresh; run `pnpm exec vitest run
  packages/plugin-telegram/test/mesh-router.test.ts packages/plugin-telegram/test/mesh-hub.test.ts`
  and expect RED. Then add `HubTopic.verbose`, the `verbosity` message action, router
  classification, and Hub handling through atomic `topic.patch` merges (title, verbose,
  pinnedMessageId) rather than a full `topic.bind` snapshot; rerun the two suites until PASS.
- [x] 1.3 Advertise artifact delivery to agents from the Telegram plugin. Test first: extend
  `packages/plugin-telegram/test/file-share-tool.test.ts` to require the tool description to name
  HTML reports/pages, GIFs, screenshots, images, and PDFs and the `present` caveat, and add a
  startup or unit assertion that the plugin registers the Telegram prompt section
  (`dsh-studio:telegram-bridge`, order 150, two sentences naming the artifacts and the `present`
  caveat, at most 600 UTF-8 bytes) only when a mesh runtime is wired, while an enabled joinable
  node without credentials registers no section; run `pnpm exec vitest run
  packages/plugin-telegram/test/file-share-tool.test.ts packages/plugin-telegram/test/startup.test.ts`
  and expect RED. Then add the guidance constants and `systemPrompt` section registration in
  `src/host/index.ts` via a structural service type (leave tool registration as is, present
  whenever the tools service exists), and strengthen the tool description; rerun both suites until
  PASS.
- [x] 1.4 Update the Telegram package documentation and metadata for quiet default, `/verbose`,
  `/quiet`, and artifact guidance: `packages/plugin-telegram/README.md`, `locale/en.json`, and the
  package description if needed; run `pnpm exec biome check --write packages/plugin-telegram/README.md`
  and `pnpm exec vitest run packages/plugin-telegram/test/exports.test.ts` until PASS.
- [x] 1.5 Lane review: fresh read-only reviewer covers 1.1–1.4; record `reviews/lane-1.md`; PASS is
  required before integration.

## 2. Working-principles fallback artifact rule

**Owns:** `packages/plugin-working-principles/**`

- [x] 2.1 Add the conditional artifact rule to the always-on fallback contract. Test first: add an
  assertion in `packages/plugin-working-principles/test/prompt.test.ts` that the contract tells the
  agent to send finished HTML reports, GIFs, screenshots, and other user-facing files to the user's
  Telegram topic when `telegram_send_file` is available; run `pnpm exec vitest run
  packages/plugin-working-principles/test` and expect RED. Then add one line to
  `assets/working-principles/contract.md` and rerun the suite, including the 1200-byte asset budget,
  until PASS.
- [x] 2.2 Lane review: fresh read-only reviewer covers 2.1; record `reviews/lane-2.md`; PASS is
  required before integration.

## 3. Shared documentation and generated output

**Owns:** `README.md`, `docs/telegram.md`, `docs/plugins.md`, `docs/principles.md`, generated `packages/*/lib/**`, `packages/setup/**`. Lanes 1–2 do not edit generated output or run `pnpm build`/`pnpm gen`; this serial lane is the only generated-output writer.

- [x] 3.1 Document quiet default, per-topic `/verbose` and `/quiet`, and the artifact guidance in
  `docs/telegram.md`, `docs/plugins.md`, `docs/principles.md`, and the root `README.md`; document
  the rolling-upgrade order for the new replicated `topic.patch` command (followers first, old
  leader last or stop-the-world, no new leader or patch before every voter is upgraded, no
  `/verbose` or `/quiet` in a mixed cluster, old followers do not recognize it so their replica
  state becomes invalid, old leader may overwrite via stale `topic.bind`); run `pnpm exec biome check --write
  docs/telegram.md docs/plugins.md docs/principles.md README.md` until clean.
- [x] 3.2 Rebuild and regenerate the packaged artifacts with `pnpm build` and `pnpm gen`, then run
  `pnpm gen:check` and inspect the committed diff to confirm only the expected `lib/**` and setup
  bundle outputs changed.
- [x] 3.3 Lane review: fresh read-only reviewer covers 3.1–3.2; record `reviews/lane-3.md`; PASS is
  required before integration.

## 4. Conformance, gate, and delivery

- [x] 4.1 Conformance map: map every delta requirement and scenario, proposal goal, and design
  decision to code, tests, or check evidence; record results in `reviews/conformance.md` and fix
  every gap before the gate.
- [x] 4.2 Full gate on the integrated tree: run `pnpm verify:changed`, `pnpm build`, `pnpm gen:check`,
  `git diff --exit-code` after the build to confirm committed generated output is current,
  `pnpm validate:repo`, `pnpm validate:composition`, `pnpm validate:installer`, `openspec validate
  default-quiet-telegram --strict`, and record exact results and any environment-only limits.
- [ ] 4.3 Integration review: fresh read-only reviewer checks the combined tree after lane reviews
  and the gate; record verdict and evidence in `reviews/integration-review.md`; any gap blocks PASS.
- [x] 4.4 GIF evidence: visible behaviour is Telegram chat delivery; record in
  `reviews/gif-evidence.md` either a sanitized GIF captured on the final tree or the concrete reason
  no live capture is available (no real bot token/chat in this environment).
- [ ] 4.5 PR delivery: fetch `origin/main`, merge or rebase it into the working branch, resolve
  conflicts, rerun affected checks and integration review if code or the base changed, push the
  branch, confirm the PR is mergeable with no conflicts, and open it with the change link, review
  records, gate results, and GIF or its not-applicable note. Do not merge or enable auto-merge.

## Workflow follow-up

- Sync the delta specs into `openspec/specs/` and archive the change after review and merge.
