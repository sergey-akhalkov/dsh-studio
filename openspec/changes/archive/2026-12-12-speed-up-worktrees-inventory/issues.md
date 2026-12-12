# Issues

## The 2000-directory cap makes 97 checkouts permanently unremovable

Measured on this workspace: the nested-checkout walk stops at 2000 directories and reports
`complete: false`. `planWorktree` classifies such a row as permanent with the reason
`more than 2000 directories; the nested-checkout scan is incomplete`, so neither the automatic sweep nor
a confirmed manual delete can remove it. A checkout that holds `node_modules` crosses the cap: 97 of 213
rows are in that state, and the number can only grow.

Deferred from this change: the deletion guarantee needs an owner decision — whether an acknowledgement
may cover an unscanned subtree, whether the scan can prove the same thing more cheaply, or whether the
cap must raise. It becomes its own issue and its own change.

Status: not in this change. The panel becomes usable; the population does not shrink.

## The size scan still runs on every panel open

`/sizes` is requested when the panel opens and walks up to 213 checkouts at 5 s and 20 000 files each.
This change stops it from repeating an inventory read, but the scan itself stays on the open path.
Follow-up: measure rows lazily or only on `Rescan sizes`.
