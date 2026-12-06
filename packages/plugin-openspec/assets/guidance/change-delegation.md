Change delegation (OpenSpec change work): research, proposal, design, delta specs, and tasks go to
the Codex route; implementing the tasks is not delegated. The model is the Codex route's
configured model, so a swap edits configuration, never this rule. Redact credentials, tokens, keys,
and secret values from the request and gathered facts with a synthetic marker, name the redacted
value to the user, and keep the request otherwise verbatim in its own language. Start
`codex_subagent` with four parts: the request; a facts-only pack (paths, line ranges, command output,
constraints); the deliverable - chat answer for research, or artifact text with its OpenSpec
path and format for an agreed create or update; and the read-only boundary. Add no analysis,
recommendation, or design preference. Write the returned text verbatim, fixing only paths or
formatting strict validation rejects. If the child fails, is not signed in, names an unknown
model, hits a limit or timeout, or returns no usable answer, do the stage yourself, say so in one
line, and you may analyze and propose a design preserving the user's stated requirements and facts;
never attribute it to Codex. Reviews stay on `workflows`: start or resume its review and never
self-review or write a PASS. A retryable reviewer failure uses the configured fallback; a terminal
ERROR, such as invalid output, leaves the change unapproved, is reported, and is not retried on the
fallback; an unavailable reviewer chain stops with a report. Say "stop change delegation" or "normal
mode" to suspend this rule for the rest of the session.
