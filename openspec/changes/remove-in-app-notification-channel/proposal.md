## Why

The owner wants a native Windows toast when a session needs attention and silence while
watching that conversation. Today, switching to another chat or opening Settings in a
focused window routes the signal to an in-app card. The owner also saw a question card
over the conversation that raised it, despite the existing suppression requirement.

## What Changes

- **Breaking behavior change.** Remove the in-app notification channel, including its
  overlay, cards, store, expiry timers, Escape handling, translations, and card-only tests.
- Post an OS notification for an eligible event whenever the owner is outside the affected
  conversation. This includes a focused window showing another chat or another panel.
- Verify viewing detection against the displayed Desktop conversation. A question arriving
  in the chat being watched must produce no toast, sound, card, or new title count.
- Keep sound and the page-title counter. If OS delivery fails, the title and any eligible
  sound carry the signal. A failed post never creates a card.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-notifications` (`openspec/specs/session-notifications/spec.md`) — remove the
  in-app channel and use the exact conversation being viewed to decide OS delivery.

## Impact

`@dsh-studio/plugin-notifications` continues to provide notifications on Desktop and Web.
Its client runtime, channel decisions, tests, package README, and `docs/plugins.md` need
updates. The published client and setup's vendored copy must be regenerated.

Existing installations retain their three Settings → General switches, enabled defaults,
and saved choices under `dsh-setup-notifications`. No preference migration is required.
