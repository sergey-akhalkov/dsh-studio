# Vendored native Workspaces adapter

`stock/` is the `src/client` subset of `@deepseek-ai/dsh-client-ui-workspace` copied from
the DSH `0.4.0-rc.2` source baseline, except for a leading `// @ts-nocheck` line on TS/TSX files and one
upstream path-example comment reworded so repository path scanning accepts the
vendored source.
`vendor-manifest.json` records each file's upstream SHA-256, vendored SHA-256 and
byte size; `pin.ts` records the manifest hash and the version-independent contract fingerprint.

`adapted/` holds the minimal changes to the vendored browser and rows: PC group
projection, cloud cue in the existing 16x20 icon slot, remote row/action routing
and the presentation-order DnD layer. `presentation-order.ts` stores PC groups in
gaps anchored by local workspace ids in the Desktop profile.

Baseline update procedure: copy the new upstream files, update `vendor-manifest.json`,
`pin.ts` and `contract.ts`, then run the native-workspaces tests plus the build.
At runtime the adapter accepts DSH versions at or above the recorded baseline and
stays compatible only while the probed contract shapes still match.
