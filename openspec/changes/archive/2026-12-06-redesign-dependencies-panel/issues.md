# Issues

## Deferred: mockup-capture citation parser hardening (issue #43)

The strict `design:mockups:check` contract is implemented and passes for the change's own artifacts.
Focused section-6 rounds kept finding adversarial Markdown/README cases outside the normal path:

- an absolute path in the draft bypassed the copy hash check;
- a relative link resolving outside the change's mockup directory counted as a citation;
- a multi-line code fence containing a link counted as a citation;
- a task that says the implementation "loads with" the mockup as test data counted as a comparison;
- same-name source files in different directories, case-different paths, link titles in parentheses,
  and file names with spaces or brackets.

Decision: accept and defer the parser hardening to issue #43. The validator is repository tooling, the
change's own artifacts satisfy the contract, and the normal-path tests cover the behavior. A review
round must not re-report the classes recorded here (`stale-input`, `plan-shape`, `path-boundary`,
`api-contract`) for the mockup-capture checker.

## Open acceptance tasks

Tasks 4.6 and 7.4 stay unchecked: they require a live Web dev host and a browser at 430/500/700 px
and both themes; the implementation and the static checks are in place.
