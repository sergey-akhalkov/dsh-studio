# GIF Evidence

- **Change**: `explore-am-design-docs`
- **Implementation commit**: `847ad905524362e480cfbfe9292bc4cb1efb4660`
- **Verdict**: GIF not applicable

This Change adds Explore guidance and a renderer data asset. It adds no application screen, CLI/TUI
flow, browser interaction or other visible runtime behavior in this repository. The rendered
examples are produced by the unchanged pinned `answer-me-with-html` 0.6.6 and are already captured
as final static evidence under `reviews/ui/`; the approved interactive reference is
`design/approved/index.html` and `design/approved/uml.html`.

A GIF would only repeat upstream rendering behavior already shown by the approved reference and
the static evidence, not demonstrate behavior introduced by this Change. There is no new visible
scenario on the final tree to record. This explanation is recorded before PR; publication still
requires owner authorization and the pre-PR conditions in `reviews/integration-review.md`.
