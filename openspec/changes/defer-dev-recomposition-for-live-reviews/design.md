# Design

## Context

The 501 restart-related cancellations occurred in 132 five-minute clusters over nine days. A cluster contained 3.8 cancelled runs on average and as many as 43. One rebuild decision can therefore matter to several concurrent reviews.

`scripts/dev.ts` polls build artifacts every 500 ms and debounces changes before calling `classifyArtifacts`. In setup mode it runs `pnpm gen` to refresh vendored files. For a Host or mixed rebuild it then appends `# dev rebuild <n>` to the development patch. That write requests in-place recomposition. A failure to write it calls `restartHost()`.

Single-plugin mode also configures `@deepseek-ai/dsh-hmr` to watch the linked `lib` directory. The installed CLI used in the original dev-loop acceptance did not deliver Host updates through that watch, but another carrier can. Web Client updates have an independent path through `@deepseek-ai/dsh-client-hmr` and `/plugins/events`.

## Goals / Non-Goals

Protect in-flight reviews from runner-initiated Host replacement, preserve Client feedback, and apply accumulated Host work automatically. The change is confined to the development runner and its checkout. Review thresholds, PASS freshness, lane coverage, archive admission, and recovery after an actual host loss remain Workflows responsibilities.

## Decisions

1. **Use persisted run state as a scheduling signal.** Read `join(cwd, '.dsh', 'workflows', 'runs')`. A matching `workspaceKey`, a `definition.id` of `task-review`, `spec-review`, or `integration-review`, and a `status` of `running` or `blocked` hold the update. Match workspace paths using Workflows’ Windows case and separator semantics. Include all sessions and review units in that checkout. `verify` is a command-verification workflow. `interrupted` is resumable history. Neither holds the update. Age and verdict are irrelevant to this decision. The runner only reads these files and never uses them as approval evidence.

2. **Check only when Host work is pending.** An absent runs directory is normal before Workflows has recorded a run. Ignore temporary files from atomic replacement. If an enumerated run disappears, refresh the listing. If a candidate JSON file or the directory cannot be read or classified, retain the pending update, identify the problem once, and retry. While a known run holds the update, recheck that record at a modest interval. Once it clears, scan again for reviews that started in the meantime. This avoids parsing the full history on every 500 ms artifact poll.

3. **Keep one pending Host update across debounce windows.** Accumulate Host and Client changes independently so a later Client-only or declaration-only batch cannot erase Host work. Keep the existing setup generation needed to publish Client output. For ordinary JavaScript rebuilds, copying changed bytes publishes the Client bundle without requesting Host recomposition. Single-plugin mode needs no generation. After successful generation where required, check review state immediately before appending the trigger. Revisit pending work on quiet ticks. Clear it after one apply, and stop processing it when the runner shuts down. A failed generation must not apply stale output. A failed trigger write may use the existing owned-child fallback only after a fresh clear review check. Log entry into deferral and its eventual release once per batch.

4. **Close the independent Host watch path at startup.** In single-plugin mode, reconcile the runner-owned `hmr` entry with `config.root: []` in both block and flow YAML. This removes the old linked `lib` root from reused profiles and keeps profile configuration watching available. Setup mode keeps its existing removal of the owned override. Preserve unrelated patch entries. The runner never toggles the row when a review starts or ends, since that toggle would itself write the watched patch.

## Risks / Trade-offs

- A long-running or genuinely blocked review delays Host feedback. An unreadable record can also delay it. The diagnostic should identify the blocking run or file so the contributor can inspect it. Elapsed time alone is insufficient grounds for applying a rebuild.
- Reading run files and writing the development patch are separate operations. A review can start after the last check. This change protects reviews observable at the apply decision. External restarts, user-initiated profile changes, and reviews stored in another checkout remain outside that guarantee.
- A stable process ID does not prove that a plugin instance survived recomposition. Acceptance must observe the original review run through settlement and check when the changed Host behavior becomes visible.
