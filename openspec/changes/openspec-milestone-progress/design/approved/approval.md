# Approved direction

The owner asked for the life line to reflect delivery milestones rather than a continuous
integration-review digest:

> v Explore готов, это когда приступили к Propose ... v Propose - это когда открыт PR с
> изменением; v Review - это когда PR с изменением смержен; v Apply - это когда открыт PR с
> имплементацией; v Verify - это когда смержен PR с имплементацией; v Complete - это когда все
> задачи в изменении помечены как сделанные, втч и задача что PR смержен; v Archive - когда
> изменение заархивировано и синхронизированы дельты и спеки ... Done-Done это когда все PRs
> касательно изменения были смержены, изменение было зарелижено, синхронизировано и
> заархивировано.

They asked us to consult Codex and consider fewer statuses. The consultation and comparison of
three models (A: seven official milestones plus Done-Done and an explicit delivery record;
B: four grouped phases; C: seven stages without PR/release facts) are archived in
`status-model.html`. Codex recommended explicit PR/release/sync evidence and agreed with the
seven-milestone model if official labels matter; it noted that Verify work precedes the
implementation PR and the checkmark records the handoff/merge milestone.

After reviewing that page and recommendation, the owner approved implementation:

> Мне все нравится, приступай к реализации

Direction selected: **A — seven official milestones + explicit `reviews/delivery.json` +
separate Done-Done outcome**. The existing approved E layout is retained. Dock width/surface
alignment is already approved and tracked by `align-openspec-lifeline-dock`; it is not redesigned
again here.

Release is a mandatory Done-Done condition in the owner's quoted definition: a change must be
released, synced and archived in addition to both PRs being merged. There is no `not-required`
exception; a change that never releases may complete the seven stages but is not Done-Done.
The dock alignment change was subsequently delivered by merged PR #118 and is verified, not
redesigned, here.
