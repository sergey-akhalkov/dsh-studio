# Design

## Context

`isolate-dev-home` deliberately made the Desktop patch authoritative on every `pnpm dev` start. That
is right for profile configuration and changed bundle selection, but two Web-only onboarding
preferences have no Desktop representation: the Electron native shell does not mount the
`welcome-notice` step, and its language is established by the native shell rather than an explicit
`locale` patch. Erasing the browser values makes the owner repeat the same two choices after every
restart.

## Decision

`patchBaseText(existing, desktop)` starts from the current Desktop patch. For each exact pair
`(locale, @deepseek-ai/dsh-client-locale, preference)` and
`(ui-settings-general, @deepseek-ai/dsh-client-ui-settings-general, welcomeNoticeVersion)` it reads
the last literal value from the previous development patch. If the Desktop copy has no value for
that field, it fills only that field; an explicit Desktop value wins. An existing matching Desktop
entry keeps its other configuration fields.

Only the two field values cross from the old development patch. No other development entry, option,
comment, or unknown field is copied. A missing Desktop profile keeps the existing fallback and an
invalid patch still fails before anything is written. The merge runs before the runner adds or
replaces its owned `hmr` entry.

## Alternatives considered

- **Never refresh the development patch again.** Rejected: later Desktop configuration changes would
  stop reaching the Web host, reintroducing the stale snapshot `isolate-dev-home` removed.
- **Hardcode English and the current welcome-notice version in the runner.** Rejected: the notice
  version belongs to the installed DSH release, and language is a user choice; both should come
  from persisted settings rather than a repository constant.
- **Copy every development-only entry forward.** Rejected: would make stale page-written configuration
  survive changes made in Desktop and beyond the two reported browser-owned settings.

## Risks

An unrecognised future spelling or a renamed client row stops carrying that preference and it must
be chosen once more, which is preferable to copying arbitrary profile configuration. The two exact
pairs are covered by tests, and a Desktop explicit value still takes precedence.
