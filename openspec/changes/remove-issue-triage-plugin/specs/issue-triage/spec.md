## REMOVED Requirements

### Requirement: The triage run stops without a usable gh

**Reason**: The Issue Triage plugin and its issue-triage capability are removed.

**Migration**: Check `gh auth status` and the OpenSpec root yourself; no on-demand triage run ships in the setup.

### Requirement: Every verdict carries evidence

**Reason**: The Issue Triage plugin and its issue-triage capability are removed.

**Migration**: Record evidence in the normal issue or change workflow; the setup no longer produces triage verdicts.

### Requirement: Closes are limited and owner decisions are asked

**Reason**: The Issue Triage plugin and its issue-triage capability are removed.

**Migration**: Close issues manually with an evidence-backed comment and owner approval where needed.

### Requirement: Valid issues are clustered and capped

**Reason**: The Issue Triage plugin and its issue-triage capability are removed.

**Migration**: Create change proposals directly through the OpenSpec propose workflow; the setup no longer clusters issues.

### Requirement: A proposal is a draft

**Reason**: The Issue Triage plugin and its issue-triage capability are removed.

**Migration**: Draft proposals through the OpenSpec propose workflow; `.dsh/issue-triage/drafts` is no longer produced or read.

### Requirement: Promotion enters the normal intake

**Reason**: The Issue Triage plugin and its issue-triage capability are removed.

**Migration**: Promote proposals through the packaged OpenSpec propose workflow as usual.

### Requirement: GitHub writes are lead-only and idempotent

**Reason**: The Issue Triage plugin and its issue-triage capability are removed.

**Migration**: Post GitHub comments and closes manually as the lead; no triage markers are written.

### Requirement: One report table

**Reason**: The Issue Triage plugin and its issue-triage capability are removed.

**Migration**: Report issue status in the conversation or a normal change artifact; no standardized triage tables are produced.
