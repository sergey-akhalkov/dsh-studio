# Dependencies escalation publication

You are handling a durable Dependencies incident record in a session with local forge access. Publish or update one `bug`-labeled issue in `dsh-studio`; use the user's existing local forge tools and credentials and require no GitHub App, workflow, secret, or repository-specific configuration.

1. Read the escalation record supplied by `dependencies_incidents` (or shown by the settings status): incident key, occurrence instant, repository, cause, existing publication intent, and blocker.
2. Search `dsh-studio` open and closed issues for the incident key before creating anything. If an existing issue already records that key, update or comment on it with missing occurrence, cause, evidence, or links instead of creating a duplicate.
3. If none exists, create an issue labeled `bug` with the incident key, the scheduled UTC occurrence, the cause, and sanitized evidence (journal states, suppression observations, and the stated reason). Include links to related records.
4. Record the resulting issue URL, outcome, or blocker through `dependencies_incidents` so the durable record leaves the pending state.
5. Deduplication is best-effort: concurrent publishers can create duplicates, so never claim strict uniqueness. After an uncertain create result, search by the incident key again before retrying.
6. If local forge access is unavailable, record the blocker; the escalation stays pending and visible in the settings surface.
7. This task delivers only the escalation. Never rerun, restart, or catch up the missed maintenance occurrence; retries deliver only the escalation publication.
