# Issues and deferred work

Deferred from the review rounds of this change. Every item is a P1 observation: it leaves the
reviewed unit passing and is scheduled rather than absorbed.

- **The batch selection reads the retained due store instead of re-deriving it.** The batch call
  enumerates the session's rows from the review feed, which is a cache: a missing `due.json` is
  seeded on the first feed read, but a restored `due.json` without this session's rows, or with an
  empty `rows` list, is never re-derived, so a due unit can stay invisible. The cache also goes stale
  the other way: after every task of a change is unchecked, its rows stay until a turn close
  re-evaluates them. Fix: compute the current session's due obligations from its changes and the
  current `tasks.md` on every batch call, then subtract the live and settled units; test the empty
  restored cache and a reopened plan.
