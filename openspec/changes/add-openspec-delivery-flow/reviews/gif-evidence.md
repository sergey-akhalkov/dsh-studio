# GIF evidence — panel task gutter

- Artifact: `openspec/changes/add-openspec-delivery-flow/evidence/panel-gutter.gif`
- Size: 720×375, 2 frames, 1400 ms / 600 ms, loop 0, 31,734 bytes
- SHA-256: `17f7edf5ac0610c363389ecc7232b19e380ef6a79ddebf033326968f57160ae8`
- Panel source: `packages/plugin-openspec/src/client/index.tsx`
  (`PANEL_CSS` SHA-256 `a369475247e7dd73a778d51e39aa52fa7ceceab34dd2cec9510e4d94d02b3c3d`)
- Date: 2026-12-28

## What is shown

The GIF shows two synthetic change cards in the final panel layout:

1. An applying change with the plain task count `6/9 tasks`.
2. A complete change with the plain task count `9/9 tasks` and the green success dot.

The second frame applies the panel's hover style to the complete card. Neither card shows any
Workflows review state, review badge, or review service field. The visible counts and success dot
are the final panel behavior recorded by task 5.4.

## Sanitization and limits

The fixture was generated from the final panel CSS and card markup with synthetic card text. It is
not a capture of a live session and contains no workspace, session, path, or user data. Both GIF
frames were inspected after composition; no visual defect was found.
