# GIF evidence

- **Change:** `require-user-question-rule`
- **Date:** 2026-12-30
- **Result:** GIF not applicable; no new GIF was produced.

## Basis

This change edits only guidance text, tests, metadata and generated copies; it adds no UI code or
visible runtime behavior of its own. The owner explicitly accepted the existing shipped DSH
`ask_user_question` Web card as the approved UX reference and waived new journey variants and GIF
for this guidance-only change. The decision is recorded under **Owner decisions** in
`design.md`.

The existing card is documented and tested in the installed DSH packages cited in `design.md`
(`@deepseek-ai/dsh-client-ui-user-questions@0.4.0-rc.1` and
`@deepseek-ai/dsh-tool-ask-user@0.4.0-rc.1`). No new visual state or interaction was designed by
this change; live model compliance remains an explicit limitation in `reviews/conformance.md`.
